import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { getInstanceClient } from '@/config/getInstanceClient';
import { useInstanceClientIdParams } from '@/config/useInstanceClient';
import { authStore } from '@/features/auth/store/authStore';
import { useEditorView } from '@/features/instance/applications/hooks/useEditorView';
import { measureProjectPackage, packageCaution } from '@/features/instance/applications/lib/projectPackageSize';
import {
	ArchiveNotStreamedError,
	downloadComponentArchive,
	SignInChangedError,
	supportsStreamedPackage,
	usePackageComponentMutation,
} from '@/integrations/api/instance/applications/packageComponent';
import { getRegistrationInfoQueryOptions } from '@/integrations/api/instance/status/getRegistrationInfo';
import { attemptToRestoreFocus } from '@/lib/attemptToRestoreFocus';
import { triggerBlobDownload } from '@/lib/download';
import { setWatchedValue, useWatchedValue } from '@/lib/events/watcher';
import { humanFileSize } from '@/lib/humanFileSize';
import { sendsThroughProxy } from '@/lib/urls/isDirectOperationsUrl';
import { describeError } from '@/react-query/queryClient';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangleIcon, DownloadIcon } from 'lucide-react';
import { ChangeEvent, MouseEvent, useCallback, useMemo, useState } from 'react';
import { toast } from 'sonner';

/**
 * Decode the base64 archive Harper returns into bytes.
 *
 * Allocates once and fills in a loop rather than `Uint8Array.from(str, c => c.charCodeAt(0))`,
 * which runs a JS callback per byte — hundreds of millions of them for a large application,
 * all on the main thread. This is still O(n) memory on top of the `atob` copy, which is why the
 * modal warns before taking this path — see `packageCaution`.
 */
function decodeArchive(payload: string): Uint8Array<ArrayBuffer> {
	const binary = atob(payload);
	// Allocated over an explicit ArrayBuffer: a bare `new Uint8Array(n)` widens to
	// ArrayBufferLike, which TS 5.7+ rejects as a BlobPart.
	const bytes = new Uint8Array(new ArrayBuffer(binary.length));
	for (let i = 0; i < binary.length; i++) {
		bytes[i] = binary.charCodeAt(i);
	}
	return bytes;
}

type SaveFilePicker = (options: {
	suggestedName: string;
	types: { description: string; accept: Record<string, string[]> }[];
}) => Promise<FileSystemFileHandle>;

function saveFilePicker(): SaveFilePicker | undefined {
	const picker = (window as { showSaveFilePicker?: SaveFilePicker }).showSaveFilePicker;
	return typeof picker === 'function' ? picker.bind(window) : undefined;
}

const ARCHIVE_TYPES = [{ description: 'Gzipped tar archive', accept: { 'application/gzip': ['.gz'] } }];

function archiveFileName(project: string): string {
	return `${project}.tar.gz`;
}

function emptyFileNote(file: FileSystemFileHandle | undefined): { description?: string } {
	return file ? { description: `${file.name} was left empty.` } : {};
}

class FileFilledError extends Error {
	constructor() {
		super('it is no longer empty, so it was left as it is.');
		this.name = 'FileFilledError';
	}
}

