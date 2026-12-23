import { InstanceClientConfig } from '@/config/instanceClientConfig';
import { authStore, OverallAppSignIn } from '@/features/auth/store/authStore';
import { HarperRefusalError, readResponseRefusal } from '@/integrations/api/readResponseRefusal';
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
import axios from 'axios';

export class FileFilledError extends Error {
	constructor() {
		super('it is no longer empty, so it was left as it is.');
		this.name = 'FileFilledError';
	}
}

/** Packaging can take minutes, and a "Download anyway" warning never expires, so another download may have filled it. */
export async function assertStillEmpty(file: FileSystemFileHandle): Promise<void> {
	let size = 0;
	try {
		({ size } = await file.getFile());
	} catch (error) {
		// Deleted since, so there is nothing to overwrite.
		if (!(error instanceof DOMException && error.name === 'NotFoundError')) {
			throw error;
		}
	}
	if (size > 0) {
		throw new FileFilledError();
	}
}

export class SignInChangedError extends Error {
	constructor() {
		super('your sign-in to this instance changed. Download it again.');
		this.name = 'SignInChangedError';
	}
}

interface SignInBound {
	/** `authStore.captureSignIn`, taken when the user asked for the download. */
	isSignInCurrent: () => boolean;
}

/**
 * The last call before a request needs nothing awaited after it: the request reads its credentials as it is sent, and
 * would otherwise go out as whoever is signed in by then.
 */
function assertSignInCurrent(isSignInCurrent: () => boolean): void {
	if (!isSignInCurrent()) {
		throw new SignInChangedError();
	}
}

interface PackageComponentParams extends SignInBound {
	packageName?: string;
	project: string;
	skipNodeModules?: boolean;
	skipSymlinks?: boolean;
}

interface PackageResponse {
	payload: string;
}

