import { DataTable } from '@/components/DataTable';
import { SubNavMenu } from '@/components/SubNavMenu';
import { TextLoadingSkeleton } from '@/components/TextLoadingSkeleton';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { isStoppedOrTransitioning, renderBadgeStatusVariant } from '@/components/ui/utils/badgeStatus';
import { deletedClusterStatuses } from '@/config/clusterStatuses';
import { InstanceCloneProgress } from '@/features/cluster/components/CloneProgress';
import { ClusterPageLayout } from '@/features/cluster/components/ClusterPageLayout';
import { calculateInstanceFQDN } from '@/features/clusters/upsert/lib/calculateInstanceFQDN';
import { useRestartTrackerVersion } from '@/hooks/useRestartState';
import { Instance } from '@/integrations/api/api.patch';
import { clusterIsSelfManaged } from '@/integrations/api/clusterIsSelfManaged';
import { excludeFalsy } from '@/lib/arrays/excludeFalsy';
import { byInstanceFqdnThenPort } from '@/lib/arrays/sort/byInstanceFqdnThenPort';
import { getRestartState } from '@/lib/restart/restartTracker';
import { capitalizeWords } from '@/lib/string/capitalizeWords';
import { compareVersions } from '@/lib/string/wasAReleasedBeforeB';
import { ColumnDef } from '@/lib/table';
import { getInstanceAddress } from '@/lib/urls/getOperationsUrlForInstance';
import { useQuery } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { LifeBuoyIcon, SearchIcon } from 'lucide-react';
import { useMemo, useState } from 'react';
import { EmptyCluster } from './EmptyCluster';
import { InstanceActionsMenu } from './InstanceActionsMenu';
import { InstanceLogInCell } from './InstanceLogInCell';
import { InstanceRowContextMenu } from './InstanceRowContextMenu';
import { InstanceStatusCell } from './InstanceStatusCell';
import { InstanceCpuCell, InstanceMemoryCell, InstanceStorageCell, reportedStorageGb } from './InstanceUsageCell';
import { getClusterInfoQueryOptions } from './queries/getClusterInfoQuery';
import { InstanceUsage, useClusterInstanceUsage } from './useClusterInstanceUsage';

type InstanceRow = Instance & { usage: InstanceUsage | undefined };

const statusSeverity: Record<string, number> = { destructive: 0, warning: 1, success: 3 };

function statusRank(status: string | undefined) {
	return statusSeverity[renderBadgeStatusVariant(status ?? '')] ?? 2;
}

function instanceUrl(instance: Instance) {
	const fqdn = getInstanceAddress(instance);
	return fqdn
		? calculateInstanceFQDN({
			secure: instance.operationsApiSecure ? 'true' : 'false',
			port: instance.operationsApiPort,
			fqdn,
		})
		: undefined;
}

function instanceMatchesFilter(instance: Instance, needle: string) {
	return [instance.name, instance.instanceFqdn, instanceUrl(instance)]
		.some((value) => value?.toLowerCase().includes(needle));
}

const noInstances: Instance[] = [];

export function Instances() {
	const { clusterId }: { clusterId: string } = useParams({ strict: false });
	// Keyed so the filter and sort start over on another cluster.
	return <ClusterInstances key={clusterId} clusterId={clusterId} />;
}

