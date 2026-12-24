import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ServerRefusal } from '@/components/ServerRefusal';
import { isStale, StaleNotice } from '@/components/StaleNotice';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { ClusterContentWithSubNavMenu } from '@/features/cluster/components/ClusterContentWithSubNavMenu';
import { getClusterInfoQueryOptions } from '@/features/cluster/queries/getClusterInfoQuery';
import { canSetStageLinks, useUpgradesAvailable } from '@/features/upgrades/hooks';
import { setStageLink } from '@/features/upgrades/mutations';
import {
	type LinkableCluster,
	linkableClustersQueryOptions,
	linkedClustersQueryOptions,
	upgradeScheduleQueryOptions,
} from '@/features/upgrades/queries';
import type { ClusterLinks, LinkedCluster } from '@/features/upgrades/types';
import { useCloudAuth } from '@/hooks/useAuth';
import type { User } from '@/integrations/api/api.patch';
import { clusterIsSelfManaged } from '@/integrations/api/clusterIsSelfManaged';
import { errorStatus } from '@/lib/errorStatus';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { type ReactNode, useId, useRef, useState } from 'react';

const NO_LINKS: ClusterLinks = { production: null, stage: null };

/**
 * Which production cluster this cluster upgrades before. Members who may update the cluster see it; organization admins
 * (and staff holding cluster:update) set and clear it. A production cluster can be in a linked organization. Shown only
 * while the organization's automatic upgrades are on: the link routes answer either way.
 */
export function StageLinkPage() {
	const { organizationId, clusterId } = useParams({ strict: false }) as { organizationId: string; clusterId: string };
	const { user } = useCloudAuth();
	const { data: cluster } = useQuery(getClusterInfoQueryOptions(clusterId));
	// Central manager upgrades only the clusters it hosts; the rail hides this page from a self-hosted one too.
	// The cluster's own organization, once read, decides; the URL's stands in until then.
	const gateOrganizationId = cluster?.organizationId ?? organizationId;
	const gate = useQuery(upgradeScheduleQueryOptions(gateOrganizationId));
	const available = useUpgradesAvailable(gateOrganizationId) && !clusterIsSelfManaged(cluster);
	const canSet = canSetStageLinks(user, gateOrganizationId);
	const links = useQuery(linkedClustersQueryOptions(clusterId, available));
	const retry = () => void links.refetch();
	const thisCluster = cluster?.name ?? 'This cluster';

	let content: ReactNode;
	if (gate.isPending || (available && links.isPending)) {
		content = <Skeleton role="status" aria-label="Loading the stage link" className="h-40 w-full" />;
	} else if (!available && gate.error) {
		content = (
			<ServerRefusal
				title="Automatic upgrades couldn't be checked"
				error={gate.error}
				onRetry={() => void gate.refetch()}
				retrying={gate.isFetching}
			/>
		);
	} else if (!available) {
		content = <p className="text-sm text-muted-foreground">Stage links aren't available for this cluster.</p>;
	} else if (!links.data) {
		content = (
			<ServerRefusal
				title="The stage link couldn't be loaded"
				error={links.error}
				onRetry={retry}
				retrying={links.isFetching}
			/>
		);
	} else {
		const stale = isStale(links);
		content = (
			<>
				{stale && (
					<StaleNotice
						what="the stage link"
						readAt={links.dataUpdatedAt}
						onRetry={retry}
						retrying={links.isFetching}
					/>
				)}
				<CurrentLinks organizationId={gateOrganizationId} thisCluster={thisCluster} links={links.data} user={user} />
				{!canSet
					? (
						<p className="text-sm text-muted-foreground">
							Setting or clearing the stage link needs permission to update this cluster.
						</p>
					)
					: (
						<StageLinkEditor
							// One editor per cluster: a saved link reads back as a new one, and a remount would drop the result.
							key={clusterId}
							clusterId={clusterId}
							thisCluster={thisCluster}
							organizationId={gateOrganizationId}
							links={links.data ?? NO_LINKS}
							stale={stale}
						/>
					)}
			</>
		);
	}

	return (
		<ClusterContentWithSubNavMenu className="max-w-3xl space-y-6 pb-20 text-foreground">
			<div>
				<h1 className="text-2xl font-light">Stage Link</h1>
				<p className="text-sm text-muted-foreground">
					A stage cluster takes each automatic upgrade first, and its production cluster upgrades after it. Each
					production cluster has one stage cluster.
				</p>
			</div>
			{content}
		</ClusterContentWithSubNavMenu>
	);
}

