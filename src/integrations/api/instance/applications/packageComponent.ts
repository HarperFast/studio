import { InstanceClientConfig } from '@/config/instanceClientConfig';
import { HarperRefusalError, readResponseRefusal } from '@/integrations/api/readResponseRefusal';
import {
	ResolvedInstanceConnection,
	resolveInstanceConnection,
	ResolveInstanceConnectionParams,
} from '@/integrations/api/sse/resolveInstanceConnection';
import { anySignal, timeoutSignal } from '@/lib/abortSignals';
import { wasAReleasedBeforeB } from '@/lib/string/wasAReleasedBeforeB';
import { useMutation } from '@tanstack/react-query';

interface PackageComponentParams {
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
}: PackageComponentParams & InstanceClientConfig): Promise<PackageResponse> {
	const { data } = await instanceClient.post(
		'/',
		{
			operation: 'package_component',
			package: packageName,
			project,
			skip_node_modules: skipNodeModules,
			skip_symlinks: skipSymlinks,
		},
		// A read, but every attempt builds the whole archive again.
		{ timeout: 300_000, skipGatewayRetry: true },
	);
	return data;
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

async function requestArchive(
	{ url, headers, credentials }: ResolvedInstanceConnection,
	{ project, skipNodeModules }: Pick<ComponentArchiveParams, 'project' | 'skipNodeModules'>,
	signal: AbortSignal,
): Promise<Response> {
	const response = await fetch(url, {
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
	if (!response.ok) {
		const refusal = await readResponseRefusal(response);
		throw new HarperRefusalError(refusal ?? `Harper couldn't package ${project} (status ${response.status}).`);
	}
	return response;
}

function contentType(response: Response): string {
	return response.headers.get('content-type') ?? '';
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
		const response = await requestArchive(resolved, { project, skipNodeModules }, combined.signal);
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

/** Aborts once `ms` pass without a `touch`. */
function idleTimeout(ms: number): { signal: AbortSignal; touch: () => void; cleanup: () => void } {
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const touch = () => {
		clearTimeout(timer);
		timer = setTimeout(() => controller.abort(new DOMException('The operation timed out.', 'TimeoutError')), ms);
	};
	touch();
	return { signal: controller.signal, touch, cleanup: () => clearTimeout(timer) };
}

interface ComponentArchiveDownloadParams extends Omit<ComponentArchiveParams, 'signal'> {
	/** Written as the archive arrives, and opened only once Harper has started sending one. */
	file?: FileSystemFileHandle;
}

/**
 * Download `project`'s streamed archive into `file`, or as a Blob when there is none. The timeout is for a silence
 * rather than the whole download, which can run far longer than packaging alone.
 *
 * `file` is committed only once the whole archive is written: any failure aborts its writable, which leaves an
 * existing file as it was.
 */
export async function downloadComponentArchive({
	connection,
	project,
	skipNodeModules,
	file,
}: ComponentArchiveDownloadParams): Promise<Blob | undefined> {
	const resolved = resolveInstanceConnection(connection);
	if (resolved.mode === 'proxy') {
		throw new Error('Streaming an application archive needs a direct connection, not Fabric Connect.');
	}
	const idle = idleTimeout(ARCHIVE_TIMEOUT_MS);
	try {
		const response = await requestArchive(resolved, { project, skipNodeModules }, idle.signal);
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
			return await new Response(body).blob();
		}
		let writable: FileSystemWritableFileStream;
		try {
			writable = await file.createWritable();
		} catch (error) {
			await body.cancel().catch(() => {});
			throw error;
		}
		await body.pipeTo(writable);
		return undefined;
	} finally {
		idle.cleanup();
	}
}

export function usePackageComponentMutation() {
	return useMutation({
		mutationFn: packageComponent,
	});
}
