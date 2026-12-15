import { ServerRefusal } from '@/components/ServerRefusal';
import { ShowMore, useShownCount } from '@/components/ShowMore';
import { isStale, StaleNotice } from '@/components/StaleNotice';
import { SubNavMenu } from '@/components/SubNavMenu';
import { Badge } from '@/components/ui/badge';
import { ReadableTable } from '@/components/ui/readableTable';
import { Skeleton } from '@/components/ui/skeleton';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { UnresolvedReference } from '@/components/UnresolvedReference';
import { UtcTime } from '@/components/UtcTime';
import { OrgPageLayout } from '@/features/organization/components/OrgPageLayout';
import { getOrganizationQueryOptions } from '@/features/organization/queries/getOrganizationQuery';
import { ConservativeHold } from '@/features/upgrades/components/ConservativeHold';
import { MoveDateForm } from '@/features/upgrades/components/MoveDateForm';
import { StatusCell, VersionCell, WhenCell } from '@/features/upgrades/components/UpgradeCells';
import {
	businessDays,
	dayCount,
	describeCycleStatus,
	describeRole,
	describeSkipReason,
	describeSlot,
	formatMonth,
	workingDays,
} from '@/features/upgrades/format';
import { canManageUpgrades, useUpgradesAvailable } from '@/features/upgrades/hooks';
import {
	organizationLinksQueryOptions,
	upgradeCyclesQueryOptions,
	upgradeScheduleQueryOptions,
} from '@/features/upgrades/queries';
import type { NextCycle, UpgradeCycle, UpgradeSchedule } from '@/features/upgrades/types';
import { useCloudAuth } from '@/hooks/useAuth';
import { toInstant } from '@/lib/utcTime';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { type ReactNode, useEffect } from 'react';

/** A stage date can move while the cycle has not chosen its build; a production date until production starts. */
const STAGE_MOVABLE = new Set(['planned', 'notified']);
const PRODUCTION_MOVABLE = new Set(['planned', 'notified', 'stage']);
/** Before the stage step central manager has not assigned clusters to the cycle yet. */
const BEFORE_START = new Set(['planned', 'notified']);
const CLUSTER_ROWS_STEP = 25;

/**
 * An organization's automatic upgrades: its slot, the next cycle and each cluster's part in it, the months ahead, and
 * its linked organizations. Every member reads it; admins (and staff who manage the upgrade policy) move a date
 * earlier and set the conservative hold. Shown only while central manager answers the schedule
 * (docs/automatic-upgrades.md).
 */
export function UpgradesPage() {
	const { organizationId } = useParams({ strict: false }) as { organizationId: string };
	const { user } = useCloudAuth();
	const scheduleQuery = useQuery(upgradeScheduleQueryOptions(organizationId));
	const { data: schedule, isPending, isFetching, error } = scheduleQuery;
	const available = useUpgradesAvailable(organizationId);
	const canManage = canManageUpgrades(user, organizationId);

	let content: ReactNode;
	// An aged-out yes being read again is not yet a no.
	if (isPending || (!available && schedule && isFetching)) {
		content = <Skeleton role="status" aria-label="Loading the upgrade schedule" className="h-64 w-full" />;
	} else if (!available && error) {
		content = (
			<ServerRefusal
				title="The upgrade schedule couldn't be loaded"
				error={error}
				onRetry={() => void scheduleQuery.refetch()}
				retrying={isFetching}
			/>
		);
	} else if (!available || !schedule) {
		content = <p className="text-sm text-muted-foreground">Automatic upgrades aren't on for this organization yet.</p>;
	} else {
		const stale = isStale(scheduleQuery);
		content = (
			<>
				{stale && (
					<StaleNotice
						what="the upgrade schedule"
						readAt={scheduleQuery.dataUpdatedAt}
						onRetry={() => void scheduleQuery.refetch()}
						retrying={isFetching}
					/>
				)}
				<UpgradesOverview
					organizationId={organizationId}
					schedule={schedule}
					canManage={canManage}
					// A change made from a schedule that could not be read again may rest on dates that moved since.
					changesAllowed={!stale}
				/>
			</>
		);
	}

	return (
		<>
			<SubNavMenu />
			<OrgPageLayout>
				<div className="max-w-5xl space-y-6 pb-12 text-foreground">
					<div>
						<h2 className="text-2xl font-light">Upgrades</h2>
						<p className="text-sm text-muted-foreground">
							Harper upgrades your organization's Fabric clusters to new Harper builds automatically, one instance at a
							time. Times are in UTC.
						</p>
					</div>
					{content}
				</div>
			</OrgPageLayout>
		</>
	);
}

