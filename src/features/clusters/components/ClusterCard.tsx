import { ConfirmDeletionModal } from '@/components/ConfirmDeletionModal';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdownMenu';
import { EntityContextMenu, type EntityMenuItem, renderEntityMenuItems } from '@/components/ui/entityMenu';
import { isBeingUpdated, isFailed, isPendingUpdate } from '@/components/ui/utils/badgeStatus';
import { activeClusterStatuses, deletedClusterStatuses } from '@/config/clusterStatuses';
import { isLocalStudio } from '@/config/constants';
import { useInstanceClient } from '@/config/useInstanceClient';
import { authStore } from '@/features/auth/store/authStore';
import { describeSyncSummary } from '@/features/cluster/cloneProgress';
import { isDrainedRestart } from '@/features/cluster/drainedRestart';
import { getClusterInfo, getClusterInfoQueryOptions } from '@/features/cluster/queries/getClusterInfoQuery';
import { clusterSignInIds } from '@/features/cluster/terminatedClusterSignIns';
import { CardLinkAffordance, ClusterCardAction } from '@/features/clusters/components/ClusterCardAction';
import { ClusterContainerOpModals } from '@/features/clusters/components/ClusterContainerOpModals';
import { ClusterProgress } from '@/features/clusters/components/ClusterProgress';
import { ClusterRestartStatus } from '@/features/clusters/components/ClusterRestartStatus';
import { SafeModeConfirmDialog } from '@/features/clusters/components/SafeModeConfirmDialog';
import type { ClusterListItem } from '@/features/clusters/lib/clusterListModel';
import {
	describeGrantExpiry,
	describeGrantReminder,
	type ExpirySeverity,
	isStartBlocked,
	upgradeSearch,
} from '@/features/clusters/lib/grantExpiry';
import { terminateRefusal } from '@/features/clusters/lib/terminateRefusal';
import { describeTermination, useTerminateClusterMutation } from '@/features/clusters/mutations/terminateCluster';
import { useClusterPreset } from '@/features/clusters/presets/usePresetSetup';
import { ExtensionIcon } from '@/features/instance/extensions/ExtensionIcon';
import { useInstanceAuth } from '@/hooks/useAuth';
import { useClusterContainerOps } from '@/hooks/useClusterContainerOps';
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard';
import { useLocalStorage } from '@/hooks/useLocalStorage';
import { useContainerOpsPermission, useOrganizationClusterPermissions } from '@/hooks/usePermissions';
import { clusterIsSelfManaged } from '@/integrations/api/clusterIsSelfManaged';
import { onInstanceLogoutSubmit } from '@/integrations/api/instance/auth/onInstanceLogoutSubmit';
import { excludeFalsy } from '@/lib/arrays/excludeFalsy';
import { cn } from '@/lib/cn';
import { LocalStorageKeys } from '@/lib/storage/localStorageKeys';
import { buildAbsoluteLinkToPage } from '@/lib/urls/buildAbsoluteLinkToPage';
import { getOperationsUrlForCluster } from '@/lib/urls/getOperationsUrlForCluster';
import { shouldToastOwnFailure } from '@/react-query/queryClient';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useRouter } from '@tanstack/react-router';
import {
	ChevronDown,
	ClipboardIcon,
	CopyIcon,
	GitGraphIcon,
	GlobeIcon,
	KeyIcon,
	LifeBuoyIcon,
	Loader2,
	PlayIcon,
	RefreshCwIcon,
	RocketIcon,
	RotateCwIcon,
	ScaleIcon,
	ServerIcon,
	SquareIcon,
	TrashIcon,
} from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';
import { toast } from 'sonner';

