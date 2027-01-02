import { ConfirmDeletionModal } from '@/components/ConfirmDeletionModal';
import { Button } from '@/components/ui/button';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '@/components/ui/dropdownMenu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ClusterContainerOpModals } from '@/features/clusters/components/ClusterContainerOpModals';
import { SafeModeConfirmDialog } from '@/features/clusters/components/SafeModeConfirmDialog';
import { isStartBlocked } from '@/features/clusters/lib/grantExpiry';
import { terminateRefusal } from '@/features/clusters/lib/terminateRefusal';
import { describeTermination, useTerminateClusterMutation } from '@/features/clusters/mutations/terminateCluster';
import { useClusterContainerOps } from '@/hooks/useClusterContainerOps';
import { useContainerOpsPermission, useOrganizationClusterPermissions } from '@/hooks/usePermissions';
import { Cluster } from '@/integrations/api/api.patch';
import { ContainerStrategy } from '@/integrations/api/cluster/containerOperation';
import { clusterIsSelfManaged } from '@/integrations/api/clusterIsSelfManaged';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { ChevronDown, LifeBuoyIcon, PlayIcon, RotateCwIcon, SquareIcon, TrashIcon } from 'lucide-react';
import { type ReactNode, useCallback, useState } from 'react';
import { toast } from 'sonner';

/**
 * "Cluster actions" dropdown (AWS EC2 "Instance state" style) for the cluster overview: every
 * container lifecycle op plus Terminate in one discoverable, labeled place. Ops that don't apply to
 * the current status are shown but disabled, so users can see the feature set exists — as are ops
 * the user isn't allowed to run, with a tooltip saying why. Self-hosted clusters have no container
 * ops, so the control is hidden for them.
 */