function UpgradesOverview(
	{ organizationId, schedule, canManage, changesAllowed }: {
		organizationId: string;
		schedule: UpgradeSchedule;
		canManage: boolean;
		changesAllowed: boolean;
	},
) {
	const manage = canManage && changesAllowed;
	return (
		<>
			{!canManage && (
				<p className="text-sm text-muted-foreground">
					You can see everything here. Moving a date or changing the hold needs permission to manage this organization's
					upgrades.
				</p>
			)}
			<Section title="Schedule">
				<ScheduleSummary schedule={schedule} />
			</Section>
			<Section title={schedule.track === 'free' ? 'Next round' : 'Next upgrade'}>
				{schedule.nextCycle
					? (
						<NextCycleDetails
							organizationId={organizationId}
							cycle={schedule.nextCycle}
							free={schedule.track === 'free'}
							canMove={manage && schedule.track !== 'free'}
						/>
					)
					: <p className="text-muted-foreground">No upgrade is planned yet.</p>}
			</Section>
			{schedule.track === 'conservative' && (
				<Section title="Stay on your current minor version">
					<ConservativeHold
						organizationId={organizationId}
						hold={schedule.hold}
						cycle={schedule.nextCycle}
						canManage={manage}
					/>
				</Section>
			)}
			<LaterMonths schedule={schedule} />
			<Section title="Linked organizations">
				<LinkedOrganizations organizationId={organizationId} />
			</Section>
		</>
	);
}

function Section({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section aria-label={title} className="rounded-lg border bg-card">
			<h3 className="border-b px-4 py-3 text-lg font-medium">{title}</h3>
			<div className="space-y-3 p-4 text-sm">{children}</div>
		</section>
	);
}

/** What the schedule says about timing, from central manager's own numbers only: an older one sends none of them. */
function ScheduleSummary({ schedule }: { schedule: UpgradeSchedule }) {
	if (!schedule.slot) {
		return (
			<p>
				Your organization has only free clusters. They upgrade in rounds that Harper starts after it recommends a new
				Harper build; the next round shows below once it is planned.
			</p>
		);
	}
	const gap = dayCount(schedule.productionGapDays);
	const lead = dayCount(schedule.noticeLeadBusinessDays);
	return (
		<>
			<p>
				Stage clusters upgrade on {describeSlot(schedule.slot)}
				{gap === null
					? ', and production clusters after them.'
					: gap === 0
					? ', and production clusters the same day.'
					: `, and production clusters ${workingDays(gap)} later.`}
				{lead !== null && ` A notice goes out ${businessDays(lead)} before the stage upgrade.`}{' '}
				A blackout or a moved date can change one month's dates; each month's are below.
				{schedule.slot.offHours && ' Your clusters may also upgrade outside the usual upgrade hours.'}
			</p>
			<p className="text-muted-foreground">
				Track: <span className="capitalize text-foreground">{schedule.track}</span>
			</p>
		</>
	);
}

