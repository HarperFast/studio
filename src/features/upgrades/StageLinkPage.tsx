import { ServerRefusal } from '@/components/ServerRefusal';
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
import { clusterIsSelfManaged } from '@/integrations/api/clusterIsSelfManaged';
import { errorStatus } from '@/lib/errorStatus';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { type ReactNode, useId, useState } from 'react';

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

	let content: ReactNode;
	if (gate.isPending || (available && links.isPending)) {
		content = <Skeleton className="h-40 w-full" />;
	} else if (!available && gate.error) {
		content = <ServerRefusal title="Automatic upgrades couldn't be checked" error={gate.error} />;
	} else if (!available) {
		content = <p className="text-sm text-muted-foreground">Stage links aren't available for this cluster.</p>;
	} else if (links.isError) {
		content = <ServerRefusal title="The stage link couldn't be loaded" error={links.error} />;
	} else {
		content = (
			<>
				<CurrentLinks
					organizationId={gateOrganizationId}
					links={links.data ?? { production: null, stage: null }}
				/>
				{canSet
					? (
						<StageLinkEditor
							// The choice starts again from the link as read back after any change, answered or not.
							key={`${clusterId}:${links.data?.production?.id ?? ''}`}
							clusterId={clusterId}
							organizationId={gateOrganizationId}
							links={links.data ?? { production: null, stage: null }}
						/>
					)
					: (
						<p className="text-sm text-muted-foreground">
							Only organization admins can set or clear the stage link.
						</p>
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

const describeCluster = (cluster: LinkedCluster, organizationId: string) =>
	cluster.organizationId === organizationId
		? cluster.name
		: `${cluster.name} (${cluster.organizationName ?? cluster.organizationId})`;

function CurrentLinks({ organizationId, links }: { organizationId: string; links: ClusterLinks }) {
	return (
		<section aria-label="Current stage link" className="space-y-1 rounded-lg border bg-card p-4 text-sm">
			<p>
				{links.production
					? `This cluster upgrades before ${describeCluster(links.production, organizationId)}.`
					: "This cluster isn't a stage cluster."}
			</p>
			{links.stage && <p>{describeCluster(links.stage, organizationId)} upgrades before this cluster.</p>}
		</section>
	);
}

function StageLinkEditor(
	{ clusterId, organizationId, links }: { clusterId: string; organizationId: string; links: ClusterLinks },
) {
	const selectId = useId();
	const queryClient = useQueryClient();
	const candidates = useQuery(linkableClustersQueryOptions(clusterId, true));
	const [choice, setChoice] = useState(links.production?.id ?? '');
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

	if (candidates.isPending) { return <Skeleton className="h-24 w-full" />; }
	if (candidates.isError) { return <ServerRefusal title="The clusters couldn't be loaded" error={candidates.error} />; }

	const groups = groupByOrganization(candidates.data ?? [], organizationId);
	return (
		<section aria-label="Set the stage link" className="space-y-3 rounded-lg border bg-card p-4 text-sm">
			<Label htmlFor={selectId}>Production cluster this cluster upgrades before</Label>
			<select
				id={selectId}
				className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm shadow-xs dark:bg-input/30"
				value={choice}
				onChange={(event) => setChoice(event.target.value)}
			>
				<option value="">None</option>
				{groups.map(({ label, clusters }) => (
					<optgroup key={label} label={label}>
						{clusters.map((cluster) => (
							<option key={cluster.id} value={cluster.id} disabled={!cluster.available && cluster.id !== choice}>
								{cluster.available ? cluster.name : `${cluster.name} (already linked)`}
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
					disabled={save.isPending || !choice || choice === links.production?.id}
					onClick={() => save.mutate(choice)}
				>
					Save
				</Button>
				{links.production && (
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={save.isPending}
						onClick={() => save.mutate(null)}
					>
						Clear the stage link
					</Button>
				)}
			</div>
			{save.isError && <ServerRefusal title="The stage link wasn't changed" error={save.error} />}
		</section>
	);
}

/** Central manager lists this organization's clusters first, then each linked organization's, by name. */
function groupByOrganization(clusters: LinkableCluster[], organizationId: string) {
	const groups = new Map<string, { label: string; clusters: LinkableCluster[] }>();
	for (const cluster of clusters) {
		const own = cluster.organizationId === organizationId;
		const label = own
			? 'This organization'
			: (cluster.organizationName ?? cluster.organizationId ?? 'Linked organization');
		const group = groups.get(label) ?? { label, clusters: [] };
		group.clusters.push(cluster);
		groups.set(label, group);
	}
	return [...groups.values()];
}