// Every status pill on the card shares one size; the expiry and Trial pills are also tinted by
// urgency, and each tone clears AA in both themes. The date beside a pill uses 70% foreground in
// dark, where the theme's muted grey falls under AA on the card.
const STATUS_PILL = 'rounded-md px-2.5 py-1';
const PILL_TONE: Record<ExpirySeverity, string> = {
	info:
		'border-violet-400/70 bg-violet-50 text-violet-700 dark:border-violet-400/60 dark:bg-violet-400/10 dark:text-violet-200',
	warning:
		'border-amber-500/60 bg-amber-50 text-amber-800 dark:border-amber-400/60 dark:bg-amber-400/10 dark:text-amber-200',
	critical: 'border-red-500/60 bg-red-50 text-red-700 dark:border-red-400/60 dark:bg-red-400/10 dark:text-red-200',
};
/** A comp is a gift, so its pill is the one good-news colour on the card. */
const COMPED_PILL =
	'border-green-500/60 bg-green-50 text-green-700 dark:border-green-400/60 dark:bg-green-400/10 dark:text-green-200';
const PILL_DATE = 'text-sm text-muted-foreground dark:text-foreground/70';

export function ClusterCard({ item: summary }: { item: ClusterListItem }) {
	const { cluster } = summary;
	const clusterIds = { organizationId: cluster.organizationId, clusterId: cluster.id };
	const syncLabel = describeSyncSummary(summary.syncSummary);
	const preset = useClusterPreset(cluster);
	const router = useRouter();
	const queryClient = useQueryClient();
	const operationsUrl = useMemo(() => getOperationsUrlForCluster(cluster), [cluster]);
	const instanceClient = useInstanceClient({ operationsUrl });
	const auth = useInstanceAuth(cluster.id);
	const [, setSavedClusterState] = useLocalStorage<unknown | null>(LocalStorageKeys.SavedClusterState, null);

	const { view, update, remove, create } = useOrganizationClusterPermissions(cluster.organizationId, cluster.id);
	const canRunContainerOps = useContainerOpsPermission(cluster.organizationId);
	const { mutate: terminateCluster, isPending: isTerminateClusterPending } = useTerminateClusterMutation();

	const [signingOut, setSigningOut] = useState(false);
	const [isTerminateClusterModalOpen, setIsTerminateClusterModalOpen] = useState(false);
	const [stopConfirmOpen, setStopConfirmOpen] = useState(false);
	const [restartDialogOpen, setRestartDialogOpen] = useState(false);
	const [safeModeAction, setSafeModeAction] = useState<'start' | 'restart' | null>(null);
	const { run: runClusterOp, isPending: isClusterOpPending } = useClusterContainerOps(cluster);

	// Container-op availability by cluster state (see the per-instance menu for the same idea):
	//   RUNNING → Restart, Restart in safe mode, Stop     STOPPED → Start, Start in safe mode
	//   PARTIAL → Start, Stop, Restart (some up, some down)
	const isClusterRunning = cluster.status === 'RUNNING';
	const isClusterStopped = cluster.status === 'STOPPED';
	const isClusterPartial = cluster.status === 'PARTIAL';

	const isActive = useMemo(
		() => !!(cluster.status && activeClusterStatuses.includes(cluster.status)),
		[cluster.status],
	);
	const expiry = useMemo(() => describeGrantExpiry(cluster), [cluster]);
	const trial = useMemo(() => describeGrantReminder(cluster), [cluster]);
	// A plan-ended cluster can't be restarted — the start gate refuses it with a 402. Buying a plan
	// is the only way back up, so the card routes to the editor instead of the instances page.
	const upgradeHref = expiry?.needsUpgrade ? `/${cluster.organizationId}/${cluster.id}/edit` : undefined;
	const isSelfManaged = clusterIsSelfManaged(cluster);
	// Only STARTING is blocked — the server admits `stop` unconditionally, and a suspended cluster
	// can still be RUNNING or PARTIAL for the whole grace window. Hiding the group on this alone took
	// Stop and Restart away from a running cluster and left Terminate as the only offer.
	const startBlocked = isStartBlocked(cluster);
	// The group is hidden only when it would otherwise be a heading over nothing: a stopped cluster
	// whose only actions are the two Starts that are now refused.
	const blockedAndDown = startBlocked && !isClusterRunning && !isClusterPartial;
	// Self-hosted clusters have no managed container lifecycle — Harper doesn't control their
	// runtime — so the whole Container action group is hidden for them (matching ClusterStateMenu).
	const showContainerActions = canRunContainerOps && !isSelfManaged && !blockedAndDown;
	const isFabricConnect = authStore.checkForFabricConnect(cluster.id);
	const isDirectConnect = !isFabricConnect && !!auth.user;
	const isTerminated = useMemo(
		() => !!(cluster.status && deletedClusterStatuses.includes(cluster.status)),
		[cluster.status],
	);
	const isTerminating = cluster.status === 'TERMINATING';
	const terminateRefused = terminateRefusal(cluster.status);
	const clusterHasFailed = useMemo(
		() => !!(cluster.status && isFailed(cluster.status)),
		[cluster.status],
	);
	// Version can be edited from any settled state (including FAILED) — just not
	// while the cluster is actively provisioning, cloning, draining or upgrading.
	const canEditVersion = update && !isSelfManaged && !isTerminated
		&& !isBeingUpdated(cluster.status) && !isPendingUpdate(cluster.status);

	const onSignOutClick = useCallback(async () => {
		setSigningOut(true);
		try {
			const members = await getClusterInfo(cluster.id).then(
				(details) => clusterSignInIds(details ?? cluster),
				(err: unknown) => {
					// The card's own record, from the organization, lists no instances, so they come from the cluster's
					// details last read, if still cached, and from the sign-ins made under this cluster, which those
					// details may predate (HarperFast/studio#2200).
					console.debug('Cluster lookup failed, using its cached details', err instanceof Error ? err.message : err);
					const cached = queryClient.getQueryData(getClusterInfoQueryOptions(cluster.id).queryKey);
					return [...clusterSignInIds(cached ?? cluster), ...authStore.signInsOfCluster(cluster.id)];
				},
			);
			// Not awaited: it forgets the members before its first await and its logouts never reject, so waiting would
			// only hold the card's menu on a member that doesn't answer.
			void authStore.signOutEntities(members.filter((id) => id !== cluster.id));
			try {
				await onInstanceLogoutSubmit({ entityId: cluster.id, instanceClient });
			} catch (err) {
				// Debug, like authStore's other best-effort logouts: the RUM SDK files a console.error as an error
				// (#1658), and the whole Axios error carries the request's credentials.
				console.debug('Cluster logout failed, signing out locally', err instanceof Error ? err.message : err);
			}
			authStore.signOutEntitiesLocally([cluster.id]);
		} finally {
			setSigningOut(false);
		}
	}, [cluster, instanceClient, queryClient]);

	const onTryAgainClick = useCallback(() => {
		setSavedClusterState(cluster);
		void router.navigate({ to: `/${cluster.organizationId}/new-cluster` });
	}, [cluster, router, setSavedClusterState]);

	const onTerminateClick = useCallback(() => setIsTerminateClusterModalOpen(true), []);

	const handleTerminatedCluster = useCallback(() => {
		const organizationId = cluster.organizationId;
		terminateCluster(cluster.id, {
			onSuccess: async (result) => {
				await queryClient.invalidateQueries({
					queryKey: [organizationId],
					refetchType: 'active',
				});
				await router.invalidate();
				toast.success('Success', {
					description: describeTermination(result, isSelfManaged),
					duration: 5000,
					action: {
						label: 'Dismiss',
						onClick: () => toast.dismiss(),
					},
				});
				setIsTerminateClusterModalOpen(false);
			},
			onError: (error) => {
				if (shouldToastOwnFailure(error)) {
					toast.error('Error', {
						description: isSelfManaged
							? `Failed to remove cluster: ${cluster.name}`
							: `Failed to terminate cluster: ${cluster.name}.`,
						duration: 5000,
						action: {
							label: 'Dismiss',
							onClick: () => toast.dismiss(),
						},
					});
				}
				setIsTerminateClusterModalOpen(false);
			},
		});
	}, [router, cluster.organizationId, cluster.id, cluster.name, terminateCluster, isSelfManaged, queryClient]);

	// The whole card opens the cluster home (overview) for the normal "Open" case — including
	// self-hosted clusters, which get their own overview. A managed cluster with no FQDN yet opens its
	// instances; resetPassword (→ Finish Setup / Pending) keeps its explicit CTA in ClusterCardAction.
	// Stopped/partial clusters aren't "active" but must still be reachable: a fully-stopped cluster
	// opens its instances page (where you start them back up); a partial cluster (some instances still
	// running) opens the cluster overview like a normal cluster.
	// A managed cluster mid-build or mid-update opens the screen tracking it, for every viewer — Starting-up
	// explains the 403 central manager gives non-admins until a new cluster's setup is finished. A delete and a restart
	// that moves traffic away, which can take over an hour, report on the overview.
	const progressHref = isTerminating || isDrainedRestart(cluster)
		? `/${cluster.organizationId}/${cluster.id}`
		: isSelfManaged
		? undefined
		: cluster.status === 'PROVISIONING'
		? `/${cluster.organizationId}/${cluster.id}/starting-up`
		: cluster.status === 'UPDATING'
		? `/${cluster.organizationId}/${cluster.id}/scaling`
		: undefined;
	const cardHref = !view || (isTerminated && !isTerminating)
		? undefined
		: progressHref
		? progressHref
		: upgradeHref && update
		? upgradeHref
		: cluster.status === 'STOPPED'
		? `/${cluster.organizationId}/${cluster.id}/instances`
		: cluster.status === 'PARTIAL'
		? `/${cluster.organizationId}/${cluster.id}`
		: !isActive
		? undefined
		: isSelfManaged
		? `/${cluster.organizationId}/${cluster.id}`
		: !cluster.fqdn
		? `/${cluster.organizationId}/${cluster.id}/instances`
		: !cluster.resetPassword
		? `/${cluster.organizationId}/${cluster.id}`
		: undefined;

	const opensProgress = !!progressHref && cardHref === progressHref;
	const clusterFQDN = cluster.domains?.[0]?.domain || cluster.fqdn;
	const [onCopyFQDNClick, onCopyAPIClick] = useCopyToClipboard(
		`${clusterFQDN}`,
		`https://${clusterFQDN}`,
	);

	const menuItems: EntityMenuItem[] = [
		{ type: 'label' as const, key: 'label', className: 'text-gray-600 text-xs', label: 'Options' },
		{ type: 'separator' as const, key: 'label-separator' },
		isActive && update && !auth.isLoading && (!isDirectConnect || isFabricConnect) && {
			key: 'sign-in',
			to: buildAbsoluteLinkToPage(clusterIds, 'sign-in'),
			disabled: signingOut,
			icon: <KeyIcon className="text-green" />,
			label: 'Direct Sign In',
		},
		isActive && view && !!operationsUrl && !auth.isLoading && isDirectConnect && {
			key: 'direct-sign-out',
			onClick: onSignOutClick,
			disabled: signingOut,
			label: 'Direct Sign Out',
		},
		!!(upgradeHref || expiry?.upgradeLabel) && update && {
			key: 'upgrade',
			to: buildAbsoluteLinkToPage(clusterIds, 'edit'),
			// Same as the banner and the strip: a trial lands on the conversion target, not on the plan that
			// just expired — without it the editor opens on the dead trial with submit disabled.
			search: upgradeSearch(cluster),
			disabled: signingOut,
			icon: <ScaleIcon className="text-purple-600" />,
			label: expiry?.upgradeLabel ?? 'Choose a Plan',
		},
		isActive && update && {
			key: 'edit',
			to: buildAbsoluteLinkToPage(clusterIds, 'edit'),
			disabled: signingOut,
			icon: <ScaleIcon className="text-purple-600" />,
			label: isSelfManaged ? 'Edit' : 'Edit Scaling',
		},
		canEditVersion && {
			key: 'edit-version',
			to: buildAbsoluteLinkToPage(clusterIds, 'edit/version'),
			disabled: signingOut,
			icon: <GitGraphIcon className="text-fuchsia-300" />,
			label: 'Edit Version',
		},
		isActive && update && !isLocalStudio && !clusterIsSelfManaged(cluster) && {
			key: 'domains',
			to: buildAbsoluteLinkToPage(clusterIds, 'domains'),
			disabled: signingOut,
			icon: <GlobeIcon className="text-cyan-400" />,
			label: 'Domains',
		},
		isActive && view && {
			key: 'instances',
			to: buildAbsoluteLinkToPage(clusterIds, 'instances'),
			disabled: signingOut,
			icon: <ServerIcon className="text-orange-300" />,
			label: 'Instances',
		},
		isActive && view && !!auth.user && {
			key: 'deployments',
			to: buildAbsoluteLinkToPage(clusterIds, 'config/deployments'),
			disabled: signingOut,
			icon: <RocketIcon className="text-sky-400" />,
			label: 'Deployments',
		},

		showContainerActions && (isClusterRunning || isClusterStopped || isClusterPartial)
		&& { type: 'separator' as const, key: 'container-separator' },
		showContainerActions && (isClusterRunning || isClusterStopped || isClusterPartial)
		&& { type: 'label' as const, key: 'container-label', className: 'text-gray-600 text-xs', label: 'Container' },
		showContainerActions && !startBlocked && (isClusterStopped || isClusterPartial) && {
			key: 'container-start',
			disabled: isClusterOpPending,
			onClick: () => void runClusterOp('start', { safeMode: false, strategy: 'parallel' }),
			icon: <PlayIcon />,
			label: 'Start',
		},
		showContainerActions && !startBlocked && isClusterStopped && {
			key: 'container-start-safe',
			disabled: isClusterOpPending,
			onClick: () => setSafeModeAction('start'),
			icon: <LifeBuoyIcon />,
			label: 'Start in safe mode',
		},
		showContainerActions && (isClusterRunning || isClusterPartial) && {
			key: 'container-restart',
			disabled: isClusterOpPending,
			onClick: () => setRestartDialogOpen(true),
			icon: <RotateCwIcon />,
			label: 'Restart',
		},
		showContainerActions && isClusterRunning && {
			key: 'container-restart-safe',
			disabled: isClusterOpPending,
			onClick: () => setSafeModeAction('restart'),
			icon: <LifeBuoyIcon />,
			label: 'Restart in safe mode',
		},
		showContainerActions && (isClusterRunning || isClusterPartial) && {
			key: 'container-stop',
			variant: 'destructive' as const,
			disabled: isClusterOpPending,
			onClick: () => setStopConfirmOpen(true),
			icon: <SquareIcon />,
			label: 'Stop',
		},

		isActive && view && !!cluster.fqdn && { type: 'separator' as const, key: 'copy-separator' },
		isActive && view && !!cluster.fqdn && {
			key: 'copy-host-name',
			onClick: onCopyFQDNClick,
			disabled: signingOut,
			icon: <ClipboardIcon />,
			label: 'Copy Host Name',
		},
		isActive && view && !!cluster.fqdn && {
			key: 'copy-api-url',
			onClick: onCopyAPIClick,
			disabled: signingOut,
			icon: <ClipboardIcon />,
			label: 'Copy API URL',
		},

		clusterHasFailed && create && {
			key: 'try-again',
			onClick: onTryAgainClick,
			className: 'focus:bg-green/70 focus:text-white',
			label: 'Try Again',
		},
		!isTerminated && remove && isActive && { type: 'separator' as const, key: 'remove-separator' },
		!isTerminated && remove && {
			key: 'remove',
			onClick: onTerminateClick,
			disabled: !!terminateRefused,
			className: 'focus:bg-red/70 focus:text-white',
			icon: <TrashIcon className="text-red-300" />,
			label: isSelfManaged ? 'Remove' : 'Terminate',
		},
		!isTerminated && remove && !!terminateRefused && {
			type: 'label' as const,
			key: 'remove-refused',
			className: 'max-w-56 pt-0 text-xs font-normal text-muted-foreground',
			label: terminateRefused,
		},
	].filter(excludeFalsy);

	return (
		<>
			<EntityContextMenu items={isTerminated ? [] : menuItems}>
				<Card
					className={`group/cluster relative isolate min-w-0 h-full overflow-hidden border border-border bg-card/30 py-0 gap-0 shadow-sm transition-[background-color,border-color,box-shadow] duration-200 motion-reduce:transition-none ${
						cardHref
							? 'cursor-pointer hover:border-primary hover:bg-card/70 hover:shadow-xl hover:shadow-primary/20 hover:ring-2 hover:ring-primary/70 dark:hover:border-violet-400 dark:hover:ring-violet-400/70'
							: ''
					}`}
				>
					{cardHref && (
						<Link
							to={cardHref}
							search={cardHref === upgradeHref ? upgradeSearch(cluster) : undefined}
							aria-label={opensProgress
								? `View progress for ${cluster.name}`
								: `${isSelfManaged || cluster.fqdn ? 'Open' : 'View'} ${cluster.name}`}
							className="absolute inset-0 z-1 cursor-pointer rounded-[inherit] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
						/>
					)}
					<CardHeader className="gap-3 bg-linear-to-br from-transparent via-primary/5 to-primary/15 dark:from-primary/15 dark:to-transparent px-5 py-5">
						<div className="flex items-start justify-between gap-3">
							<div className="flex min-w-0 flex-wrap items-center gap-2 pt-1">
								<Badge
									variant={summary.category === 'failed'
										? 'destructive'
										: summary.category === 'attention'
										? 'warning'
										: summary.category === 'running'
										? 'success'
										: 'secondary'}
									className="rounded-full"
								>
									<span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
									{summary.label}
								</Badge>
								{syncLabel && (
									<Badge variant="warning" className="rounded-full">
										<RefreshCwIcon
											aria-hidden="true"
											className="animate-[spin_2.5s_linear_infinite] motion-reduce:animate-none"
										/>
										{syncLabel}
									</Badge>
								)}
								{preset && (
									<Badge variant="outline" className="rounded-full" title="What this cluster was created for">
										<ExtensionIcon name={preset.icon} className="size-3" />
										{preset.name}
									</Badge>
								)}
								<span className="text-xs text-muted-foreground">{summary.hosting}</span>
							</div>
							{!isTerminated && (
								<DropdownMenu>
									<DropdownMenuTrigger
										aria-label="Cluster options"
										onClick={(e) => e.stopPropagation()}
										className="relative z-10 inline-flex shrink-0 items-center gap-1.5 rounded-md border border-primary/25 bg-background/60 px-2.5 py-1.5 text-xs font-medium text-foreground shadow-sm transition-colors hover:border-primary/60 hover:bg-primary/15 focus-visible:outline-2 focus-visible:outline-ring"
									>
										Options <ChevronDown className="size-3.5" aria-hidden="true" />
									</DropdownMenuTrigger>
									<DropdownMenuContent align="end">
										{renderEntityMenuItems(menuItems, 'dropdown')}
									</DropdownMenuContent>
								</DropdownMenu>
							)}
						</div>
						<CardTitle>
							<h2 className="break-words text-xl font-semibold leading-snug">{cluster.name}</h2>
						</CardTitle>
						<CardDescription className="flex min-w-0 items-center gap-3 justify-between">
							{clusterFQDN
								? (
									<>
										<span className="min-w-0 truncate" title={clusterFQDN}>{clusterFQDN}</span>
										<button
											type="button"
											aria-label="Copy host name"
											onClick={(e) => {
												e.stopPropagation();
												onCopyFQDNClick();
											}}
											className="relative z-10 -m-1.5 p-1.5 rounded-md text-muted-foreground cursor-pointer hover:bg-accent/60 hover:text-foreground"
										>
											<CopyIcon size={16} />
										</button>
										<span className="grow"></span>
									</>
								)
								: <span>{isSelfManaged ? 'Self-hosted endpoint' : 'Hostname not assigned'}</span>}
						</CardDescription>
					</CardHeader>
					<CardContent className="mt-auto flex flex-col gap-3 border-t border-border px-5 py-4">
						<ClusterProgress cluster={cluster} />
						{view && <ClusterRestartStatus cluster={cluster} />}
						<div className="flex flex-wrap items-center justify-between gap-3">
							<div className="min-w-0 flex-1 text-xs">
								{/* Notices only: the header pill already carries the status, so a healthy cluster says nothing here. */}
								{summary.notices.length > 0 && (
									<ul
										className={`space-y-1 ${
											summary.category === 'failed' ? 'text-destructive' : 'text-amber-800 dark:text-yellow'
										}`}
									>
										{summary.notices.map(notice => <li key={notice}>{notice}</li>)}
									</ul>
								)}
								{clusterHasFailed && create && (
									<p className="mt-1 text-muted-foreground">Open cluster options to retry or manage this cluster.</p>
								)}
							</div>
							{expiry && (
								<span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
									<Badge
										variant="outline"
										className={cn(STATUS_PILL, PILL_TONE[expiry.severity])}
										title={expiry.detail ?? expiry.title}
									>
										{expiry.stage === 'AWAITING_PLAN' && (
											<Loader2 className="motion-safe:animate-spin" aria-hidden="true" />
										)}
										{expiry.badgeLabel}
									</Badge>
									{expiry.endsOn && <span className={PILL_DATE}>{expiry.endsOn}</span>}
								</span>
							)}
							{trial && (
								// One flex item, so the row's justify-between keeps the date beside its pill.
								<span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
									<Badge
										variant="outline"
										className={cn(STATUS_PILL, trial.pill === 'Comped' ? COMPED_PILL : PILL_TONE.info)}
										title={trial.detail}
									>
										{trial.pill}
									</Badge>
									{trial.endsOn && <span className={PILL_DATE}>Ends {trial.endsOn}</span>}
								</span>
							)}
							{opensProgress && <CardLinkAffordance>View progress</CardLinkAffordance>}
							{isActive && view && <ClusterCardAction cluster={cluster} hasCardLink={!!cardHref} />}
						</div>
					</CardContent>
				</Card>
			</EntityContextMenu>

			{/* Outside the context menu: React bubbles a right-click in a portaled dialog up to its trigger. */}
			<ConfirmDeletionModal
				typeOfThingBeingDeleted="cluster"
				transitiveVerb={isSelfManaged ? 'Remove' : 'Terminate'}
				presentParticiple={isSelfManaged ? 'Removing' : 'Terminating'}
				nameOfThingBeingDeleted={cluster.name}
				isModalOpen={isTerminateClusterModalOpen}
				hideDataLossWarning={isSelfManaged}
				requireTypedName
				setIsModalOpen={(isOpen: boolean) => setIsTerminateClusterModalOpen(isOpen)}
				deletionConfirmed={handleTerminatedCluster}
				deletionPending={isTerminateClusterPending}
				confirmBlockedBy={terminateRefused}
			/>

			<ClusterContainerOpModals
				cluster={cluster}
				isPending={isClusterOpPending}
				stopOpen={stopConfirmOpen}
				setStopOpen={setStopConfirmOpen}
				onConfirmStop={() => {
					setStopConfirmOpen(false);
					void runClusterOp('stop', { strategy: 'parallel' });
				}}
				restartOpen={restartDialogOpen}
				setRestartOpen={setRestartDialogOpen}
				onConfirmRestart={(choice) => {
					setRestartDialogOpen(false);
					void runClusterOp('restart', { safeMode: false, ...choice });
				}}
			/>

			<SafeModeConfirmDialog
				open={safeModeAction !== null}
				setOpen={(isOpen) => {
					if (!isOpen) { setSafeModeAction(null); }
				}}
				action={safeModeAction ?? 'restart'}
				targetName={cluster.name}
				scope="cluster"
				isPending={isClusterOpPending}
				onConfirm={() => {
					const action = safeModeAction;
					setSafeModeAction(null);
					if (action) {
						void runClusterOp(action, {
							safeMode: true,
							strategy: 'parallel',
							label: action === 'start' ? 'Starting in safe mode' : 'Restarting in safe mode',
						});
					}
				}}
			/>
		</>
	);
}