async function packageComponent({
	packageName,
	project,
	skipNodeModules,
	skipSymlinks,
	instanceClient,
	isSignInCurrent,
}: PackageComponentParams & InstanceClientConfig): Promise<PackageResponse> {
	assertSignInCurrent(isSignInCurrent);
	try {
		const { data } = await instanceClient.post(
			'/',
			{
				operation: 'package_component',
				package: packageName,
				project,
				skip_node_modules: skipNodeModules,
				skip_symlinks: skipSymlinks,
			},
			{
				timeout: 300_000,
				// A read, but every attempt builds the whole archive again.
				skipGatewayRetry: true,
				// Otherwise axios awaits a cookie read between the sign-in check below and the send.
				withXSRFToken: false,
				// axios runs these as each request goes out: after the client's restart gate, and again after its token recovery.
				transformRequest: [
					(body: unknown) => {
						assertSignInCurrent(isSignInCurrent);
						return body;
					},
					...[axios.defaults.transformRequest ?? []].flat(),
				],
			},
		);
		return data;
	} catch (error) {
		// Signing out also ends a held request or a token recovery, which fails as a cancellation or the refused token.
		const status = axios.isAxiosError(error) ? error.response?.status : undefined;
		if (axios.isCancel(error) || status === 401 || status === 403) {
			assertSignInCurrent(isSignInCurrent);
		}
		throw error;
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

/**
 * Harper answered a streamed request with the base64 JSON shape, so the node that answered doesn't stream: a cluster
 * address can reach a node older than the one whose version was read. Its body is not read.
 */
export class ArchiveNotStreamedError extends Error {
	constructor(project: string) {
		super(`Harper answered with JSON rather than an archive of ${project}.`);
		this.name = 'ArchiveNotStreamedError';
	}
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
	return fetch(url, {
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

// Both refusal reads turn an abort into empty text, which would otherwise pass for Harper's refusal.
function throwIfAborted(signal: AbortSignal): void {
	if (signal.aborted) {
		throw signal.reason;
	}
}

function parseRefusalBody(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
}

interface Resend extends SignInBound {
	whenReachable: () => Promise<void>;
}

/**
 * The instance client's `curryRecoverExpiredOperationToken`, for `fetch`: a Bearer token Harper refuses as expired,
 * or as a dropped user's, is recovered and the request sent once more, only on the connection it was sent under.
 * With `resend`, the second request waits for a restart and checks the sign-in as the first one did.
 */
async function requestArchive(
	connection: ResolveInstanceConnectionParams,
	resolved: ResolvedInstanceConnection,
	archive: ArchiveRequest,
	signal: AbortSignal,
	resend?: Resend,
): Promise<Response> {
	const id = connection.id ?? OverallAppSignIn;
	const generation = authStore.getConnectionGeneration(id);
	const onSameConnection = () => generation === authStore.getConnectionGeneration(id);
	let response = await postArchiveRequest(resolved, archive, signal);
	const token = resolved.headers.Authorization?.match(/^Bearer (.+)$/)?.[1];
	if (token && (response.status === 401 || response.status === 403)) {
		const refused = { status: response.status, data: parseRefusalBody(await response.clone().text().catch(() => '')) };
		throwIfAborted(signal);
		if (isExpiredTokenResponse(refused) || isDroppedTokenUserResponse(refused, token)) {
			if (resend) {
				assertSignInCurrent(resend.isSignInCurrent);
				// The restart gate refuses to mint a token while the instance is down.
				await resend.whenReachable();
				assertSignInCurrent(resend.isSignInCurrent);
			}
			const recovered = onSameConnection()
				&& await untilAborted(signal, authStore.recoverExpiredOperationToken(id))
				&& onSameConnection();
			throwIfAborted(signal);
			if (resend) {
				assertSignInCurrent(resend.isSignInCurrent);
				if (recovered) {
					await resend.whenReachable();
					assertSignInCurrent(resend.isSignInCurrent);
				}
			}
			const renewed = recovered ? resolveInstanceConnection(connection) : undefined;
			// Another tab may have stored a Basic credential meanwhile, which the resolver prefers to the recovered token.
			if (renewed?.mode === 'direct' && renewed.headers.Authorization?.startsWith('Bearer ')) {
				void response.body?.cancel().catch(() => {});
				response = await postArchiveRequest(renewed, archive, signal);
			}
		}
	}
	if (!response.ok) {
		const refusal = await readResponseRefusal(response);
		throwIfAborted(signal);
		if (resend && (response.status === 401 || response.status === 403)) {
			// Signing out can be what made Harper refuse it.
			assertSignInCurrent(resend.isSignInCurrent);
		}
		throw new HarperRefusalError(refusal ?? `Harper couldn't package ${archive.project} (status ${response.status}).`);
	}
	return response;
}

function contentType(response: Response): string {
	return (response.headers.get('content-type') ?? '').toLowerCase();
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
	const resolved = resolveInstanceConnection(connection);
	if (resolved.mode === 'proxy') {
		throw new Error('Packaging an application for a deploy needs a direct connection, not Fabric Connect.');
	}
	const deadline = timeoutSignal(ARCHIVE_TIMEOUT_MS);
	const combined = anySignal([signal, deadline.signal]);
	try {
		const response = await requestArchive(connection, resolved, { project, skipNodeModules }, combined.signal);
		if (contentType(response).includes('application/json')) {
			await response.body?.cancel().catch(() => {});
			throw new ArchiveNotStreamedError(project);
		}
		return await response.blob();
	} finally {
		deadline.cleanup();
		combined.cleanup();
	}
}

// `touch` runs per chunk, so it only stamps the time; the one timer re-arms itself for the time left. The time is
// `performance.now()`, which a system clock change doesn't move.
function idleTimeout(ms: number): {
	signal: AbortSignal;
	touch: () => void;
	/** Awaits something other than Harper, whose silence is timed afresh afterwards. */
	hold: (wait: Promise<void>) => Promise<void>;
	cleanup: () => void;
} {
	const controller = new AbortController();
	let lastActivity = performance.now();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const check = () => {
		const idle = performance.now() - lastActivity;
		if (idle >= ms) {
			controller.abort(new DOMException('The operation timed out.', 'TimeoutError'));
		} else {
			timer = setTimeout(check, ms - idle);
		}
	};
	timer = setTimeout(check, ms);
	return {
		signal: controller.signal,
		touch: () => {
			lastActivity = performance.now();
		},
		hold: async (wait) => {
			clearTimeout(timer);
			await wait;
			lastActivity = performance.now();
			timer = setTimeout(check, ms);
		},
		cleanup: () => clearTimeout(timer),
	};
}

interface ComponentArchiveDownloadParams extends Omit<ComponentArchiveParams, 'signal'>, SignInBound {
	file?: FileSystemFileHandle;
}

/**
 * Download `project`'s streamed archive into `file`, or as a Blob when there is none. The timeout is for a silence
 * rather than the whole download, which can run far longer than packaging alone.
 *
 * `file` gets the archive whole or not at all: a failure aborts its writable before it commits. That keeps no earlier
 * contents, because Chromium's save picker already created or emptied the file (`CreateAndTruncateFile` in
 * `content/browser/file_system_access/file_system_access_manager_impl.cc`).
 */
export async function downloadComponentArchive({
	connection,
	project,
	skipNodeModules,
	file,
	isSignInCurrent,
}: ComponentArchiveDownloadParams): Promise<Blob | undefined> {
	const whenReachable = () => waitUntilReachable(connection.id ?? OverallAppSignIn, { proxied: false });
	assertSignInCurrent(isSignInCurrent);
	await whenReachable();
	assertSignInCurrent(isSignInCurrent);
	const resolved = resolveInstanceConnection(connection);
	if (resolved.mode === 'proxy') {
		throw new Error('Streaming an application archive needs a direct connection, not Fabric Connect.');
	}
	const idle = idleTimeout(ARCHIVE_TIMEOUT_MS);
	try {
		const response = await requestArchive(
			connection,
			resolved,
			{ project, skipNodeModules },
			idle.signal,
			{ isSignInCurrent, whenReachable: () => idle.hold(whenReachable()) },
		);
		const type = contentType(response);
		if (type.includes('application/json')) {
			await response.body?.cancel().catch(() => {});
			throw new ArchiveNotStreamedError(project);
		}
		if (!response.body || !type.includes('application/gzip')) {
			await response.body?.cancel().catch(() => {});
			throw new Error(`Harper answered with ${type || 'no content type'} rather than an archive of ${project}.`);
		}
		idle.touch();
		const body = response.body.pipeThrough(
			new TransformStream<Uint8Array, Uint8Array>({
				transform(chunk, controller) {
					idle.touch();
					controller.enqueue(chunk);
				},
			}),
		);
		if (!file) {
			return await new Response(body, { headers: { 'content-type': 'application/gzip' } }).blob();
		}
		let writable: FileSystemWritableFileStream;
		try {
			await assertStillEmpty(file);
			writable = await file.createWritable();
		} catch (error) {
			await body.cancel().catch(() => {});
			throw error;
		}
		await body.pipeTo(writable, { preventClose: true });
		try {
			// The file changes only on close, and a long transfer leaves time for another download to have filled it.
			await assertStillEmpty(file);
			await writable.close();
		} catch (error) {
			await writable.abort().catch(() => {});
			throw error;
		}
		return undefined;
	} finally {
		idle.cleanup();
	}
}

export function usePackageComponentMutation() {
	return useMutation({
		mutationFn: packageComponent,
		// The download modal shows and logs its own failures.
		meta: { skipGlobalErrorToast: true },
	});
}