export function ClusterStateMenu({ cluster }: { cluster: Cluster }) {
	const router = useRouter();
	const queryClient = useQueryClient();
	const { update, remove } = useOrganizationClusterPermissions(cluster.organizationId, cluster.id);
	const canRunContainerOps = useContainerOpsPermission(cluster.organizationId);
	const { run: runClusterOp, isPending } = useClusterContainerOps(cluster);
	const { mutate: terminateCluster, isPending: isTerminatePending } = useTerminateClusterMutation();

	const [stopOpen, setStopOpen] = useState(false);
	const [restartOpen, setRestartOpen] = useState(false);
	const [terminateOpen, setTerminateOpen] = useState(false);
	// Both safe-mode ops route through one explain-and-confirm dialog; this tracks which.
	const [safeModeAction, setSafeModeAction] = useState<'start' | 'restart' | null>(null);

	const isRunning = cluster.status === 'RUNNING';
	const isStopped = cluster.status === 'STOPPED';
	const isPartial = cluster.status === 'PARTIAL';
	const opsDisabled = !canRunContainerOps || isPending;
	// Only STARTING is blocked — the server admits `stop` unconditionally, and a suspended cluster
	// can still be RUNNING or PARTIAL. Hiding the whole group on this alone left an up-and-billing
	// cluster with Terminate as its only control.
	const startBlocked = isStartBlocked(cluster);
	// Hidden only when the group would be a heading over nothing.
	const blockedAndDown = startBlocked && !isRunning && !isPartial;
	const terminateRefused = terminateRefusal(cluster.status);

	const onTerminate = useCallback(() => {
		terminateCluster(cluster.id, {
			onSuccess: async (result) => {
				await queryClient.invalidateQueries({ queryKey: [cluster.organizationId], refetchType: 'active' });
				setTerminateOpen(false);
				toast.success('Success', {
					description: describeTermination(result, clusterIsSelfManaged(cluster)),
					action: { label: 'Dismiss', onClick: () => toast.dismiss() },
				});
				// The overview for a terminated cluster is a dead end — return to the clusters list.
				void router.navigate({ to: `/${cluster.organizationId}` });
			},
			onError: () => {
				// The global MutationCache.onError already toasts the failure (with the server's
				// message); just close the modal here to avoid double-toasting.
				setTerminateOpen(false);
			},
		});
	}, [cluster, terminateCluster, queryClient, router]);

	const onConfirmSafeMode = useCallback(() => {
		const action = safeModeAction;
		setSafeModeAction(null);
		if (action) {
			void runClusterOp(action, {
				safeMode: true,
				strategy: 'parallel',
				label: action === 'start' ? 'Starting in safe mode' : 'Restarting in safe mode',
			});
		}
	}, [safeModeAction, runClusterOp]);

	// `update` alone still gets the menu, so someone managing the cluster can see why its ops are disabled.
	if (clusterIsSelfManaged(cluster) || (!update && !remove && !canRunContainerOps)) { return null; }
	// Down with its start refused, Terminate is all that is left; without delete that is one disabled item.
	if (blockedAndDown && !remove) { return null; }

	return (
		<>
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<Button
						variant="outline"
						size="sm"
						disabled={isPending}
						className="gap-1.5 hover:translate-y-0 data-[state=open]:[&>svg]:rotate-180"
					>
						Cluster actions
						<ChevronDown className="size-4 transition-transform" />
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="w-56">
					{!blockedAndDown && (
						<>
							<DropdownMenuLabel className="text-gray-600 text-xs">
								Container
								{!canRunContainerOps && <span className="block font-normal">Requires an organization admin</span>}
							</DropdownMenuLabel>
							<DisabledReasonTooltip
								reason={canRunContainerOps
									? undefined
									: 'Only an organization administrator can start, stop, or restart this cluster.'}
							>
								<DropdownMenuItem
									disabled={opsDisabled || startBlocked || !(isStopped || isPartial)}
									onSelect={() => void runClusterOp('start', { safeMode: false, strategy: 'parallel' })}
								>
									<PlayIcon /> Start
								</DropdownMenuItem>
								<DropdownMenuItem
									disabled={opsDisabled || startBlocked || !isStopped}
									onSelect={() => setSafeModeAction('start')}
								>
									<LifeBuoyIcon /> Start in safe mode
								</DropdownMenuItem>
								<DropdownMenuItem
									disabled={opsDisabled || !(isRunning || isPartial)}
									onSelect={() => setRestartOpen(true)}
								>
									<RotateCwIcon /> Restart
								</DropdownMenuItem>
								<DropdownMenuItem disabled={opsDisabled || !isRunning} onSelect={() => setSafeModeAction('restart')}>
									<LifeBuoyIcon /> Restart in safe mode
								</DropdownMenuItem>
								<DropdownMenuItem
									variant="destructive"
									disabled={opsDisabled || !(isRunning || isPartial)}
									onSelect={() => setStopOpen(true)}
								>
									<SquareIcon /> Stop
								</DropdownMenuItem>
							</DisabledReasonTooltip>
							<DropdownMenuSeparator />
						</>
					)}
					<DropdownMenuItem
						variant="destructive"
						disabled={!remove || !!terminateRefused}
						onSelect={() => setTerminateOpen(true)}
					>
						<TrashIcon /> Terminate
					</DropdownMenuItem>
					{remove && terminateRefused && (
						<DropdownMenuLabel className="pt-0 text-xs font-normal text-muted-foreground">
							{terminateRefused}
						</DropdownMenuLabel>
					)}
				</DropdownMenuContent>
			</DropdownMenu>

			<ClusterContainerOpModals
				clusterName={cluster.name}
				isPending={isPending}
				stopOpen={stopOpen}
				setStopOpen={setStopOpen}
				onConfirmStop={() => {
					setStopOpen(false);
					void runClusterOp('stop', { strategy: 'parallel' });
				}}
				restartOpen={restartOpen}
				setRestartOpen={setRestartOpen}
				onConfirmRestart={(strategy: ContainerStrategy) => {
					setRestartOpen(false);
					void runClusterOp('restart', { safeMode: false, strategy });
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
				isPending={isPending}
				onConfirm={onConfirmSafeMode}
			/>

			<ConfirmDeletionModal
				typeOfThingBeingDeleted="cluster"
				transitiveVerb="Terminate"
				presentParticiple="Terminating"
				nameOfThingBeingDeleted={cluster.name}
				requireTypedName
				isModalOpen={terminateOpen}
				setIsModalOpen={setTerminateOpen}
				deletionConfirmed={onTerminate}
				deletionPending={isTerminatePending}
				confirmBlockedBy={terminateRefused}
			/>
		</>
	);
}

// Disabled menu items take no pointer events, so the hover has to land on a wrapper around them. A
// tooltip never reaches keyboard or touch users either, which is why the menu label states the reason.
function DisabledReasonTooltip({ reason, children }: { reason?: string; children: ReactNode }) {
	if (!reason) { return <>{children}</>; }
	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<div role="none">{children}</div>
			</TooltipTrigger>
			<TooltipContent side="left" className="max-w-60">{reason}</TooltipContent>
		</Tooltip>
	);
}