/** A linked cluster by name, as a link when the reader can open it, with its organization when that is another. */
function ClusterReference(
	{ cluster, organizationId, user }: { cluster: LinkedCluster; organizationId: string; user: User | null },
) {
	const own = cluster.organizationId === organizationId;
	const openable = own || Boolean(user?.roles?.[cluster.organizationId]);
	const name = openable
		? (
			<Link
				to="/$organizationId/$clusterId"
				params={{ organizationId: cluster.organizationId, clusterId: cluster.id }}
				className="font-medium underline decoration-muted-foreground/50 underline-offset-2 hover:decoration-foreground"
			>
				{cluster.name}
			</Link>
		)
		: <span className="font-medium">{cluster.name}</span>;
	if (own) { return name; }
	return (
		<>
			{name} <span className="text-muted-foreground">in {cluster.organizationName ?? 'a linked organization'}</span>
		</>
	);
}

function CurrentLinks(
	{ organizationId, thisCluster, links, user }: {
		organizationId: string;
		thisCluster: string;
		links: ClusterLinks;
		user: User | null;
	},
) {
	return (
		<section aria-label="Current stage link" className="space-y-1 rounded-lg border bg-card p-4 text-sm">
			<p>
				{links.production
					? (
						<>
							{thisCluster} upgrades before{' '}
							<ClusterReference cluster={links.production} organizationId={organizationId} user={user} />.
						</>
					)
					: `${thisCluster} isn't a stage cluster.`}
			</p>
			{links.stage && (
				<p>
					<ClusterReference cluster={links.stage} organizationId={organizationId} user={user} /> upgrades before{' '}
					{thisCluster}.
				</p>
			)}
		</section>
	);
}

type Change = { kind: 'set'; to: LinkableCluster } | { kind: 'clear' };

