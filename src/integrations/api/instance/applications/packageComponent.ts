import { InstanceClientConfig } from '@/config/instanceClientConfig';
import { authStore, EntityIds, OverallAppSignIn } from '@/features/auth/store/authStore';
import { fetchOrOfflineError } from '@/integrations/api/offlineError';
import { HarperRefusalError, parseJson, readRefusalText, refusalMessage } from '@/integrations/api/readResponseRefusal';
import { isDroppedTokenUserResponse, isExpiredTokenResponse } from '@/integrations/api/retryExpiredOperationToken';
import {
	ResolvedInstanceConnection,
	resolveInstanceConnection,
	ResolveInstanceConnectionParams,
} from '@/integrations/api/sse/resolveInstanceConnection';
import { anySignal, timeoutSignal, untilAborted } from '@/lib/abortSignals';
import { waitUntilReachable } from '@/lib/restart/restartTracker';
import { wasAReleasedBeforeB } from '@/lib/string/wasAReleasedBeforeB';
import { useMutation } from '@tanstack/react-query';

/** `project`'s files as a gzipped tarball, which Harper sends as base64 in JSON: all the Fabric Connect proxy relays. */
async function packageComponent(
	{ project, skipNodeModules, instanceClient, signal }: ArchiveRequest & InstanceClientConfig & {
		signal?: AbortSignal;
	},
): Promise<Blob> {
	const { data } = await instanceClient.post(
		'/',
		{ operation: 'package_component', project, skip_node_modules: skipNodeModules },
		// A read, but every attempt builds the whole archive again.
		{ timeout: 300_000, skipGatewayRetry: true, signal },
	);
	return decodeArchive(data);
}

/**
 * The archive in a base64 answer. This is O(n) memory several times over, which is why the modal warns before a
 * download that can take this path (`packageCaution`).
 */
function decodeArchive(answer: unknown): Blob {
	const tooLarge = 'it was packaged, but is too large for the browser to save. Copy it off the host directly instead.';
	// What an answer past V8's ~512 MB string cap reads as.
	if (answer === undefined || answer === '') {
		throw new Error(tooLarge);
	}
	const { payload } = (answer ?? {}) as { payload?: unknown };
	if (typeof payload !== 'string' || !payload) {
		throw new Error('Harper’s answer held no archive.');
	}
	try {
		const binary = atob(payload);
		// A loop into one buffer: `Uint8Array.from` runs a callback per byte, hundreds of millions of them. The explicit
		// ArrayBuffer is because a bare `new Uint8Array(n)` widens to ArrayBufferLike, which is no BlobPart.
		const bytes = new Uint8Array(new ArrayBuffer(binary.length));
		for (let i = 0; i < binary.length; i++) {
			bytes[i] = binary.charCodeAt(i);
		}
		return new Blob([bytes], { type: 'application/gzip' });
	} catch (cause) {
		throw new Error(tooLarge, { cause });
	}
}

/**
 * `package_component { stream: true }` is HarperFast/harper#2152, first tagged v5.2.3 (`components/operations.js`
 * `packageComponent`). An older Harper ignores the key and answers base64 in JSON.
 */
const MIN_STREAMED_PACKAGE_VERSION = '5.2.3';

export function supportsStreamedPackage(harperVersion: string | undefined): boolean {
	return !!harperVersion && wasAReleasedBeforeB(MIN_STREAMED_PACKAGE_VERSION, harperVersion);
}

interface ComponentArchiveParams {
	connection: ResolveInstanceConnectionParams;
	project: string;
	skipNodeModules: boolean;
	signal?: AbortSignal;
}

/** As long as the buffered `package_component` above is given, since a retry builds the whole archive again. */
const ARCHIVE_TIMEOUT_MS = 300_000;

type ArchiveRequest = Pick<ComponentArchiveParams, 'project' | 'skipNodeModules'>;

function postArchiveRequest(
	{ url, headers, credentials }: ResolvedInstanceConnection,
	{ project, skipNodeModules }: ArchiveRequest,
	signal: AbortSignal,
): Promise<Response> {
	return fetchOrOfflineError(url, {
		method: 'POST',
		// JSON too: offered only binary, Harper answers a refusal or the base64 shape with a bare 406 Not Acceptable.
		headers: { ...headers, Accept: 'application/gzip, application/json' },
		credentials,
		body: JSON.stringify({
			operation: 'package_component',
			project,
			skip_node_modules: skipNodeModules,
			stream: true,
		}),
		signal,
	});
}

interface DirectConnection {
	params: ResolveInstanceConnectionParams;
	/** Read at the click: another tab can store a new credential while a restart holds the request. */
	resolved: ResolvedInstanceConnection;
	isCurrent: () => boolean;
}

function directConnection(params: ResolveInstanceConnectionParams, refusal: string): DirectConnection {
	const id = params.id ?? OverallAppSignIn;
	const resolved = resolveInstanceConnection(params);
	if (resolved.mode === 'proxy') {
		throw new Error(refusal);
	}
	const session = () => `${authStore.getConnectionGeneration(id)}:${authStore.getSignOutMark(id)}`;
	const started = session();
	return { params, resolved, isCurrent: () => session() === started };
}

/**
 * The instance client's `curryRecoverExpiredOperationToken`, for `fetch`: a Bearer token Harper refuses as expired,
 * or as a dropped user's, is recovered and the request sent once more, only on the connection it was sent under.
 */
