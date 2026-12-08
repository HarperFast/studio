import { SubNavMenu } from '@/components/SubNavMenu';
import { TextLoadingSkeleton } from '@/components/TextLoadingSkeleton';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { isStoppedOrTransitioning, renderBadgeStatusVariant } from '@/components/ui/utils/badgeStatus';
import { deletedClusterStatuses } from '@/config/clusterStatuses';
import { InstanceCloneProgress } from '@/features/cluster/components/CloneProgress';
import { ClusterPageLayout } from '@/features/cluster/components/ClusterPageLayout';
import { calculateInstanceFQDN } from '@/features/clusters/upsert/lib/calculateInstanceFQDN';
import { useRestartTrackerVersion } from '@/hooks/useRestartState';
import { Instance } from '@/integrations/api/api.patch';
import { clusterIsSelfManaged } from '@/integrations/api/clusterIsSelfManaged';
import { byInstanceFqdnThenPort } from '@/lib/arrays/sort/byInstanceFqdnThenPort';
import { cn } from '@/lib/cn';
import { getRestartState } from '@/lib/restart/restartTracker';
import { capitalizeWords } from '@/lib/string/capitalizeWords';
import { compareVersions, parseSemVer } from '@/lib/string/wasAReleasedBeforeB';
import { getInstanceAddress } from '@/lib/urls/getOperationsUrlForInstance';
import { useQuery } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { Cpu, HardDrive, LifeBuoyIcon, type LucideIcon, MemoryStick, SearchIcon, Server } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { EmptyCluster } from './EmptyCluster';
import { InstanceActionsMenu } from './InstanceActionsMenu';
import { InstanceLogInCell } from './InstanceLogInCell';
import { InstanceRowContextMenu } from './InstanceRowContextMenu';
import { InstanceStatusCell } from './InstanceStatusCell';
import { InstanceCpuCell, InstanceMemoryCell, InstanceStorageCell, reportedStorageGb } from './InstanceUsageCell';
import { getClusterInfoQueryOptions } from './queries/getClusterInfoQuery';
import { InstanceUsage, MetricUsage, useClusterInstanceUsage } from './useClusterInstanceUsage';

type InstanceRow = Instance & { usage?: InstanceUsage };

const statusSeverity: Record<string, number> = { destructive: 0, warning: 1, success: 3 };