function StageLinkEditor(
	{ clusterId, thisCluster, organizationId, links, stale }: {
		clusterId: string;
		thisCluster: string;
		organizationId: string;
		links: ClusterLinks;
		/** The link couldn't be read again: no change is offered until it is. */
		stale: boolean;
	},
) {
	const selectId = useId();
	const queryClient = useQueryClient();
	const result = useRef<HTMLDivElement>(null);
	// Not read while the link is stale: nothing shows them, and a failure would be toasted.
	const candidates = useQuery(linkableClustersQueryOptions(clusterId, !stale));
	const linked = links.production?.id ?? '';
	const [choice, setChoice] = useState(linked);
	const [confirming, setConfirming] = useState<Change | null>(null);
	// The choice starts again from the link as read back after any change, answered or not, and a confirmation asked
	// about the link before it (another admin's change, read meanwhile) is withdrawn rather than applied to this one.
	const [readBack, setReadBack] = useState(linked);
	if (readBack !== linked) {
		setReadBack(linked);
		setChoice(linked);
		setConfirming(null);
	}
	if (stale && confirming) { setConfirming(null); }
	const save = useMutation({
		mutationFn: (productionClusterId: string | null) => setStageLink(clusterId, productionClusterId),
		meta: { skipGlobalErrorToast: true },
		onError: (error) => {
			if ((errorStatus(error) ?? 500) >= 500) { console.error(error); }
		},
		// Both ends of an old or new link read it, and central manager answers with only part of the cluster. After any
		// outcome: a change that got no answer may have landed.
		onSettled: (_result, _error, productionClusterId) =>
			Promise.all(
				[clusterId, links.production?.id, productionClusterId].filter((id): id is string => !!id).flatMap((id) => [
					queryClient.invalidateQueries({ queryKey: linkedClustersQueryOptions(id, true).queryKey }),
					queryClient.invalidateQueries({ queryKey: linkableClustersQueryOptions(id, true).queryKey }),
				]),
			),
	});

	// The button that asked can be gone or disabled once the link reads back, so focus goes to what happened.
	const status = (
		<div ref={result} tabIndex={-1} className="focus:outline-none">
			{save.isSuccess && <p role="status" className="text-sm text-muted-foreground">Saved.</p>}
			{save.isError && <ServerRefusal title="The stage link wasn't changed" error={save.error} />}
		</div>
	);
	// No change until the link reads again; the outcome of one just made stays, as the read after it is what failed.
	if (stale) {
		return save.isIdle
			? null
			: <section aria-label="Set the stage link" className="rounded-lg border bg-card p-4 text-sm">{status}</section>;
	}
	if (candidates.isPending) {
		return <Skeleton role="status" aria-label="Loading the clusters this one can link to" className="h-24 w-full" />;
	}
	if (!candidates.data) {
		return (
			<ServerRefusal
				title="The clusters this one can link to couldn't be loaded"
				error={candidates.error}
				onRetry={() => void candidates.refetch()}
				retrying={candidates.isFetching}
			/>
		);
	}

	const clearButton = links.production && (
		<Button
			type="button"
			variant="outline"
			size="sm"
			disabled={save.isPending}
			onClick={() => setConfirming({ kind: 'clear' })}
		>
			Clear the stage link
		</Button>
	);
	const dialog = (
		<ConfirmDialog
			open={confirming !== null}
			onOpenChange={(open) => !open && setConfirming(null)}
			title={confirming?.kind === 'clear'
				? 'Clear the stage link?'
				: links.production
				? 'Replace the stage link?'
				: 'Set the stage link?'}
			confirmLabel={confirming?.kind === 'clear' ? 'Clear the stage link' : 'Save the stage link'}
			destructive={confirming?.kind === 'clear'}
			onConfirm={() => {
				if (confirming) {
					save.mutate(confirming.kind === 'clear' ? null : confirming.to.id, {
						onSettled: () => requestAnimationFrame(() => focusResult(result.current)),
					});
				}
				setConfirming(null);
			}}
		>
			{confirming?.kind === 'clear'
				? (
					<p>
						{thisCluster} stops upgrading before {links.production?.name}. From the next upgrade,{' '}
						{links.production?.name} upgrades without a stage cluster first.
					</p>
				)
				: confirming && (
					<>
						<p>
							{thisCluster} will take each automatic upgrade first, and{' '}
							<strong>{describeCandidate(confirming.to, organizationId)}</strong> will upgrade after it.
						</p>
						{links.production && (
							<p>
								It replaces the link to {links.production.name}, which then upgrades without this stage cluster.
							</p>
						)}
					</>
				)}
		</ConfirmDialog>
	);

	// Central manager accepts no cluster while this one has a stage cluster of its own: a production cluster can't be a
	// stage too.
	if (links.stage) {
		return (
			<section aria-label="Set the stage link" className="space-y-3 rounded-lg border bg-card p-4 text-sm">
				<p>
					{thisCluster} has a stage cluster of its own, {links.stage.name}, so it can't be a stage cluster too. Clear
					{' '}
					{links.stage.name}'s stage link first to make {thisCluster} one.
				</p>
				{clearButton}
				{status}
				{dialog}
			</section>
		);
	}

	const groups = groupByOrganization(candidates.data, organizationId);
	const offered = candidates.data.filter((cluster) => cluster.available).length;
	if (offered === 0 && !links.production) {
		return (
			<section aria-label="Set the stage link" className="space-y-3 rounded-lg border bg-card p-4 text-sm">
				<p>
					{candidates.data.length === 0
						? 'There is no other cluster in this organization or its linked organizations to link to.'
						: 'No cluster can be linked right now: each other cluster is already a stage cluster or has one.'}
				</p>
				{status}
			</section>
		);
	}

	const chosen = candidates.data.find((cluster) => cluster.id === choice);
	return (
		<section aria-label="Set the stage link" className="space-y-3 rounded-lg border bg-card p-4 text-sm">
			<Label htmlFor={selectId}>Production cluster this cluster upgrades before</Label>
			<select
				id={selectId}
				className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm shadow-xs dark:bg-input/30"
				value={choice}
				disabled={save.isPending}
				onChange={(event) => {
					setChoice(event.target.value);
					save.reset();
				}}
			>
				<option value="" disabled>Choose a production cluster</option>
				{groups.map(({ key, label, clusters }) => (
					<optgroup key={key} label={label}>
						{clusters.map((cluster) => (
							<option key={cluster.id} value={cluster.id} disabled={!cluster.available && cluster.id !== choice}>
								{cluster.available || cluster.id === links.production?.id
									? cluster.name
									: `${cluster.name} (already a stage cluster or has one)`}
							</option>
						))}
					</optgroup>
				))}
			</select>
			<p className="text-xs text-muted-foreground">
				Clusters in organizations linked to yours are offered too. A cluster that is a stage cluster, or already has
				one, can't be chosen.
			</p>
			<div className="flex flex-wrap gap-2">
				<Button
					type="button"
					variant="positive"
					size="sm"
					disabled={save.isPending || !chosen || chosen.id === links.production?.id}
					onClick={() => chosen && setConfirming({ kind: 'set', to: chosen })}
				>
					{save.isPending ? 'Saving…' : 'Save'}
				</Button>
				{clearButton}
			</div>
			{status}
			{dialog}
		</section>
	);
}