async function requestArchive(
	{ params, resolved, isCurrent }: DirectConnection,
	archive: ArchiveRequest,
	signal: AbortSignal,
): Promise<Response> {
	const id = params.id ?? OverallAppSignIn;
	const refusalOf = async (refused: Response) => {
		const text = await readRefusalText(refused);
		// An abort reads as empty text too, which would otherwise pass for Harper's refusal.
		signal.throwIfAborted();
		return text;
	};
	const response = await postArchiveRequest(resolved, archive, signal);
	if (response.ok) {
		return response;
	}
	let { status } = response;
	let text = await refusalOf(response);
	const token = resolved.headers.Authorization?.match(/^Bearer (.+)$/)?.[1];
	const refused = { status, data: parseJson(text) ?? text };
	if (
		token
		&& (isExpiredTokenResponse(refused) || isDroppedTokenUserResponse(refused, token))
		&& isCurrent()
		&& await untilAborted(signal, authStore.recoverExpiredOperationToken(id))
	) {
		await waitUntilReachable(id, { proxied: false, signal });
		const renewed = isCurrent() ? resolveInstanceConnection(params) : undefined;
		// Another tab may have stored a Basic credential meanwhile, which the resolver prefers to the recovered token.
		if (renewed?.mode === 'direct' && renewed.headers.Authorization?.startsWith('Bearer ')) {
			const answer = await postArchiveRequest(renewed, archive, signal);
			if (answer.ok) {
				return answer;
			}
			({ status } = answer);
			text = await refusalOf(answer);
		}
	}
	throw new HarperRefusalError(
		refusalMessage(text) ?? `Harper couldn't package ${archive.project} (status ${status}).`,
	);
}

function isJson(response: Response): boolean {
	return (response.headers.get('content-type') ?? '').toLowerCase().includes('application/json');
}

/**
 * `project`'s files as a gzipped tarball, streamed rather than base64 in JSON, which holds several times the archive
 * in Harper's shared process. Direct connections only: Fabric Connect relays JSON.
 */
export async function fetchComponentArchive({
	connection,
	project,
	skipNodeModules,
	signal,
}: ComponentArchiveParams): Promise<Blob> {
	const direct = directConnection(
		connection,
		'Packaging an application for a deploy needs a direct connection, not Fabric Connect.',
	);
	const deadline = timeoutSignal(ARCHIVE_TIMEOUT_MS);
	const combined = anySignal([signal, deadline.signal]);
	try {
		const response = await requestArchive(direct, { project, skipNodeModules }, combined.signal);
		if (isJson(response)) {
			await response.body?.cancel().catch(() => {});
			throw new Error(`Harper answered with JSON rather than an archive of ${project}.`);
		}
		return await response.blob();
	} finally {
		deadline.cleanup();
		combined.cleanup();
	}
}

async function isGzip(archive: Blob): Promise<boolean> {
	const [first, second] = new Uint8Array(await archive.slice(0, 2).arrayBuffer());
	return first === 0x1f && second === 0x8b;
}

/**
 * `project`'s archive for the user to save. A Harper that can't stream it answers this same request with base64 in
 * JSON, which is decoded here rather than asked for again. Only the answer's start has a deadline: a large archive can
 * take longer than that to arrive.
 */
export async function downloadComponentArchive({
	connection,
	project,
	skipNodeModules,
	signal,
}: ComponentArchiveParams): Promise<Blob> {
	const direct = directConnection(
		connection,
		'Streaming an application archive needs a direct connection, not Fabric Connect.',
	);
	// The instance client's restart gate, which `fetch` doesn't go through.
	await waitUntilReachable(connection.id ?? OverallAppSignIn, { proxied: false, signal });
	if (!direct.isCurrent()) {
		throw new Error('the connection changed while this download was held for a restart.');
	}
	const deadline = timeoutSignal(ARCHIVE_TIMEOUT_MS);
	const combined = anySignal([deadline.signal, signal]);
	let response: Response;
	let archive: Blob;
	try {
		response = await requestArchive(direct, { project, skipNodeModules }, combined.signal);
		deadline.cleanup();
		// Not collected in chunks, to count or time them: at 1 GB Chrome then drops the download without an error, and
		// Safari holds several times the archive in the tab.
		archive = await response.blob().catch((cause: unknown) => {
			signal?.throwIfAborted();
			throw new Error('the transfer stopped partway. The connection dropped, or the browser had no room for it.', {
				cause,
			});
		});
	} finally {
		deadline.cleanup();
		combined.cleanup();
	}
	if (!archive.size) {
		throw new Error('Harper’s answer held no archive.');
	}
	if (await isGzip(archive)) {
		return archive;
	}
	if (isJson(response)) {
		const text = await archive.text().catch(() => '');
		signal?.throwIfAborted();
		return decodeArchive(parseJson(text) ?? text);
	}
	const type = response.headers.get('content-type');
	throw new Error(`Harper answered with ${type || 'no content type'} rather than an archive.`);
}

interface DownloadApplicationParams {
	project: string;
	skipNodeModules: boolean;
	entityId: EntityIds;
	/** Set when the request goes through Fabric Connect. */
	proxiedClient?: InstanceClientConfig['instanceClient'];
	signal?: AbortSignal;
}

export function useDownloadApplicationMutation() {
	return useMutation({
		mutationFn: ({ project, skipNodeModules, entityId, proxiedClient, signal }: DownloadApplicationParams) =>
			proxiedClient
				? packageComponent({ project, skipNodeModules, instanceClient: proxiedClient, signal })
				: downloadComponentArchive({ connection: { id: entityId }, project, skipNodeModules, signal }),
		// Paused offline, it would be sent whenever the network returns, however long after the click.
		networkMode: 'always',
		// Short, since the result is the whole archive. Not 0: React Query re-arms this timer for as long as a download
		// outlives its page.
		gcTime: 1_000,
		meta: { skipGlobalErrorToast: true },
	});
}