function NextCycleDetails(
	{ organizationId, cycle, free, canMove }: {
		organizationId: string;
		cycle: NextCycle;
		free: boolean;
		canMove: boolean;
	},
) {
	const chosen = cycle.pins ? Object.values(cycle.pins) : [];
	return (
		<>
			<div className="flex flex-wrap items-center gap-2">
				<Badge variant="outline">{describeCycleStatus(cycle.status)}</Badge>
				<span className="text-muted-foreground">
					{chosen.length > 0
						? `Upgrading to Harper ${chosen.join(', ')}`
						: free
						? 'The Harper build is chosen when the round starts.'
						: 'The Harper build is chosen when the stage upgrade starts.'}
				</span>
			</div>
			<dl className="grid gap-x-6 gap-y-2 sm:grid-cols-[max-content_1fr]">
				<dt className="text-muted-foreground">Notice</dt>
				<dd>
					<UtcTime value={cycle.noticeAt} />
				</dd>
				{free
					? (
						<>
							<dt className="text-muted-foreground">Starts</dt>
							<dd>
								<UtcTime value={cycle.stageAt ?? cycle.productionAt} />
							</dd>
						</>
					)
					: (
						<>
							<dt className="text-muted-foreground">Stage clusters</dt>
							<dd>
								<MovedDate cycle={cycle} field="stageAt" />
							</dd>
							<dt className="text-muted-foreground">Production clusters</dt>
							<dd>
								<MovedDate cycle={cycle} field="productionAt" />
							</dd>
						</>
					)}
			</dl>
			{canMove && (
				<div className="space-y-3">
					{cycle.stageAt && STAGE_MOVABLE.has(cycle.status) && !cycle.pins && (
						<MoveDateForm key={`${cycle.id}:stageAt`} organizationId={organizationId} cycle={cycle} field="stageAt" />
					)}
					{cycle.productionAt && PRODUCTION_MOVABLE.has(cycle.status) && (
						<MoveDateForm
							key={`${cycle.id}:productionAt`}
							organizationId={organizationId}
							cycle={cycle}
							field="productionAt"
						/>
					)}
				</div>
			)}
			<CycleClusters organizationId={organizationId} nextCycle={cycle} />
		</>
	);
}

function MovedDate({ cycle, field }: { cycle: NextCycle; field: 'stageAt' | 'productionAt' }) {
	const moved = cycle.moved?.[field];
	return (
		<>
			<UtcTime value={cycle[field]} />
			{moved && (
				<span className="text-muted-foreground">
					{' '}(moved from <UtcTime value={moved.from} />)
				</span>
			)}
		</>
	);
}

