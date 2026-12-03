import { SubNavMenu } from '@/components/SubNavMenu';
import { TextLoadingSkeleton } from '@/components/TextLoadingSkeleton';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { isStoppedOrTransitioning, renderBadgeStatusVariant } from '@/components/ui/utils/badgeStatus';
import { deletedClusterStatuses } from '@/config/clusterStatuses';
import { InstanceCloneProgress } from '@/features/cluster/components/CloneProgress';
import { ClusterPageLayout } from '@/features/cluster/components/ClusterPageLayout';
import { calculateInstanceFQDN } from '@/features/clusters/upsert/lib/calculateInstanceFQDN';
import { useRestartTrackerVersion } from '@/hooks/useRestartState';
import { Instance } from '@/integrations/api/api.patch';
import { clusterIsSelfManaged } from '@/integrations/api/clusterIsSelfManaged';
import { byInstanceFqdnThenPort } from '@/lib/arrays/sort/byInstanceFqdnThenPort';
import { pluralize } from '@/lib/pluralize';
import { getRestartState } from '@/lib/restart/restartTracker';
import { capitalizeWords } from '@/lib/string/capitalizeWords';
import { getInstanceAddress } from '@/lib/urls/getOperationsUrlForInstance';
import { useQuery } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { Cpu, HardDrive, LifeBuoyIcon, MemoryStick, Server } from 'lucide-react';
import { useMemo } from 'react';
import { EmptyCluster } from './EmptyCluster';
import { InstanceActionsMenu } from './InstanceActionsMenu';
import { InstanceLogInCell } from './InstanceLogInCell';
import { InstanceRowContextMenu } from './InstanceRowContextMenu';
import { InstanceStatusCell } from './InstanceStatusCell';
import { getClusterInfoQueryOptions } from './queries/getClusterInfoQuery';

export function Instances() {
	const { clusterId }: { clusterId: string } = useParams({ strict: false });
	const { data: cluster, isLoading: clusterIsLoading } = useQuery(
		getClusterInfoQueryOptions(clusterId, true),
	);
	const isSelfManaged = clusterIsSelfManaged(cluster);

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
							<ul className="space-y-2" aria-label="Cluster instances">
								{instances.map((instance, index) => (
									<InstanceRowContextMenu key={instance.id} instance={instance} isSelfManaged={isSelfManaged}>
										<li>
											<InstanceCard instance={instance} index={index} isSelfManaged={isSelfManaged} />
										</li>
									</InstanceRowContextMenu>
								))}
							</ul>
						)
						: <EmptyCluster />}
				</section>
			</ClusterPageLayout>
		</>
	);
}

function InstanceCard(
	{ instance, index, isSelfManaged }: { instance: Instance; index: number; isSelfManaged: boolean },
) {
	const fqdn = getInstanceAddress(instance);
	const url = isSelfManaged && fqdn && calculateInstanceFQDN({
		secure: instance.operationsApiSecure ? 'true' : 'false',
		port: instance.operationsApiPort,
		fqdn,
	});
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
			{!isSelfManaged && <InstanceResources instance={instance} />}
		</Card>
	);
}

function InstanceResources({ instance }: { instance: Instance }) {
	const { cpuCores, threads, memoryMb, usedStorageGb, storageGb } = instance;
	const utilization = usedStorageGb != null && storageGb != null && storageGb > 0
		? Math.max(0, Math.min(100, usedStorageGb / storageGb * 100))
		: null;
	return (
		<dl className="grid grid-cols-2 gap-y-2 border-t border-border bg-muted/20 px-4 py-2 text-sm tabular-nums dark:border-white/10 dark:bg-black/10 @md:grid-cols-[1fr_1fr_1.4fr] @3xl:[&>div]:flex @3xl:[&>div]:flex-wrap @3xl:[&>div]:items-baseline @3xl:[&>div]:gap-x-2">
			<div className="pr-3">
				<dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
					<Cpu className="size-3.5" aria-hidden="true" />Compute
				</dt>
				<dd className="mt-0.5 font-medium @3xl:mt-0">
					{cpuCores != null ? pluralize(cpuCores, 'core', 'cores') : '– cores'}{' '}
					<span className="font-normal text-muted-foreground">
						/ {threads != null ? pluralize(threads, 'thread', 'threads') : '– threads'}
					</span>
				</dd>
			</div>
			<div className="border-l border-border px-3 dark:border-white/10 @md:px-5">
				<dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
					<MemoryStick className="size-3.5" aria-hidden="true" />Memory
				</dt>
				<dd className="mt-0.5 font-medium @3xl:mt-0">{memoryMb != null ? `${memoryMb / 1024} GB` : '–'}</dd>
			</div>
			<div className="col-span-full @md:col-span-1 @md:border-l @md:border-border @md:pl-5 dark:@md:border-white/10">
				<dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
					<HardDrive className="size-3.5" aria-hidden="true" />Storage
				</dt>
				<dd className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 @3xl:mt-0">
					<span>
						{usedStorageGb != null && <span className="font-medium">{usedStorageGb} GB used</span>}
						{storageGb != null && (
							<span className="text-muted-foreground">
								{usedStorageGb != null ? ' of ' : ''}
								{storageGb} GB{usedStorageGb == null ? ' capacity' : ''}
							</span>
						)}
						{usedStorageGb == null && storageGb == null && '–'}
					</span>
					{utilization !== null && (
						<span aria-hidden="true" className="h-1.5 w-16 overflow-hidden rounded-full bg-border dark:bg-white/15">
							<span className="block h-full rounded-full bg-muted-foreground" style={{ width: `${utilization}%` }} />
						</span>
					)}
				</dd>
			</div>
		</dl>
	);
}