function ClusterInstances({ clusterId }: { clusterId: string }) {
	const { data: cluster, isLoading: clusterIsLoading } = useQuery(
		getClusterInfoQueryOptions(clusterId, true),
	);
	const isSelfManaged = clusterIsSelfManaged(cluster);
	const [filter, setFilter] = useState('');

	const restartVersion = useRestartTrackerVersion();
	const instances = useMemo(
		() => {
			if (!cluster?.instances) {
				return [];
			}
			return cluster.instances
				.filter(instance => instance.status && !deletedClusterStatuses.includes(instance.status))
				// Central manager never hears of a Studio-driven Harper `restart`, so its status still
				// reads RUNNING; the override also stops each cell polling an instance that is down.
				.map(instance =>
					getRestartState(instance.id)?.reach === 'down' && !isStoppedOrTransitioning(instance.status)
						? { ...instance, status: 'RESTARTING' }
						: instance
				)
				.sort(byInstanceFqdnThenPort);
		},
		[cluster, restartVersion],
	);
	const filteredInstances = useMemo(
		() => {
			const needle = filter.trim().toLowerCase();
			return needle ? instances.filter((instance) => instanceMatchesFilter(instance, needle)) : instances;
		},
		[instances, filter],
	);
	const usage = useClusterInstanceUsage({ clusterId, members: cluster?.instances ?? noInstances, isSelfManaged });
	// Usage rides on the rows rather than in the column definitions: `flexRender` mounts each `cell` function as a
	// component, so rebuilding the columns every minute would remount every cell and restart each row's status poll.
	const rows = useMemo(
		(): InstanceRow[] =>
			filteredInstances.map((instance) => ({
				...instance,
				usage: usage.visible ? usage.usageFor(instance) : undefined,
			})),
		[filteredInstances, usage],
	);

	const columns: ColumnDef<InstanceRow>[] = useMemo(
		() =>
			([
				{
					id: 'instanceActions',
					size: 1,
					minSize: 1,
					cell: (cell) => (
						<div className="flex justify-end gap-2 items-center">
							<InstanceLogInCell isSelfManaged={isSelfManaged} instance={cell.row.original} />
						</div>
					),
				},
				isSelfManaged && {
					id: 'url',
					accessorFn: instanceUrl,
					size: 90,
					header: 'URL',
					enableSorting: true,
					sortUndefined: 'last',
					cell: (cell) => cell.getValue() ?? <span className="text-muted-foreground text-sm">—</span>,
				},
				!isSelfManaged && {
					accessorKey: 'name',
					size: 90,
					header: 'Name',
					enableSorting: true,
				},
				// Self-hosted instances aren't monitored from here — no status column, and no per-instance
				// status requests (InstanceStatusCell polls each instance's operations API).
				!isSelfManaged && {
					accessorKey: 'status',
					header: 'Status',
					size: 1,
					minSize: 1,
					enableSorting: true,
					// Problems first, then work in progress.
					sortFn: (a, b) =>
						statusRank(a.original.status) - statusRank(b.original.status)
						|| (a.original.status ?? '').localeCompare(b.original.status ?? ''),
					cell: (cell) => {
						const status = cell.getValue() as string;
						return (
							<div className="flex flex-col gap-1.5">
								<div className="flex items-center gap-2">
									<InstanceStatusCell instance={cell.row.original} index={cell.row.index} />
									{status ? <Badge variant={renderBadgeStatusVariant(status)}>{capitalizeWords(status)}</Badge> : null}
									{cell.row.original.safeMode && !isStoppedOrTransitioning(cell.row.original.status)
										? (
											<Badge variant="warning" title="Running in safe mode — user apps/components are not loaded">
												<LifeBuoyIcon />
												Safe mode
											</Badge>
										)
										: null}
								</div>
								<InstanceCloneProgress instance={cell.row.original} className="w-64" />
							</div>
						);
					},
				},
				// Resources sort by how full they are, fullest first, and sit before Version, which changes least.
				!isSelfManaged && {
					id: 'storage',
					accessorFn: (instance) => {
						const used = reportedStorageGb(instance);
						return instance.storageGb && used !== undefined ? used / instance.storageGb : undefined;
					},
					size: 1,
					minSize: 1,
					header: 'Storage',
					enableSorting: true,
					sortDescFirst: true,
					sortUndefined: 'last',
					cell: (cell) => <InstanceStorageCell instance={cell.row.original} />,
				},
				!isSelfManaged && {
					id: 'cpu',
					// Without usage the allotment is all there is to sort by.
					accessorFn: usage.visible
						? ({ usage }) => usage?.kind === 'measured' ? usage.cpuPercent : undefined
						: ({ cpuCores }) => cpuCores,
					size: 1,
					minSize: 1,
					header: 'CPU',
					enableSorting: true,
					sortDescFirst: true,
					sortUndefined: 'last',
					cell: (cell) => <InstanceCpuCell instance={cell.row.original} usage={cell.row.original.usage} />,
				},
				!isSelfManaged && {
					id: 'memory',
					accessorFn: usage.visible
						? ({ usage }) => usage?.kind === 'measured' ? usage.memoryPercent : undefined
						: ({ memoryMb }) => memoryMb,
					size: 1,
					minSize: 1,
					header: 'Memory',
					enableSorting: true,
					sortDescFirst: true,
					sortUndefined: 'last',
					cell: (cell) => <InstanceMemoryCell instance={cell.row.original} usage={cell.row.original.usage} />,
				},
				!isSelfManaged && {
					accessorKey: 'version',
					size: 1,
					minSize: 1,
					header: 'Version',
					enableSorting: true,
					sortUndefined: 'last',
					sortFn: (a, b) => compareVersions(a.original.version ?? '', b.original.version ?? ''),
				},
				{
					id: 'instanceMenu',
					size: 1,
					minSize: 1,
					cell: (cell) => (
						<div className="flex justify-end">
							<InstanceActionsMenu isSelfManaged={isSelfManaged} instance={cell.row.original} />
						</div>
					),
				},
			] satisfies Array<ColumnDef<InstanceRow> | false>).filter(excludeFalsy),
		[isSelfManaged, usage.visible],
	);
	const filterLabel = isSelfManaged ? 'Filter instances by URL' : 'Filter instances by name';
	return (
		<>
			<SubNavMenu />
			<ClusterPageLayout>
				<Card className="p-0 min-h-96">
					<CardContent className="p-0 min-h-96">
						{clusterIsLoading
							? <TextLoadingSkeleton />
							: instances.length
							? (
								<>
									<div className="w-full max-w-xs p-4 pb-0">
										<div className="relative">
											<SearchIcon
												className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
												aria-hidden="true"
											/>
											<Input
												type="search"
												aria-label={filterLabel}
												placeholder={filterLabel}
												className="pl-9"
												value={filter}
												onChange={(event) => setFilter(event.target.value)}
											/>
										</div>
									</div>
									<DataTable
										data={rows}
										columns={columns}
										getRowId={(instance) => instance.id}
										emptyMessage={`No instances match “${filter.trim()}”.`}
										renderRowWrapper={(instance, row) => (
											<InstanceRowContextMenu instance={instance} isSelfManaged={isSelfManaged}>
												{row}
											</InstanceRowContextMenu>
										)}
									/>
								</>
							)
							: <EmptyCluster />}
					</CardContent>
				</Card>
			</ClusterPageLayout>
		</>
	);
}
