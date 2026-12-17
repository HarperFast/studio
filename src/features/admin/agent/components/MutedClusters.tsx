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
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BellOffIcon } from 'lucide-react';
import { useId, useMemo, useState } from 'react';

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
			<div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
				<p className="text-sm text-muted-foreground max-w-3xl">
					On these clusters the agent starts no investigation of its own, until someone unmutes it. Investigations staff
					start still run. This is separate from muting a cluster&rsquo;s usage alerts.
				</p>
				{canWrite && (
					<Button variant="outline" onClick={() => setDialogCluster(null)} className="shrink-0 self-start">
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
						<Button
							variant="outline"
							size="sm"
							disabled={unmuting}
							aria-label={`Edit the mute on ${row.original.clusterName ?? row.original.clusterId}`}
							onClick={() => onEdit(row.original.clusterId)}
						>
							Edit
						</Button>
						<Button
							variant="outline"
							size="sm"
							disabled={unmuting}
							aria-label={`Unmute the agent on ${row.original.clusterName ?? row.original.clusterId}`}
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
	const queryClient = useQueryClient();
	const { data: state, isError } = useQuery(clusterAgentMuteQueryOptions(clusterId));
	// null until edited: the field shows the reason on record, so re-muting keeps it by default.
	const [reason, setReason] = useState<string | null>(null);
	const [changed, setChanged] = useState(false);
	const [checking, setChecking] = useState(false);
	const reasonId = useId();
	const shownReason = reason ?? state?.reason ?? '';
	const busy = mutation.isPending || checking;
	const unchanged = state?.muted === true && shownReason.trim() === (state.reason ?? '');

	// The write is unconditional, so re-read first: a save must not undo a mute or unmute made since this opened.
	const write = async (muted: boolean) => {
		if (!state) { return; }
		setChecking(true);
		try {
			const fresh = await queryClient.fetchQuery({ ...clusterAgentMuteQueryOptions(clusterId), staleTime: 0 });
			if (fresh.muted !== state.muted) {
				setChanged(true);
				return;
			}
		} catch {
			// Unread, the write goes ahead as it would have without the check.
		} finally {
			setChecking(false);
		}
		setChanged(false);
		mutation.mutate(
			muted ? { clusterId, muted: true, reason: shownReason.trim() } : { clusterId, muted: false },
			{ onSuccess: onClose },
		);
	};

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
							{changed && (
								<p className="mt-2 text-destructive">
									Someone changed this mute since you opened it. Check it, then save again.
								</p>
							)}
						</div>
						{canWrite && (
							<div className="space-y-2">
								<Label htmlFor={reasonId}>Reason (optional)</Label>
								<Textarea
									id={reasonId}
									maxLength={AGENT_MUTE_REASON_MAX}
									disabled={busy}
									placeholder="e.g. known disk issue, ticket open"
									value={shownReason}
									onChange={(event) => setReason(event.target.value)}
								/>
							</div>
						)}
					</div>
				)}
			<DialogFooter>
				<Button variant="outline" disabled={busy} onClick={onClose}>Close</Button>
				{canWrite && state?.muted && (
					<Button variant="outline" disabled={busy} onClick={() => void write(false)}>Unmute</Button>
				)}
				{canWrite && state && (
					<Button variant="submit" disabled={busy || unchanged} onClick={() => void write(true)}>
						{busy ? 'Saving…' : state.muted ? 'Save reason' : 'Mute the agent'}
					</Button>
				)}
			</DialogFooter>
		</>
	);
}