function CycleClusters({ organizationId, nextCycle }: { organizationId: string; nextCycle: NextCycle }) {
	const queryClient = useQueryClient();
	const cyclesQuery = useQuery(upgradeCyclesQueryOptions(organizationId, nextCycle.id));
	const { data: cycles, isPending, error, isFetching } = cyclesQuery;
	// The list answering 404 means the mode went off after the schedule said yes: read the schedule again, so the
	// page and its controls follow.
	useEffect(() => {
		if (cycles === null) {
			void queryClient.invalidateQueries({ queryKey: upgradeScheduleQueryOptions(organizationId).queryKey });
		}
	}, [cycles, organizationId, queryClient]);
	const [shown, showMore] = useShownCount(CLUSTER_ROWS_STEP);
	const cycle = cycles?.find(({ id }) => id === nextCycle.id);
	const organizationQuery = useQuery(getOrganizationQueryOptions(organizationId));
	const retry = () => void cyclesQuery.refetch();
	if (isPending) {
		return <Skeleton role="status" aria-label="Loading the clusters in this upgrade" className="h-16 w-full" />;
	}
	if (error && !cycles) {
		return (
			<ServerRefusal
				title="The clusters in this upgrade couldn't be loaded"
				error={error}
				onRetry={retry}
				retrying={isFetching}
			/>
		);
	}
	if (cycles === null) {
		return <p className="text-muted-foreground">Automatic upgrades aren't on for this organization.</p>;
	}
	// Central manager already lists only this organization's rows; the check keeps any other out of the table regardless.
	const rows = (cycle?.clusters ?? []).filter((upgrade) =>
		upgrade.organizationId === undefined || upgrade.organizationId === organizationId
	);
	const organization = organizationQuery.data;
	const clusterNames: ClusterNames = organization
		? new Map((organization.clusters ?? []).map(({ id, name }) => [id, name]))
		: organizationQuery.isPending
		? 'loading'
		: null;
	return (
		<div className="space-y-3">
			{isStale(cyclesQuery) && (
				<StaleNotice
					what="the clusters in this upgrade"
					readAt={cyclesQuery.dataUpdatedAt}
					onRetry={retry}
					retrying={isFetching}
				/>
			)}
			{cycle?.skipReason && (
				<p role="note" className="rounded-md border border-yellow/40 bg-yellow/10 px-3 py-2">
					<span className="font-medium">Skipped:</span> {describeSkipReason(cycle.skipReason)}
				</p>
			)}
			{rows.length === 0
				? <p className="text-muted-foreground">{emptyClustersText(cycle ?? nextCycle)}</p>
				: (
					<>
						<ReadableTable label="Clusters in this upgrade">
							<TableHeader>
								<TableRow>
									<TableHead>Cluster</TableHead>
									<TableHead>Role</TableHead>
									<TableHead>Harper version</TableHead>
									<TableHead>Status</TableHead>
									<TableHead>Time (UTC)</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{rows.slice(0, shown).map((upgrade) => (
									<TableRow key={upgrade.id}>
										<TableCell className="min-w-40 whitespace-normal">
											<ClusterName
												organizationId={organizationId}
												clusterId={upgrade.clusterId}
												names={clusterNames}
											/>
										</TableCell>
										<TableCell>{describeRole(upgrade.role)}</TableCell>
										<TableCell>
											<VersionCell upgrade={upgrade} />
										</TableCell>
										<TableCell className="min-w-48 whitespace-normal">
											<StatusCell upgrade={upgrade} />
										</TableCell>
										<TableCell>
											<WhenCell upgrade={upgrade} />
										</TableCell>
									</TableRow>
								))}
							</TableBody>
						</ReadableTable>
						<ShowMore
							shown={shown}
							total={rows.length}
							step={CLUSTER_ROWS_STEP}
							noun="clusters"
							onMore={showMore}
						/>
					</>
				)}
		</div>
	);
}

/** Before the stage step there are no rows yet; after it, none means none of the reader's clusters take part. */
function emptyClustersText(cycle: Pick<UpgradeCycle, 'status'>): string {
	return BEFORE_START.has(cycle.status)
		? 'Clusters are added to this upgrade when it starts.'
		: 'None of your clusters are in this upgrade.';
}

/** The organization's cluster names by ID once read, `'loading'` until its first read answers, null if it failed. */
type ClusterNames = Map<string, string> | 'loading' | null;

function ClusterName(
	{ organizationId, clusterId, names }: {
		organizationId: string;
		clusterId: string;
		names: ClusterNames;
	},
) {
	if (names === 'loading') {
		return (
			<>
				<Skeleton aria-hidden="true" className="h-4 w-28" />
				<span className="sr-only">Loading the cluster name</span>
			</>
		);
	}
	const name = names?.get(clusterId);
	if (name) {
		return (
			<Link
				to="/$organizationId/$clusterId"
				params={{ organizationId, clusterId }}
				className="underline decoration-muted-foreground/50 underline-offset-2 hover:decoration-foreground"
			>
				{name}
			</Link>
		);
	}
	return (
		<UnresolvedReference
			label={names ? 'A cluster no longer in this organization' : 'Cluster name unavailable'}
			kind="cluster"
			reference={clusterId}
		/>
	);
}

/** The month a cycle belongs to: its stage date's, or its production's when it has no stage. */
function cycleMonth(cycle: NextCycle | null): string | null {
	return toInstant(cycle?.stageAt ?? cycle?.productionAt)?.toISOString().slice(0, 7) ?? null;
}