/**
 * Moves focus to a save's result, unless the reader went on to another control while it ran: the dialog's button leaves
 * focus on the page, or in the editor on a button the save disabled.
 */
function focusResult(result: HTMLElement | null) {
	const active = document.activeElement;
	if (!active || active === document.body || result?.closest('section')?.contains(active)) { result?.focus(); }
}

function describeCandidate(cluster: LinkableCluster, organizationId: string): string {
	return cluster.organizationId === organizationId
		? (cluster.name ?? 'the chosen cluster')
		: `${cluster.name} in ${cluster.organizationName ?? 'a linked organization'}`;
}

/**
 * Central manager lists this organization's clusters first, then each linked organization's, by name. Grouped by
 * organization ID, so two organizations with one name stay apart, and each group's clusters that can be chosen first.
 */
function groupByOrganization(clusters: LinkableCluster[], organizationId: string) {
	const groups = new Map<string, { key: string; name: string; clusters: LinkableCluster[] }>();
	for (const cluster of clusters) {
		const key = cluster.organizationId ?? '';
		const name = key === organizationId ? 'This organization' : (cluster.organizationName ?? 'A linked organization');
		const group = groups.get(key) ?? { key, name, clusters: [] };
		group.clusters.push(cluster);
		groups.set(key, group);
	}
	const named = new Map<string, number>();
	for (const { name } of groups.values()) { named.set(name, (named.get(name) ?? 0) + 1); }
	const seen = new Map<string, number>();
	return [...groups.values()].map(({ key, name, clusters: members }) => {
		const index = (seen.get(name) ?? 0) + 1;
		seen.set(name, index);
		return {
			key,
			// Two organizations with one name get a number each, in central manager's order.
			label: (named.get(name) ?? 0) > 1 ? `${name} (${index})` : name,
			clusters: [...members].sort((a, b) => Number(b.available === true) - Number(a.available === true)),
		};
	});
}
