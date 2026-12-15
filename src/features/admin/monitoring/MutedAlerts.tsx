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
import { formatTime } from '@/features/admin/monitoring/formatTime';
import { useStaffPermission } from '@/hooks/useAuth';
import { ColumnDef } from '@/lib/table';
import { useQuery } from '@tanstack/react-query';
import { BellOffIcon } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

export function MutedAlerts({ muteCluster, onCloseMuteCluster }: {
	muteCluster?: string;
	onCloseMuteCluster: () => void;
}) {
	const { data, isError } = useQuery(mutedClustersQueryOptions());
	const canWrite = useStaffPermission('monitoringPolicy:write');
	const unmute = useSetAlertMuteMutation();
	const [picking, setPicking] = useState<string | null | undefined>(undefined);
	const dialogCluster = muteCluster ?? picking;
	// A link opening the dialog supersedes one opened by hand, however the link is later left (Close or Back).
	useEffect(() => {
		if (muteCluster) { setPicking(undefined); }
	}, [muteCluster]);

	const { isPending: unmuting, mutate: setMute } = unmute;
	const columns = useMemo(
		() =>
			buildColumns({
				canWrite,
				unmuting,
				onUnmute: (clusterId: string) => setMute({ clusterId, muted: false }),
			}),
		[canWrite, unmuting, setMute],
	);
	const close = () => {
		setPicking(undefined);
		if (muteCluster) { onCloseMuteCluster(); }
	};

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
				{data
					? (
						<>
							{isError && (
								<p className="mb-2 text-sm text-destructive">Could not refresh; this is the last list loaded.</p>
							)}
							{data.length
								? <DataTable columns={columns} data={data} />
								: <p className="text-sm text-muted-foreground">No cluster&rsquo;s usage alerts are muted.</p>}
						</>
					)
					: isError
					? <p className="text-sm text-destructive">Could not load the muted clusters.</p>
					: <Skeleton className="h-24 w-full" />}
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

function buildColumns({ canWrite, unmuting, onUnmute }: {
	canWrite: boolean;
	unmuting: boolean;
	onUnmute: (clusterId: string) => void;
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
							disabled={unmuting}
							onClick={() => onUnmute(row.original.clusterId)}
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
	const { data: state, isError } = useQuery(clusterAlertMuteQueryOptions(clusterId));
	const set = (muted: boolean) => mutation.mutate({ clusterId, muted });

	return (
		<>
			{!state
				? isError
					? <p className="text-sm text-destructive">Could not load cluster {clusterId}.</p>
					: <Skeleton className="h-12 w-full" />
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
						{isError && <p className="mt-2 text-destructive">Could not refresh it; this is the last state loaded.</p>}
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