function statusRank(status: string) {
	return statusSeverity[renderBadgeStatusVariant(status)] ?? 2;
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

function matches(value: string | undefined, needle: string) {
	return !!value?.toLowerCase().includes(needle);
}

function instanceMatchesFilter(instance: Instance, needle: string) {
	return matches(instance.name, needle) || matches(instance.instanceFqdn, needle)
		|| matches(instanceUrl(instance), needle);
}

function storageFullness(instance: Instance) {
	const used = reportedStorageGb(instance);
	return instance.storageGb && used !== undefined ? used / instance.storageGb : undefined;
}

function measuredPercent(usage: MetricUsage) {
	return usage.kind === 'measured' ? usage.percent : undefined;
}

const compareText = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
const compareNumbers = (a: number, b: number) => a - b;
const compareStatus = (a: string, b: string) => statusRank(a) - statusRank(b) || a.localeCompare(b);

/** Cards without a value go last in either direction; ties keep the address order. */
function order<T>(read: (row: InstanceRow) => T | undefined, compare: (a: T, b: T) => number, descending = false) {
	return (a: InstanceRow, b: InstanceRow) => {
		const left = read(a);
		const right = read(b);
		if (left === undefined || right === undefined) {
			return left === right ? 0 : left === undefined ? 1 : -1;
		}
		return descending ? compare(right, left) : compare(left, right);
	};
}

interface SortOption {
	value: string;
	label: string;
	compare: (a: InstanceRow, b: InstanceRow) => number;
}

const byName = (row: InstanceRow) => row.name || undefined;
const byStatus = (row: InstanceRow) => row.status || undefined;
// Without usage (the viewer can't read it) the allotment stands in, as the plan size is all there is to compare.
const byCpu = (row: InstanceRow) => row.usage ? measuredPercent(row.usage.cpu) : row.cpuCores ?? undefined;
const byMemory = (row: InstanceRow) => row.usage ? measuredPercent(row.usage.memory) : row.memoryMb ?? undefined;
const byVersion = (row: InstanceRow) => row.version && parseSemVer(row.version) ? row.version : undefined;

const managedSortOptions: SortOption[] = [
	{ value: 'name', label: 'Name, A to Z', compare: order(byName, compareText) },
	{ value: 'name-desc', label: 'Name, Z to A', compare: order(byName, compareText, true) },
	{ value: 'status', label: 'Status, problems first', compare: order(byStatus, compareStatus) },
	{ value: 'status-desc', label: 'Status, running first', compare: order(byStatus, compareStatus, true) },
	{ value: 'cpu', label: 'CPU, highest first', compare: order(byCpu, compareNumbers, true) },
	{ value: 'cpu-asc', label: 'CPU, lowest first', compare: order(byCpu, compareNumbers) },
	{ value: 'memory', label: 'Memory, highest first', compare: order(byMemory, compareNumbers, true) },
	{ value: 'memory-asc', label: 'Memory, lowest first', compare: order(byMemory, compareNumbers) },
	{ value: 'storage', label: 'Storage, fullest first', compare: order(storageFullness, compareNumbers, true) },
	{ value: 'storage-asc', label: 'Storage, emptiest first', compare: order(storageFullness, compareNumbers) },
	{ value: 'version', label: 'Version, oldest first', compare: order(byVersion, compareVersions) },
	{ value: 'version-desc', label: 'Version, newest first', compare: order(byVersion, compareVersions, true) },
];

const selfManagedSortOptions: SortOption[] = [
	{ value: 'url', label: 'URL, A to Z', compare: order(instanceUrl, compareText) },
	{ value: 'url-desc', label: 'URL, Z to A', compare: order(instanceUrl, compareText, true) },
];

export function Instances() {
	const { clusterId }: { clusterId: string } = useParams({ strict: false });
	return <ClusterInstances key={clusterId} clusterId={clusterId} />;
}

function ClusterInstances({ clusterId }: { clusterId: string }) {
	const { data: cluster, isLoading: clusterIsLoading } = useQuery(
		getClusterInfoQueryOptions(clusterId, true),
	);
	const isSelfManaged = clusterIsSelfManaged(cluster);
	const [filter, setFilter] = useState('');
	const [sort, setSort] = useState('');

	const restartVersion = useRestartTrackerVersion();
	const members = useMemo(
		(): Instance[] =>
			// Central manager never hears of a Studio-driven Harper `restart`, so its status still
			// reads RUNNING; the override also stops each card polling an instance that is down.
			(cluster?.instances ?? []).map(instance =>
				instance.status && !deletedClusterStatuses.includes(instance.status)
					&& getRestartState(instance.id)?.reach === 'down' && !isStoppedOrTransitioning(instance.status)
					? { ...instance, status: 'RESTARTING' }
					: instance
			),
		[cluster, restartVersion],
	);
	const instances = useMemo(
		() =>
			members
				.filter(instance => instance.status && !deletedClusterStatuses.includes(instance.status))
				.sort(byInstanceFqdnThenPort),
		[members],
	);
	const usage = useClusterInstanceUsage({ clusterId, members, isSelfManaged });
	const sortOptions = isSelfManaged ? selfManagedSortOptions : managedSortOptions;
	const compare = sortOptions.find((option) => option.value === sort)?.compare;
	const rows = useMemo(
		(): InstanceRow[] => {
			const needle = filter.trim().toLowerCase();
			const filtered = needle ? instances.filter((instance) => instanceMatchesFilter(instance, needle)) : instances;
			const withUsage = usage.visible
				? filtered.map((instance) => ({ ...instance, usage: usage.usageFor(instance) }))
				: filtered;
			return compare ? [...withUsage].sort(compare) : withUsage;
		},
		[instances, filter, usage, compare],
	);
	const filterLabel = isSelfManaged ? 'Filter instances by URL' : 'Filter instances by name';
	return (
		<>
			<SubNavMenu />
			<ClusterPageLayout>
				<section className="@container min-w-0 space-y-4" aria-labelledby="instances-heading">
					<header className="flex items-baseline gap-2.5">
						<h1 id="instances-heading" className="text-2xl font-semibold tracking-tight">Instances</h1>
						{!clusterIsLoading && (
							<span className="text-sm tabular-nums text-muted-foreground">({instances.length})</span>
						)}
					</header>
					{clusterIsLoading
						? <TextLoadingSkeleton />
						: instances.length
						? (
							<>
								<div className="flex flex-wrap items-center gap-2">
									<div className="relative min-w-48 flex-1 @md:max-w-xs">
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
									<select
										aria-label="Sort instances"
										className="native-select h-9 max-w-full rounded-md border border-input bg-card pl-3 text-sm @md:ml-auto"
										value={sort}
										onChange={(event) => setSort(event.target.value)}
									>
										<option value="">Sort: Default order</option>
										{sortOptions.map(({ value, label }) => <option key={value} value={value}>Sort: {label}</option>)}
									</select>
								</div>
								{rows.length
									? (
										<ul className="space-y-2" aria-label="Cluster instances">
											{rows.map((instance, index) => (
												<InstanceRowContextMenu key={instance.id} instance={instance} isSelfManaged={isSelfManaged}>
													<li>
														<InstanceCard instance={instance} index={index} isSelfManaged={isSelfManaged} />
													</li>
												</InstanceRowContextMenu>
											))}
										</ul>
									)
									: (
										<p className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
											No instances match “{filter.trim()}”.
										</p>
									)}
							</>
						)
						: <EmptyCluster />}
				</section>
			</ClusterPageLayout>
		</>
	);
}

function InstanceCard(
	{ instance, index, isSelfManaged }: { instance: InstanceRow; index: number; isSelfManaged: boolean },
) {
	const fqdn = getInstanceAddress(instance);
	const url = isSelfManaged && instanceUrl(instance);
	return (
		<Card className="min-w-0 gap-0 overflow-hidden rounded-xl border border-border py-0 shadow-sm ring-0 dark:border-white/12">
			<div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2 gap-y-2 px-4 py-2.5 @2xl:grid-cols-[minmax(0,1fr)_auto_auto] @2xl:items-center">
				<div className="flex min-w-0 items-start gap-2.5">
					<span className="grid size-8 shrink-0 place-items-center rounded-lg border border-border/70 bg-muted/40 text-muted-foreground dark:border-white/10">
						<Server className="size-4" aria-hidden="true" />
					</span>
					<div className="min-w-0 self-center">
						<h2 className="text-base leading-snug font-semibold [overflow-wrap:anywhere]">
							{instance.name || fqdn || instance.id}
						</h2>
						{isSelfManaged
							? <p className="mt-1 text-sm text-muted-foreground [overflow-wrap:anywhere]">{url || '—'}</p>
							: (
								<div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1">
									{instance.status && (
										<Badge variant={renderBadgeStatusVariant(instance.status)}>
											{capitalizeWords(instance.status)}
										</Badge>
									)}
									{instance.safeMode && !isStoppedOrTransitioning(instance.status) && (
										<Badge variant="warning" title="Running in safe mode — user apps/components are not loaded">
											<LifeBuoyIcon />Safe mode
										</Badge>
									)}
									<InstanceStatusCell instance={instance} index={index} />
									{instance.version && <span className="text-xs text-muted-foreground">Harper {instance.version}</span>}
								</div>
							)}
					</div>
				</div>
				<div className="col-span-full row-start-2 @2xl:col-span-1 @2xl:col-start-2 @2xl:row-start-1">
					<InstanceLogInCell isSelfManaged={isSelfManaged} instance={instance} />
				</div>
				<div className="col-start-2 row-start-1 justify-self-end @2xl:col-start-3">
					<InstanceActionsMenu isSelfManaged={isSelfManaged} instance={instance} />
				</div>
				{!isSelfManaged && <InstanceCloneProgress instance={instance} className="col-span-full" />}
			</div>
			{!isSelfManaged && (
				<dl className="grid grid-cols-2 gap-y-2 border-t border-border bg-muted/20 px-4 py-2 text-sm dark:border-white/10 dark:bg-black/10 @md:grid-cols-3">
					<InstanceResource icon={Cpu} label="CPU" className="pr-3">
						<InstanceCpuCell instance={instance} usage={instance.usage?.cpu} />
					</InstanceResource>
					<InstanceResource icon={MemoryStick} label="Memory" className="border-l border-border px-3 @md:px-5">
						<InstanceMemoryCell instance={instance} usage={instance.usage?.memory} />
					</InstanceResource>
					<InstanceResource
						icon={HardDrive}
						label="Storage"
						className="col-span-full @md:col-span-1 @md:border-l @md:border-border @md:pl-5"
					>
						<InstanceStorageCell instance={instance} />
					</InstanceResource>
				</dl>
			)}
		</Card>
	);
}

function InstanceResource(
	{ icon: Icon, label, className, children }: {
		icon: LucideIcon;
		label: string;
		className?: string;
		children: ReactNode;
	},
) {
	return (
		<div className={cn('min-w-0 dark:border-white/10 @3xl:flow-root', className)}>
			{/* Floated so the reading sits beside the label and the detail line under it starts flush left. */}
			<dt className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground @3xl:float-left @3xl:mr-2 @3xl:h-5">
				<Icon className="size-3.5" aria-hidden="true" />
				{label}
			</dt>
			<dd className="mt-0.5 min-w-0 @3xl:mt-0">{children}</dd>
		</div>
	);
}