function LaterMonths({ schedule }: { schedule: UpgradeSchedule }) {
	// The next upgrade has its own section above.
	const featured = cycleMonth(schedule.nextCycle);
	const months = schedule.upcoming.filter((month) => month.month !== featured);
	const blackouts = [...schedule.blackouts].sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
	if (months.length === 0 && blackouts.length === 0) { return null; }
	return (
		<Section title="Months ahead">
			<p className="text-muted-foreground">
				Planned from your slot as it stands; a month's dates can still change until its notice goes out.
			</p>
			{months.length > 0 && (
				<ReadableTable label="Upcoming upgrades">
					<TableHeader>
						<TableRow>
							<TableHead>Month</TableHead>
							<TableHead>Notice (UTC)</TableHead>
							<TableHead>Stage clusters (UTC)</TableHead>
							<TableHead>Production clusters (UTC)</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{months.map((month) => (
							<TableRow key={month.month}>
								<TableCell className="font-medium">{formatMonth(month.month)}</TableCell>
								{month.skipReason
									? (
										<TableCell colSpan={3} className="min-w-64 whitespace-normal">
											<span className="font-medium">Skipped:</span> {describeSkipReason(month.skipReason)}
										</TableCell>
									)
									: (
										<>
											<TableCell>
												<UtcTime value={month.noticeAt} compact />
											</TableCell>
											<TableCell>
												<UtcTime value={month.stageAt} compact />
											</TableCell>
											<TableCell>
												<UtcTime value={month.productionAt} compact />
											</TableCell>
										</>
									)}
							</TableRow>
						))}
					</TableBody>
				</ReadableTable>
			)}
			{blackouts.length > 0 && (
				<div>
					<p className="font-medium">No automatic upgrades during</p>
					<ul aria-label="Periods without automatic upgrades" className="mt-1 list-disc space-y-1 pl-5">
						{blackouts.map((blackout) => (
							<li key={blackout.startsAt}>
								<UtcTime value={blackout.startsAt} /> to <UtcTime value={blackout.endsAt} />
							</li>
						))}
					</ul>
				</div>
			)}
		</Section>
	);
}

function LinkedOrganizations({ organizationId }: { organizationId: string }) {
	const { user } = useCloudAuth();
	const linksQuery = useQuery(organizationLinksQueryOptions(organizationId, true));
	const { data: links, isPending, error, isFetching } = linksQuery;
	if (isPending) {
		return <Skeleton role="status" aria-label="Loading the linked organizations" className="h-8 w-full" />;
	}
	const retry = () => void linksQuery.refetch();
	const sorted = [...(links ?? [])].sort((a, b) =>
		(a.organizationName ?? '￿').localeCompare(b.organizationName ?? '￿')
	);
	return (
		<>
			<p className="text-muted-foreground">
				A cluster in a linked organization can upgrade before one of yours as its stage cluster, and the other way
				round. Harper staff link organizations; contact support to add a link.
			</p>
			{isStale(linksQuery) && (
				<StaleNotice
					what="the linked organizations"
					readAt={linksQuery.dataUpdatedAt}
					onRetry={retry}
					retrying={isFetching}
				/>
			)}
			{error && !links
				? (
					<ServerRefusal
						title="The linked organizations couldn't be loaded"
						error={error}
						onRetry={retry}
						retrying={isFetching}
					/>
				)
				: sorted.length === 0
				? <p>This organization isn't linked to any other.</p>
				: (
					<ul aria-label="Linked organizations" className="list-disc space-y-1 pl-5">
						{sorted.map((link) => (
							<li key={link.id}>
								{!link.organizationName
									? (
										<UnresolvedReference
											label="An organization that no longer exists"
											kind="organization"
											reference={link.organizationId}
										/>
									)
									: user?.roles?.[link.organizationId]
									? (
										<Link
											to="/$organizationId"
											params={{ organizationId: link.organizationId }}
											className="underline decoration-muted-foreground/50 underline-offset-2 hover:decoration-foreground"
										>
											{link.organizationName}
										</Link>
									)
									: link.organizationName}
							</li>
						))}
					</ul>
				)}
		</>
	);
}
