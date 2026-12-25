import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { RestartClusterForm } from '@/features/clusters/components/RestartClusterForm';
import type { Cluster } from '@/integrations/api/api.patch';
import type { RestartChoice } from '@/integrations/api/cluster/containerOperation';

/**
 * Dialogs for cluster-wide container ops:
 *  - Stop confirmation (whole cluster goes offline).
 *  - Restart, with a choice of how ({@link RestartClusterForm}).
 * State lives in the parent (ClusterCard), mirroring how the terminate modal is wired.
 */
export function ClusterContainerOpModals({
	cluster,
	isPending,
	stopOpen,
	setStopOpen,
	onConfirmStop,
	restartOpen,
	setRestartOpen,
	onConfirmRestart,
}: {
	cluster: Pick<Cluster, 'id' | 'name'>;
	isPending: boolean;
	stopOpen: boolean;
	setStopOpen: (open: boolean) => void;
	onConfirmStop: () => void;
	restartOpen: boolean;
	setRestartOpen: (open: boolean) => void;
	onConfirmRestart: (choice: RestartChoice) => void;
}) {
	return (
		<>
			<Dialog open={stopOpen} onOpenChange={setStopOpen}>
				<DialogContent className="sm:max-w-[560px]">
					<DialogHeader>
						<DialogTitle>Stop cluster {cluster.name}?</DialogTitle>
						<DialogDescription>
							This stops every instance in the cluster. It will be offline and stop serving traffic until you start it
							again.
						</DialogDescription>
					</DialogHeader>
					<DialogFooter>
						<div className="flex justify-end gap-3">
							<Button type="button" variant="defaultOutline" onClick={() => setStopOpen(false)}>Cancel</Button>
							<Button type="button" variant="destructive" onClick={onConfirmStop} disabled={isPending}>
								Stop cluster
							</Button>
						</div>
					</DialogFooter>
				</DialogContent>
			</Dialog>

			<Dialog open={restartOpen} onOpenChange={setRestartOpen}>
				<DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-[560px]">
					<DialogHeader>
						<DialogTitle>Restart cluster {cluster.name}</DialogTitle>
						<DialogDescription>Choose how to restart the cluster&apos;s instances.</DialogDescription>
					</DialogHeader>
					<RestartClusterForm
						clusterId={cluster.id}
						isPending={isPending}
						onCancel={() => setRestartOpen(false)}
						onConfirm={onConfirmRestart}
					/>
				</DialogContent>
			</Dialog>
		</>
	);
}
