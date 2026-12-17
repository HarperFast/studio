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
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import {
	AGENT_MUTE_REASON_MAX,
	agentMutedClustersQueryOptions,
	ClusterAgentMute,
	clusterAgentMuteQueryOptions,
	useSetAgentMuteMutation,
} from '@/features/admin/agent/agentMuteApi';
import { ClusterSearch } from '@/features/admin/components/ClusterSearch';
import { formatTime } from '@/features/admin/monitoring/formatTime';
import { ColumnDef } from '@/lib/table';
import { useQuery } from '@tanstack/react-query';
import { BellOffIcon } from 'lucide-react';
import { useId, useMemo, useState } from 'react';

/** The clusters the agent is muted on. Listing and the cluster search need cluster:read; muting needs agent:run. */
export function MutedClusters({ canWrite }: { canWrite: boolean }) {
	const { data, isError } = useQuery(agentMutedClustersQueryOptions());
	const unmute = useSetAgentMuteMutation();
	// undefined: no dialog; null: searching for a cluster; a string: that cluster's form.
	const [dialogCluster, setDialogCluster] = useState<string | null | undefined>(undefined);

	const { isPending: unmuting, mutate: setMute } = unmute;
	const columns = useMemo(
		() =>
			buildColumns({
				canWrite,
				unmuting,
				onUnmute: (clusterId: string) => setMute({ clusterId, muted: false }),
				onEdit: setDialogCluster,
			}),
		[canWrite, unmuting, setMute],
	);

	return (
		<section aria-label="Muted clusters">
			<div className="flex items-start justify-between gap-4">
				<p className="text-sm text-muted-foreground max-w-3xl">
					On these clusters the agent starts no investigation of its own, until someone unmutes it. Investigations staff
					start still run. This is separate from muting a cluster&rsquo;s usage alerts.
				</p>
				{canWrite && (
					<Button variant="outline" onClick={() => setDialogCluster(null)} className="shrink-0">
						<BellOffIcon />
						Mute the agent on a cluster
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
								: <p className="text-sm text-muted-foreground">The agent is not muted on any cluster.</p>}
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
					onPick={setDialogCluster}
					onClose={() => setDialogCluster(undefined)}
				/>
			)}
		</section>
	);
}

function buildColumns({ canWrite, unmuting, onUnmute, onEdit }: {
	canWrite: boolean;
	unmuting: boolean;
	onUnmute: (clusterId: string) => void;
	onEdit: (clusterId: string) => void;
}): ColumnDef<ClusterAgentMute>[] {
	return [
		{
			header: 'Cluster',
			size: 24,
			cell: ({ row }) => (
				<div className="min-w-0">
					<span className="block truncate">{row.original.clusterName ?? row.original.clusterId}</span>
					<span className="block truncate font-mono text-xs text-muted-foreground">{row.original.clusterId}</span>
				</div>
			),
		},
		{
			header: 'Organization',
			size: 18,
			cell: ({ row }) => (
				<span className="block truncate">{row.original.organizationName || row.original.organizationId || '—'}</span>
			),
		},
		{
			header: 'Muted',
			size: 20,
			cell: ({ row }) => (
				<span className="text-sm">
					<span className="block">{row.original.mutedBy ?? '—'}</span>
					<span className="block text-muted-foreground">{formatTime(row.original.mutedAt)}</span>
				</span>
			),
		},
		{
			header: 'Reason',
			size: 24,
			cell: ({ row }) => <span className="block text-sm whitespace-pre-wrap">{row.original.reason || '—'}</span>,
		},
		{
			header: '',
			id: 'actions',
			size: 14,
			cell: ({ row }) =>
				canWrite && (
					<div className="flex justify-end gap-2">
						<Button variant="outline" size="sm" onClick={() => onEdit(row.original.clusterId)}>
							Edit
						</Button>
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
	const mutation = useSetAgentMuteMutation();
	return (
		<Dialog open onOpenChange={(open) => !open && !mutation.isPending && onClose()}>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>Mute the agent</DialogTitle>
					<DialogDescription>
						The agent starts no investigation of this cluster on its own until someone unmutes it here. An event it
						skips while muted is not investigated later.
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
	mutation: ReturnType<typeof useSetAgentMuteMutation>;
	onClose: () => void;
}) {
	const { data: state, isError } = useQuery(clusterAgentMuteQueryOptions(clusterId));
	// null until edited: the field shows the reason on record, so re-muting keeps it by default.
	const [reason, setReason] = useState<string | null>(null);
	const reasonId = useId();
	const shownReason = reason ?? state?.reason ?? '';
	const mute = () => mutation.mutate({ clusterId, muted: true, reason: shownReason.trim() }, { onSuccess: onClose });
	const unmute = () => mutation.mutate({ clusterId, muted: false }, { onSuccess: onClose });

	return (
		<>
			{!state
				? isError
					? <p className="text-sm text-destructive">Could not load cluster {clusterId}.</p>
					: <Skeleton className="h-12 w-full" />
				: (
					<div className="space-y-4">
						<div className="rounded-md border p-3 text-sm">
							<p className="font-medium">{state.clusterName ?? state.clusterId}</p>
							<p className="text-muted-foreground">
								{state.organizationName || state.organizationId || '—'} ·{' '}
								<span className="font-mono">{state.clusterId}</span>
							</p>
							<p className="mt-2">
								{state.muted
									? `Muted by ${state.mutedBy ?? 'unknown'} on ${formatTime(state.mutedAt)}.`
									: 'The agent investigates it on its own.'}
							</p>
							{isError && <p className="mt-2 text-destructive">Could not refresh it; this is the last state loaded.</p>}
						</div>
						{canWrite && (
							<div className="space-y-2">
								<Label htmlFor={reasonId}>Reason (optional)</Label>
								<Textarea
									id={reasonId}
									maxLength={AGENT_MUTE_REASON_MAX}
									placeholder="e.g. known disk issue, ticket open"
									value={shownReason}
									onChange={(event) => setReason(event.target.value)}
								/>
							</div>
						)}
					</div>
				)}
			<DialogFooter>
				<Button variant="outline" disabled={mutation.isPending} onClick={onClose}>Close</Button>
				{canWrite && state?.muted && (
					<Button variant="outline" disabled={mutation.isPending} onClick={unmute}>Unmute</Button>
				)}
				{canWrite && state && (
					<Button variant="submit" disabled={mutation.isPending} onClick={mute}>
						{mutation.isPending ? 'Saving…' : state.muted ? 'Save reason' : 'Mute the agent'}
					</Button>
				)}
			</DialogFooter>
		</>
	);
}
