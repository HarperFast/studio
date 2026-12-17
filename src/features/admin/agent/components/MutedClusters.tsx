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
	setAgentMuteMutationKey,
	useSetAgentMuteMutation,
} from '@/features/admin/agent/agentMuteApi';
import { ClusterSearch } from '@/features/admin/components/ClusterSearch';
import { formatTime } from '@/features/admin/monitoring/formatTime';
import { ColumnDef } from '@/lib/table';
import { useIsMutating, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellOffIcon } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';

export function MutedClusters({ canWrite }: { canWrite: boolean }) {
	const { data, isError } = useQuery(agentMutedClustersQueryOptions());
	const unmute = useSetAgentMuteMutation();
	// undefined: no dialog; null: searching for a cluster; a string: that cluster's form.
	const [dialogCluster, setDialogCluster] = useState<string | null | undefined>(undefined);

	const queryClient = useQueryClient();
	const { mutate: setMute } = unmute;
	// Includes a write this tab started before it was last unmounted.
	const writing = useIsMutating({ mutationKey: setAgentMuteMutationKey }) > 0;
	const columns = useMemo(
		() =>
			buildColumns({
				canWrite,
				writing,
				onUnmute: (clusterId: string) => {
					if (queryClient.isMutating({ mutationKey: setAgentMuteMutationKey }) === 0) {
						setMute({ clusterId, muted: false });
					}
				},
				onEdit: setDialogCluster,
			}),
		[canWrite, writing, setMute, queryClient],
	);

	return (
		<section aria-label="Muted clusters">
			<div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
				<p className="text-sm text-muted-foreground max-w-3xl">
					On these clusters the agent starts no investigation of its own, until someone unmutes it. Investigations staff
					start still run. This is separate from muting a cluster&rsquo;s usage alerts.
				</p>
				{canWrite && (
					<Button
						variant="outline"
						disabled={writing}
						onClick={() => setDialogCluster(null)}
						className="shrink-0 self-start"
					>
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

function buildColumns({ canWrite, writing, onUnmute, onEdit }: {
	canWrite: boolean;
	writing: boolean;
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
							disabled={writing}
							aria-label={`Edit the mute on ${row.original.clusterName ?? row.original.clusterId}`}
							onClick={() => onEdit(row.original.clusterId)}
						>
							Edit
						</Button>
						<Button
							variant="outline"
							size="sm"
							disabled={writing}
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
	const [reason, setReason] = useState<string | null>(null);
	// The mute the operator is editing from: it follows the server until they edit or save, then holds, so a
	// refetch on focus cannot make the check below compare a newer write with itself.
	const [pinned, setPinned] = useState<ClusterAgentMute | null>(null);
	const baseline = pinned ?? state ?? null;
	const [refusal, setRefusal] = useState<string | null>(null);
	const [checking, setChecking] = useState(false);
	const checkingNow = useRef(false);
	const writing = useIsMutating({ mutationKey: setAgentMuteMutationKey }) > 0;
	const mounted = useRef(false);
	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);
	const reasonId = useId();
	const shownReason = reason ?? baseline?.reason ?? '';
	const busy = writing || checking;
	const unchanged = baseline?.muted === true && shownReason.trim() === (baseline.reason ?? '');

	// The write is unconditional, so re-read first and refuse a save over a change made since the baseline.
	const write = async (muted: boolean) => {
		if (!baseline || checkingNow.current || queryClient.isMutating({ mutationKey: setAgentMuteMutationKey }) > 0) {
			return;
		}
		checkingNow.current = true;
		setPinned(baseline);
		const unpinUnedited = () => {
			if (mounted.current && reason === null) { setPinned(null); }
		};
		setChecking(true);
		let fresh: ClusterAgentMute;
		try {
			await queryClient.cancelQueries({ queryKey: clusterAgentMuteQueryOptions(clusterId).queryKey });
			if (!mounted.current) { return; }
			fresh = await queryClient.fetchQuery({
				...clusterAgentMuteQueryOptions(clusterId),
				staleTime: 0,
				networkMode: 'always',
			});
		} catch {
			unpinUnedited();
			if (mounted.current) {
				setRefusal('Could not check the mute before saving. Try again.');
			}
			return;
		} finally {
			checkingNow.current = false;
			if (mounted.current) { setChecking(false); }
		}
		if (!mounted.current) { return; }
		if (fresh.muted !== baseline.muted || fresh.mutedAt !== baseline.mutedAt || fresh.reason !== baseline.reason) {
			setPinned(null);
			setReason(null);
			setRefusal('Someone changed this mute since you opened it. This is the mute on record now.');
			return;
		}
		setRefusal(null);
		if (queryClient.isMutating({ mutationKey: setAgentMuteMutationKey }) > 0) {
			unpinUnedited();
			return;
		}
		mutation.mutate(
			muted ? { clusterId, muted: true, reason: shownReason.trim() } : { clusterId, muted: false },
			{ onSuccess: onClose, onError: unpinUnedited },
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
							{state.muted && state.reason && <p className="mt-1 whitespace-pre-wrap">{`Reason: ${state.reason}`}</p>}
							{isError && <p className="mt-2 text-destructive">Could not refresh it; this is the last state loaded.</p>}
							{refusal && <p className="mt-2 text-destructive">{refusal}</p>}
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
									onChange={(event) => {
										if (!pinned && state) { setPinned(state); }
										setReason(event.target.value);
									}}
								/>
							</div>
						)}
					</div>
				)}
			<DialogFooter>
				<Button variant="outline" disabled={mutation.isPending} onClick={onClose}>Close</Button>
				{canWrite && baseline?.muted && (
					<Button variant="outline" disabled={busy} onClick={() => void write(false)}>Unmute</Button>
				)}
				{canWrite && baseline && (
					<Button variant="submit" disabled={busy || unchanged} onClick={() => void write(true)}>
						{busy ? 'Saving…' : baseline.muted ? 'Save reason' : 'Mute the agent'}
					</Button>
				)}
			</DialogFooter>
		</>
	);
}
