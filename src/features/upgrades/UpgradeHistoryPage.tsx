import { ServerRefusal } from '@/components/ServerRefusal';
import { ShowMore, useShownCount } from '@/components/ShowMore';
import { isStale, StaleNotice } from '@/components/StaleNotice';
import { ReadableTable } from '@/components/ui/readableTable';
import { Skeleton } from '@/components/ui/skeleton';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ClusterContentWithSubNavMenu } from '@/features/cluster/components/ClusterContentWithSubNavMenu';
import { getClusterInfoQueryOptions } from '@/features/cluster/queries/getClusterInfoQuery';
import { StatusCell, VersionCell, WhenCell } from '@/features/upgrades/components/UpgradeCells';
import { describeRole, describeSource } from '@/features/upgrades/format';
import { useUpgradesAvailable } from '@/features/upgrades/hooks';
import { clusterUpgradesQueryOptions, upgradeScheduleQueryOptions } from '@/features/upgrades/queries';
import type { ClusterUpgrade } from '@/features/upgrades/types';
import { clusterIsSelfManaged } from '@/integrations/api/clusterIsSelfManaged';
import { useQuery } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import type { ReactNode } from 'react';

const HISTORY_ROWS_STEP = 25;

/**
 * Every Harper version change central manager recorded for the cluster, newest first: monthly upgrades, urgent fixes,
 * rollbacks and upgrades the organization started. Shown only while the organization's automatic upgrades are on.
 */
export function UpgradeHistoryPage() {
	const { organizationId, clusterId } = useParams({ strict: false }) as { organizationId: string; clusterId: string };
	const { data: cluster } = useQuery(getClusterInfoQueryOptions(clusterId));
	// Central manager upgrades only the clusters it hosts; the rail hides this page from a self-hosted one too.
	// The cluster's own organization, once read, decides; the URL's stands in until then.
	const gateOrganizationId = cluster?.organizationId ?? organizationId;
	const gate = useQuery(upgradeScheduleQueryOptions(gateOrganizationId));
	const available = useUpgradesAvailable(gateOrganizationId) && !clusterIsSelfManaged(cluster);
	const history = useQuery(clusterUpgradesQueryOptions(clusterId, available));
	const retry = () => void history.refetch();

	let content: ReactNode;
	if (gate.isPending || (available && history.isPending)) {
		content = <Skeleton role="status" aria-label="Loading the upgrade history" className="h-48 w-full" />;
	} else if (!available && gate.error) {
		content = (
			<ServerRefusal
				title="Automatic upgrades couldn't be checked"
				error={gate.error}
				onRetry={() => void gate.refetch()}
				retrying={gate.isFetching}
			/>
		);
	} else if (!available || history.data === null) {
		content = <p className="text-sm text-muted-foreground">Upgrade history isn't available for this cluster.</p>;
	} else if (history.data === undefined) {
		content = (
			<ServerRefusal
				title="The upgrade history couldn't be loaded"
				error={history.error}
				onRetry={retry}
				retrying={history.isFetching}
			/>
		);
	} else {
		content = (
			<div className="space-y-3">
				{isStale(history) && (
					<StaleNotice
						what="the upgrade history"
						readAt={history.dataUpdatedAt}
						onRetry={retry}
						retrying={history.isFetching}
					/>
				)}
				{history.data.length === 0
					? <p className="text-sm text-muted-foreground">No upgrades are recorded for this cluster yet.</p>
					: <HistoryTable upgrades={history.data} />}
			</div>
		);
	}

	return (
		<ClusterContentWithSubNavMenu className="max-w-5xl pb-20 text-foreground">
			<div className="mb-6">
				<h1 className="text-2xl font-light">Upgrade History</h1>
				<p className="text-sm text-muted-foreground">
					Each Harper version change of this cluster, newest first: the versions, when, why it ran and how it ended.
				</p>
			</div>
			{content}
		</ClusterContentWithSubNavMenu>
	);
}

function HistoryTable({ upgrades }: { upgrades: ClusterUpgrade[] }) {
	const [shown, showMore] = useShownCount(HISTORY_ROWS_STEP);
	return (
		<>
			<ReadableTable label="Upgrade history">
				<TableHeader>
					<TableRow>
						<TableHead>Time (UTC)</TableHead>
						<TableHead>Harper version</TableHead>
						<TableHead>Why</TableHead>
						<TableHead>Outcome</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{upgrades.slice(0, shown).map((upgrade) => (
						<TableRow key={upgrade.id}>
							<TableCell>
								<WhenCell upgrade={upgrade} />
							</TableCell>
							<TableCell>
								<VersionCell upgrade={upgrade} />
							</TableCell>
							<TableCell className="min-w-40 whitespace-normal">
								{describeSource(upgrade.source)}
								{upgrade.role && (
									<span className="block text-xs text-muted-foreground">{describeRole(upgrade.role)}</span>
								)}
							</TableCell>
							<TableCell className="min-w-56 whitespace-normal">
								<StatusCell upgrade={upgrade} />
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</ReadableTable>
			<ShowMore shown={shown} total={upgrades.length} step={HISTORY_ROWS_STEP} noun="upgrades" onMore={showMore} />
		</>
	);
}
