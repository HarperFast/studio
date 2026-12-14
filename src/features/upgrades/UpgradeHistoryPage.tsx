import { ServerRefusal } from '@/components/ServerRefusal';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ClusterContentWithSubNavMenu } from '@/features/cluster/components/ClusterContentWithSubNavMenu';
import { getClusterInfoQueryOptions } from '@/features/cluster/queries/getClusterInfoQuery';
import {
	describeRole,
	describeSource,
	describeVersions,
	formatUtc,
	UPGRADE_STATUS_LABELS,
} from '@/features/upgrades/format';
import { useUpgradesAvailable } from '@/features/upgrades/hooks';
import { clusterUpgradesQueryOptions, upgradeScheduleQueryOptions } from '@/features/upgrades/queries';
import type { ClusterUpgrade } from '@/features/upgrades/types';
import { clusterIsSelfManaged } from '@/integrations/api/clusterIsSelfManaged';
import { useQuery } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import type { ReactNode } from 'react';

const STATUS_VARIANT: Partial<Record<ClusterUpgrade['status'], 'success' | 'destructive' | 'warning' | 'outline'>> = {
	done: 'success',
	failed: 'destructive',
	running: 'warning',
	skipped: 'outline',
	missed: 'outline',
};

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

	let content: ReactNode;
	if (gate.isPending || (available && history.isPending)) {
		content = <Skeleton className="h-48 w-full" />;
	} else if (!available && gate.error) {
		content = <ServerRefusal title="Automatic upgrades couldn't be checked" error={gate.error} />;
	} else if (!available || history.data === null) {
		content = <p className="text-sm text-muted-foreground">Upgrade history isn't available for this cluster.</p>;
	} else if (history.isError) {
		content = <ServerRefusal title="The upgrade history couldn't be loaded" error={history.error} />;
	} else if (!history.data || history.data.length === 0) {
		content = <p className="text-sm text-muted-foreground">No upgrades are recorded for this cluster yet.</p>;
	} else {
		content = <HistoryTable upgrades={history.data} />;
	}

	return (
		<ClusterContentWithSubNavMenu className="max-w-5xl pb-20 text-foreground">
			<div className="mb-6">
				<h1 className="text-2xl font-light">Upgrade History</h1>
				<p className="text-sm text-muted-foreground">
					Each Harper version change of this cluster: the versions, when, why it ran and how it ended.
				</p>
			</div>
			{content}
		</ClusterContentWithSubNavMenu>
	);
}

function HistoryTable({ upgrades }: { upgrades: ClusterUpgrade[] }) {
	return (
		<Table aria-label="Upgrade history">
			<TableHeader>
				<TableRow>
					<TableHead>When</TableHead>
					<TableHead>Harper</TableHead>
					<TableHead>Why</TableHead>
					<TableHead>Outcome</TableHead>
				</TableRow>
			</TableHeader>
			<TableBody>
				{upgrades.map((upgrade) => (
					<TableRow key={upgrade.id}>
						<TableCell>{formatUtc(upgrade.finishedAt ?? upgrade.startedAt ?? upgrade.scheduledAt)}</TableCell>
						<TableCell>{describeVersions(upgrade)}</TableCell>
						<TableCell>
							{describeSource(upgrade.source)}
							{upgrade.role && <span className="text-muted-foreground">{` · ${describeRole(upgrade.role)}`}</span>}
						</TableCell>
						<TableCell className="whitespace-normal">
							<Badge variant={STATUS_VARIANT[upgrade.status] ?? 'secondary'}>
								{UPGRADE_STATUS_LABELS[upgrade.status] ?? upgrade.status}
							</Badge>
							{upgrade.reason && <p className="mt-1 text-xs text-muted-foreground">{upgrade.reason}</p>}
						</TableCell>
					</TableRow>
				))}
			</TableBody>
		</Table>
	);
}
