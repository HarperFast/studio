import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useInstanceClientIdParams } from '@/config/useInstanceClient';
import { authStore } from '@/features/auth/store/authStore';
import { getClusterInfoQueryOptions } from '@/features/cluster/queries/getClusterInfoQuery';
import { useEditorView } from '@/features/instance/applications/hooks/useEditorView';
import { measureProjectPackage, packageCaution } from '@/features/instance/applications/lib/projectPackageSize';
import {
	supportsStreamedPackage,
	useDownloadApplicationMutation,
} from '@/integrations/api/instance/applications/packageComponent';
import { getRegistrationInfoQueryOptions } from '@/integrations/api/instance/status/getRegistrationInfo';
import { reportUnlessOffline } from '@/integrations/api/offlineError';
import { attemptToRestoreFocus } from '@/lib/attemptToRestoreFocus';
import { triggerBlobDownload } from '@/lib/download';
import { setWatchedValue, useWatchedValue } from '@/lib/events/watcher';
import { everyMemberRuns } from '@/lib/everyMemberRuns';
import { humanFileSize } from '@/lib/humanFileSize';
import { sendsThroughProxy } from '@/lib/urls/isDirectOperationsUrl';
import { describeError } from '@/react-query/queryClient';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangleIcon, DownloadIcon } from 'lucide-react';
import { ChangeEvent, MouseEvent, useCallback, useMemo, useReducer, useRef, useState } from 'react';
import { toast } from 'sonner';

export function DownloadApplicationModal() {
	const { value: isModalOpen, trigger } = useWatchedValue('ShowDownloadApplicationModal', false);

	const instanceParams = useInstanceClientIdParams();
	const { entityId, instanceClient } = instanceParams;
	const isCluster = instanceParams.entityType === 'cluster';
	const { openedEntry, rootEntries } = useEditorView();
	// mutateAsync, not mutate's per-call callbacks, which React Query drops once this modal unmounts.
	const { mutateAsync: downloadApplication, isPending, reset } = useDownloadApplicationMutation();
	const actionStatus = isPending ? 'Downloading' : 'Download';

	// Fabric Connect relays JSON, so only a direct connection can carry the stream. A page opened through the proxy stays
	// on it: another tab can remove the Fabric Connect flag, and the direct address may be unreachable.
	const connectsDirectly = () => !sendsThroughProxy(instanceClient) && authStore.isDirectConnection(entityId);
	const isDirect = connectsDirectly();
	const registration = useQuery({
		...getRegistrationInfoQueryOptions(instanceParams),
		enabled: isModalOpen && isDirect,
	});
	const cluster = useQuery({
		...getClusterInfoQueryOptions(entityId),
		enabled: isModalOpen && isDirect && isCluster,
	});
	// Any member can answer at a cluster's address. A version not read yet counts as too old, and so does one whose latest
	// read failed, which React Query still has the old answer for.
	const streams = isDirect
		&& registration.isSuccess && supportsStreamedPackage(registration.data.version)
		&& (!isCluster || (cluster.isSuccess && everyMemberRuns(cluster.data.instances ?? [], supportsStreamedPackage)));

	const [includeNodeModules, setIncludeNodeModules] = useState(false);
	const isRunning = useRef(false);
	const [, renderAgain] = useReducer((renders: number) => renders + 1, 0);

	// Measured from the cached `get_components` tree, so it costs no request and is ready
	// before the user commits to packaging.
	const measured = useMemo(
		() => measureProjectPackage(rootEntries, openedEntry?.project),
		[rootEntries, openedEntry?.project],
	);
	const caution = packageCaution(measured, includeNodeModules, streams);

	const includeNodeModulesChanged = useCallback((e: ChangeEvent<HTMLInputElement>) => {
		setIncludeNodeModules(e.target.checked);
	}, []);

	const closeModal = useCallback(() => {
		setWatchedValue('ShowDownloadApplicationModal', false);
		attemptToRestoreFocus(trigger);
	}, [trigger]);

	const onClickYes = async (e: MouseEvent) => {
		e.preventDefault();
		// isPending disables the button only a timer later.
		if (!openedEntry || isRunning.current) {
			return;
		}
		// Another tab can end the direct connection while this dialog is open, and the other route may need the warning.
		const direct = connectsDirectly();
		if (streams && !direct && packageCaution(measured, includeNodeModules)) {
			renderAgain();
			return;
		}
		isRunning.current = true;
		const { project } = openedEntry;
		closeModal();
		const cancellation = new AbortController();
		const toastId = toast.loading('Packaging...', {
			action: {
				label: 'Cancel',
				onClick: (event) => {
					// Otherwise sonner closes the toast, and the message that replaces it goes too.
					event.preventDefault();
					cancellation.abort();
				},
			},
		});
		const settled = { id: toastId, action: undefined };
		const signOuts = authStore.getSignOutMark(entityId);
		const stopListening = authStore.onExplorerAuthInvalidated(entityId, () => cancellation.abort());
		// Asked before anything names the project, since someone else may be signed in by then.
		const cancelled = () => {
			if (authStore.getSignOutMark(entityId) !== signOuts) {
				toast.info('Download cancelled: this connection was signed out.', settled);
				return true;
			}
			if (cancellation.signal.aborted) {
				toast.info('Download cancelled.', settled);
				return true;
			}
			return false;
		};
		try {
			const archive = await downloadApplication({
				project,
				skipNodeModules: !includeNodeModules,
				entityId,
				proxiedClient: direct ? undefined : instanceClient,
				signal: cancellation.signal,
			});
			if (cancelled()) {
				return;
			}
			toast.success('Download ready!', settled);
			triggerBlobDownload(archive, `${project}.tar.gz`);
		} catch (error) {
			if (cancelled()) {
				return;
			}
			reportUnlessOffline(error, '[harper] failed to download application');
			toast.error(`Could not download ${project}: ${describeError(error).message}`, settled);
		} finally {
			stopListening();
			isRunning.current = false;
			reset();
		}
	};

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
								{streams
									? 'Safari and private windows hold the whole archive in memory before it can be saved, so the tab may run '
										+ 'out of memory and crash partway through.'
									: 'Studio has to hold the whole archive in browser memory before it can be saved, so the tab may run out of '
										+ 'memory and crash partway through.'}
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
						disabled={isPending}
						autoFocus={true}
						onClick={onClickYes}
					>
						<DownloadIcon /> {caution && !isPending ? 'Download anyway' : actionStatus}
						{isPending ? '...' : ''}
					</Button>
				</div>
			</DialogContent>
		</Dialog>
	);
}
