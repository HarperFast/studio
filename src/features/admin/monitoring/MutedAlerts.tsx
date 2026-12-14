import { DataTable } from '@/components/DataTable';
import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { ClusterSearch } from '@/features/admin/components/ClusterSearch';
import {
	ClusterAlertMute,
	clusterAlertMuteQueryOptions,
	mutedClustersQueryOptions,
	useSetAlertMuteMutation,
} from '@/features/admin/monitoring/alertMuteApi';
import { useStaffPermission } from '@/hooks/useAuth';
import { ColumnDef } from '@/lib/table';
import { useQuery } from '@tanstack/react-query';
import { BellOffIcon } from 'lucide-react';
import { useMemo, useState } from 'react';

const formatTime = (value?: string | null) => (value == null ? '—' : new Date(value).toLocaleString());

/**
 * Clusters whose usage alerts are muted in Slack, and the dialog a Slack alert's "Mute alerts for this cluster"
 * button opens (`?muteCluster=`). Payment, invoicing and stop/delete alerts are never muted.
 */
export function MutedAlerts({ muteCluster, onCloseMuteCluster }: {
	muteCluster?: string;
	onCloseMuteCluster: () => void;
}) {
	const { data, isLoading, isError } = useQuery(mutedClustersQueryOptions());
	const canWrite = useStaffPermission('monitoringPolicy:write');
	const unmute = useSetAlertMuteMutation();
	// undefined: closed; null: open on the cluster search; an id: open on that cluster.
	const [picking, setPicking] = useState<string | null | undefined>(undefined);
	const dialogCluster = muteCluster ?? picking;

	const columns = useMemo(() => buildColumns({ canWrite, unmute }), [canWrite, unmute]);
	const close = () => (muteCluster ? onCloseMuteCluster() : setPicking(undefined));

	return (
		<section className="mt-10" aria-label="Muted usage alerts">
			<div className="flex items-start justify-between gap-4">
				<div>
					<h2 className="text-lg font-light">Muted usage alerts</h2>
					<p className="mt-1 text-sm text-muted-foreground">
						These clusters&rsquo; usage alerts are logged but not posted to Slack, until someone unmutes them. Payment,
						invoicing and stop or delete alerts always post.
					</p>
				</div>
				{canWrite && (
					<Button variant="outline" onClick={() => setPicking(null)} className="shrink-0">
						<BellOffIcon />
						Mute a cluster
					</Button>
				)}
			</div>
			<div className="mt-4">
				{isLoading
					? <Skeleton className="h-24 w-full" />
					: isError
					? <p className="text-sm text-destructive">Could not load the muted clusters.</p>
					: data?.length
					? <DataTable columns={columns} data={data} />
					: <p className="text-sm text-muted-foreground">No cluster&rsquo;s usage alerts are muted.</p>}
			</div>
			{dialogCluster !== undefined && (
				<MuteDialog
					key={dialogCluster ?? 'search'}
					clusterId={dialogCluster}
					canWrite={canWrite}
					onPick={setPicking}
					onClose={close}
				/>
			)}
		</section>
	);
}

function buildColumns({ canWrite, unmute }: {
	canWrite: boolean;
	unmute: ReturnType<typeof useSetAlertMuteMutation>;
}): ColumnDef<ClusterAlertMute>[] {
	return [
		{
			header: 'Cluster',
			size: 30,
			cell: ({ row }) => (
				<div className="min-w-0">
					<span className="block truncate">{row.original.clusterName ?? row.original.clusterId}</span>
					<span className="block truncate font-mono text-xs text-muted-foreground">{row.original.clusterId}</span>
				</div>
			),
		},
		{
			header: 'Organization',
			size: 24,
			cell: ({ row }) => (
				<span className="block truncate">{row.original.organizationName || row.original.organizationId || '—'}</span>
			),
		},
		{
			header: 'Muted',
			size: 30,
			cell: ({ row }) => (
				<span className="text-sm">
					<span className="block">{row.original.mutedBy ?? '—'}</span>
					<span className="block text-muted-foreground">{formatTime(row.original.mutedAt)}</span>
				</span>
			),
		},
		{
			header: '',
			id: 'actions',
			size: 16,
			cell: ({ row }) =>
				canWrite && (
					<div className="flex justify-end">
						<Button
							variant="outline"
							size="sm"
							disabled={unmute.isPending}
							onClick={() => unmute.mutate({ clusterId: row.original.clusterId, muted: false })}
						>
							Unmute
						</Button>
					</div>
				),
		},
	];
}

function MuteDialog({ clusterId, canWrite, onPick, onClose }: {
	clusterId: string | null;
	canWrite: boolean;
	onPick: (clusterId: string) => void;
	onClose: () => void;
}) {
	const mutation = useSetAlertMuteMutation();
	return (
		<Dialog open onOpenChange={(open) => !open && !mutation.isPending && onClose()}>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>Mute usage alerts</DialogTitle>
					<DialogDescription>
						Its usage alerts stop posting to Slack until someone unmutes them here. Payment, invoicing and stop or
						delete alerts still post.
					</DialogDescription>
				</DialogHeader>
				{clusterId
					? <MuteForm clusterId={clusterId} canWrite={canWrite} mutation={mutation} onClose={onClose} />
					: <ClusterSearch onPick={(match) => onPick(match.clusterId)} />}
			</DialogContent>
		</Dialog>
	);
}

function MuteForm({ clusterId, canWrite, mutation, onClose }: {
	clusterId: string;
	canWrite: boolean;
	mutation: ReturnType<typeof useSetAlertMuteMutation>;
	onClose: () => void;
}) {
	const { data, isLoading, isError } = useQuery(clusterAlertMuteQueryOptions(clusterId));
	const state = mutation.data ?? data;
	const set = (muted: boolean) => mutation.mutate({ clusterId, muted });

	return (
		<>
			{isLoading
				? <Skeleton className="h-12 w-full" />
				: isError || !state
				? <p className="text-sm text-destructive">Could not load cluster {clusterId}.</p>
				: (
					<div className="rounded-md border p-3 text-sm">
						<p className="font-medium">{state.clusterName ?? state.clusterId}</p>
						<p className="text-muted-foreground">
							{state.organizationName ?? state.organizationId ?? '—'} ·{' '}
							<span className="font-mono">{state.clusterId}</span>
						</p>
						<p className="mt-2">
							{state.muted
								? `Muted by ${state.mutedBy ?? 'unknown'} on ${formatTime(state.mutedAt)}.`
								: 'Its usage alerts post to Slack.'}
						</p>
					</div>
				)}
			<DialogFooter>
				<Button variant="outline" disabled={mutation.isPending} onClick={onClose}>Close</Button>
				{canWrite && state && (
					<Button variant="submit" disabled={mutation.isPending} onClick={() => set(!state.muted)}>
						{mutation.isPending ? 'Saving…' : state.muted ? 'Unmute' : 'Mute usage alerts'}
					</Button>
				)}
			</DialogFooter>
		</>
	);
}