/** The "Download anyway" warning never expires, so a later download may have been saved to the file it picked. */
async function assertStillEmpty(file: FileSystemFileHandle): Promise<void> {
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

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

type Transport = 'file' | 'blob' | 'buffered';

export function DownloadApplicationModal() {
	const { value: isModalOpen, trigger } = useWatchedValue('ShowDownloadApplicationModal', false);

	const instanceParams = useInstanceClientIdParams();
	const { openedEntry, rootEntries } = useEditorView();
	// mutateAsync, not mutate's per-call callbacks: the "Download anyway" toast outlives this modal, and React Query
	// drops those callbacks once their observer unmounts.
	const { mutateAsync: packageComponent, isPending: isPackaging, isSuccess } = usePackageComponentMutation();
	const [isStreaming, setIsStreaming] = useState(false);
	const [isPicking, setIsPicking] = useState(false);
	const [pickerFailed, setPickerFailed] = useState(false);
	const isPending = isPackaging || isStreaming || isPicking;
	const actionStatus = isSuccess ? `Downloaded` : isPending ? `Downloading` : 'Download';

	// A page opened through the proxy stays on it: another tab can remove the Fabric Connect flag, and the direct address
	// may be unreachable.
	const proxiedClient = sendsThroughProxy(instanceParams.instanceClient) ? instanceParams.instanceClient : undefined;
	// Fabric Connect relays JSON, so only a direct connection can carry the stream.
	const isDirect = !proxiedClient && authStore.isDirectConnection(instanceParams.entityId);
	const { data: registration, isPending: isReadingVersion } = useQuery({
		...getRegistrationInfoQueryOptions(instanceParams),
		enabled: isModalOpen,
	});
	const versionPending = isDirect && isReadingVersion;
	const streams = isDirect && supportsStreamedPackage(registration?.version);
	const transport: Transport = !streams ? 'buffered' : saveFilePicker() && !pickerFailed ? 'file' : 'blob';

	const [includeNodeModules, setIncludeNodeModules] = useState(false);

	// Measured from the cached `get_components` tree, so it costs no request and is ready
	// before the user commits to packaging.
	const measured = useMemo(
		() => measureProjectPackage(rootEntries, openedEntry?.project),
		[rootEntries, openedEntry?.project],
	);
	const caution = transport === 'file' || versionPending ? undefined : packageCaution(measured, includeNodeModules);

	const includeNodeModulesChanged = useCallback((e: ChangeEvent<HTMLInputElement>) => {
		setIncludeNodeModules(e.target.checked);
	}, []);

	const closeModal = useCallback(() => {
		setWatchedValue('ShowDownloadApplicationModal', false);
		attemptToRestoreFocus(trigger);
	}, [trigger]);

	const downloadBuffered = useCallback(async (
		project: string,
		packageName: string | undefined,
		skipNodeModules: boolean,
		isSignInCurrent: () => boolean,
		file?: FileSystemFileHandle,
	) => {
		const toastId = toast.loading('Packaging...');
		const leftEmpty = emptyFileNote(file);
		const saveFailed = (error: unknown) =>
			toast.error(`Could not save ${file?.name}: ${messageOf(error)}`, {
				id: toastId,
				...(error instanceof FileFilledError ? {} : leftEmpty),
			});
		try {
			if (file) {
				await assertStillEmpty(file);
			}
		} catch (error) {
			saveFailed(error);
			return;
		}
		let payload: string;
		try {
			({ payload } = await packageComponent({
				packageName,
				project,
				skipNodeModules,
				isSignInCurrent,
				// Not the page's direct client, which keeps the credential it was built with after another tab replaces it.
				instanceClient: proxiedClient ?? getInstanceClient({ id: instanceParams.entityId }),
			}));
		} catch (error) {
			if (!(error instanceof SignInChangedError)) {
				console.error('[harper] failed to package application', error);
			}
			toast.error(`Could not package ${project}: ${describeError(error).message}`, { id: toastId, ...leftEmpty });
			return;
		}
		// A payload past V8's ~512 MB string cap throws here rather than in transport.
		let archive: Blob;
		try {
			archive = new Blob([decodeArchive(payload)], { type: 'application/gzip' });
		} catch (error) {
			toast.error(
				`${project} was packaged, but is too large for the browser to save. `
					+ `Copy it off the host directly instead.`,
				{ id: toastId, ...leftEmpty },
			);
			console.error('[harper] failed to decode downloaded application archive', error);
			return;
		}
		if (!file) {
			toast.success('Download ready!', { id: toastId });
			triggerBlobDownload(archive, archiveFileName(project));
			return;
		}
		try {
			// Packaging can take minutes, long enough for another download to the same file.
			await assertStillEmpty(file);
			const writable = await file.createWritable();
			try {
				await writable.write(archive);
				await writable.close();
			} catch (error) {
				await writable.abort().catch(() => {});
				throw error;
			}
		} catch (error) {
			saveFailed(error);
			return;
		}
		toast.success(`Saved ${file.name}`, { id: toastId });
	}, [packageComponent, proxiedClient, instanceParams.entityId]);

	const downloadStreamed = useCallback(async (
		project: string,
		packageName: string | undefined,
		skipNodeModules: boolean,
		isSignInCurrent: () => boolean,
		file: FileSystemFileHandle | undefined,
	) => {
		const toastId = toast.loading('Packaging...');
		setIsStreaming(true);
		try {
			const archive = await downloadComponentArchive({
				connection: { id: instanceParams.entityId },
				project,
				skipNodeModules,
				isSignInCurrent,
				file,
			});
			toast.success(file ? `Saved ${file.name}` : 'Download ready!', { id: toastId });
			if (archive) {
				triggerBlobDownload(archive, archiveFileName(project));
			}
		} catch (error) {
			if (error instanceof ArchiveNotStreamedError) {
				toast.warning(`This instance can’t stream ${project}`, {
					id: toastId,
					description: 'Downloading it anyway means holding the whole archive in browser memory, '
						+ 'so a large application may crash the tab.'
						+ (file ? ` Until then, ${file.name} is empty.` : ''),
					action: {
						label: 'Download anyway',
						onClick: () => void downloadBuffered(project, packageName, skipNodeModules, isSignInCurrent, file),
					},
					cancel: { label: 'Cancel', onClick: () => undefined },
					duration: Infinity,
				});
				return;
			}
			if (!(error instanceof SignInChangedError)) {
				console.error('[harper] failed to download application archive', error);
			}
			toast.error(`Could not download ${project}: ${messageOf(error)}`, { id: toastId, ...emptyFileNote(file) });
		} finally {
			setIsStreaming(false);
		}
	}, [instanceParams.entityId, downloadBuffered]);

	const onClickYes = useCallback((e: MouseEvent) => {
		e.preventDefault();
		if (!openedEntry) {
			return;
		}
		const { project, package: packageName } = openedEntry;
		const skipNodeModules = !includeNodeModules;
		// The save dialog and the "Download anyway" toast can both be answered after a sign-out.
		const isSignInCurrent = authStore.captureSignIn(instanceParams.entityId);
		if (transport === 'buffered') {
			closeModal();
			void downloadBuffered(project, packageName, skipNodeModules, isSignInCurrent);
			return;
		}
		const picker = transport === 'file' ? saveFilePicker() : undefined;
		if (!picker) {
			closeModal();
			void downloadStreamed(project, packageName, skipNodeModules, isSignInCurrent, undefined);
			return;
		}
		// Opened before anything is awaited: the picker needs this click's user activation.
		setIsPicking(true);
		picker({ suggestedName: archiveFileName(project), types: ARCHIVE_TYPES }).then(
			(file) => {
				setIsPicking(false);
				closeModal();
				return downloadStreamed(project, packageName, skipNodeModules, isSignInCurrent, file);
			},
			(error: unknown) => {
				setIsPicking(false);
				if (error instanceof DOMException && error.name === 'AbortError') {
					return;
				}
				setPickerFailed(true);
				toast.error(`Could not open the save dialog: ${messageOf(error)}`, {
					description: 'Download again to save it through the browser instead.',
				});
			},
		);
	}, [
		openedEntry,
		includeNodeModules,
		instanceParams.entityId,
		transport,
		closeModal,
		downloadBuffered,
		downloadStreamed,
	]);

	return (
		<Dialog onOpenChange={closeModal} open={isModalOpen}>
			<DialogContent aria-describedby={undefined} className="text-popover-foreground">
				<DialogHeader>
					<DialogTitle>Download Application</DialogTitle>
					<DialogDescription>
						This will package up the contents of <strong>{openedEntry?.project}</strong> into a gzipped file.
						{measured && (
							<>
								{' '}
								{
									/*
								  A zero total from an instance that reports no sizes is not "0 B" — quoting it
								  would dress up a complete absence of information as a reassuringly small
								  number. Give the file count, which is real, and let the alert below carry
								  the uncertainty.
								*/
								}
								{measured.bytes > 0
									&& `${measured.exact ? 'About' : 'At least'} ${humanFileSize(measured.bytes)} across `}
								{new Intl.NumberFormat().format(measured.fileCount)} {measured.fileCount === 1 ? 'file' : 'files'}
								{measured.bytes > 0 ? '' : ' of unreported size'}
								{includeNodeModules ? ', plus node modules' : ''}.
							</>
						)}
					</DialogDescription>
				</DialogHeader>

				{caution && (
					<Alert variant="warning">
						<AlertTriangleIcon />
						<AlertTitle>
							{caution === 'large' ? 'This is a large download' : 'This download’s size is unknown'}
						</AlertTitle>
						<AlertDescription>
							{caution === 'unmeasured' && (
								<p>
									This instance didn’t report file sizes, so there’s no way to tell up front whether this application is
									small enough to download.
								</p>
							)}
							<p>
								Studio has to hold the whole archive in browser memory before it can be saved, so the tab may run out of
								memory and crash partway through.
							</p>
							<p>
								Copying the application off the host directly — <code>scp</code>, or the Harper CLI — is more reliable
								{caution === 'large' ? ' at this size' : ' when the size is unknown'}.
							</p>
						</AlertDescription>
					</Alert>
				)}

				<Label className="flex">
					<Input
						type="checkbox"
						className="w-6"
						disabled={isPending}
						checked={includeNodeModules}
						onChange={includeNodeModulesChanged}
					/>
					<span className="pl-4 pr-8 flex-1 py-2.5">Include Node Modules</span>
				</Label>

				<div className="flex w-full gap-4">
					<Button type="button" variant="ghostOutline" className="w-full" onClick={closeModal}>
						Cancel
					</Button>
					<Button
						variant="positive"
						type="button"
						className="w-full"
						disabled={isPending || versionPending}
						autoFocus={true}
						onClick={onClickYes}
					>
						<DownloadIcon /> {caution && !isPending && !isSuccess ? 'Download anyway' : actionStatus}
						{isPending ? '...' : ''}
					</Button>
				</div>
			</DialogContent>
		</Dialog>
	);
}
