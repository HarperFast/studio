import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { columnClass, ReadableTable, WrappedText } from '@/components/ui/readableTable';
import { Skeleton } from '@/components/ui/skeleton';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { AdminLoadError } from '@/features/admin/components/AdminLoadError';
import {
	ClusterRef,
	IdLine,
	OrganizationRef,
	ReasonWithExceptions,
	useNamedOrganization,
} from '@/features/admin/upgrades/components/EntityRefs';
import { LIST_PAGE_SIZE, Pager, REPORT_PAGE_SIZE, usePaged } from '@/features/admin/upgrades/components/Pager';
import {
	orDash,
	RefreshFailedNotice,
	refusedOutright,
	ReportSection,
} from '@/features/admin/upgrades/components/ReportSection';
import { ViewFilter } from '@/features/admin/upgrades/components/ViewFilter';
import { skipCodeLabel } from '@/features/admin/upgrades/upgradeCodes';
import { formatHourUtc, formatMonth, formatUtc, shiftMonth, WEEKDAYS } from '@/features/admin/upgrades/upgradeFormat';
import {
	PlannedUpgrade,
	SkippedEntry,
	UpgradeCycle,
	upgradePlanQueryOptions,
	upgradeStatusQueryOptions,
} from '@/features/admin/upgrades/upgradesAdminApi';
import { useNow } from '@/features/admin/upgrades/useNow';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';
import { Fragment, useEffect, useId, useMemo, useState } from 'react';

export const versions = (from?: string | null, to?: string | null) => `${orDash(from)} → ${orDash(to)}`;

const ROLE_LABELS: Record<string, string> = { stage: 'Stage', production: 'Production', free: 'Free tier' };
export const roleLabel = (role?: string | null) =>
	role ? (Object.hasOwn(ROLE_LABELS, role) ? ROLE_LABELS[role] : role) : '—';

const STATUS_LABELS: Record<string, string> = {
	'planned': 'Planned',
	'notified': 'Notice sent',
	'stage': 'Upgrading stage',
	'validating': 'Validating stage',
	'production': 'Upgrading production',
	'due': 'Due',
	'running': 'Running',
	'done': 'Done',
	'failed': 'Failed',
	'skipped': 'Skipped',
	'missed': 'Missed',
	'no-changes': 'Nothing to change',
	'up-to-date': 'Already current',
};
export const statusLabel = (status?: string | null) =>
	status ? (Object.hasOwn(STATUS_LABELS, status) ? STATUS_LABELS[status] : status) : '—';

const FINISHED_CYCLES = new Set(['done', 'skipped', 'missed']);

/** A free-tier round belongs to no organization. */
function CycleOwner({ organizationId, cycleId }: { organizationId?: string | null; cycleId: string }) {
	return (
		<span className="block">
			{organizationId ? <OrganizationRef organizationId={organizationId} /> : <span className="block">Free tier</span>}
			{!organizationId && <IdLine id={cycleId} />}
		</span>
	);
}

function SkippedTarget({ entry }: { entry: SkippedEntry }) {
	if (entry.clusterId) { return <ClusterRef organizationId={entry.organizationId} clusterId={entry.clusterId} />; }
	if (entry.count !== undefined) { return <span>{entry.count} clusters already current</span>; }
	return <span>Whole cycle</span>;
}

const skippedColumns = [
	{
		header: 'Organization',
		wrap: 'name' as const,
		cell: (entry: SkippedEntry) => <CycleOwner organizationId={entry.organizationId} cycleId={entry.cycleId} />,
	},
	{ header: 'Cluster', cell: (entry: SkippedEntry) => <SkippedTarget entry={entry} /> },
	{
		header: 'Status',
		wrap: 'name' as const,
		cell: (entry: SkippedEntry) => {
			const why = typeof entry.code === 'string' ? skipCodeLabel(entry.code) : undefined;
			return (
				<span className="block">
					{why ? `${statusLabel(entry.status)}: ${why}` : statusLabel(entry.status)}
					{typeof entry.code === 'string' && entry.code && <IdLine id={entry.code} />}
				</span>
			);
		},
	},
	{
		header: 'Reason',
		wrap: 'words' as const,
		cell: (entry: SkippedEntry) => (entry.reason ? <ReasonWithExceptions reason={entry.reason} /> : '—'),
	},
];

/**
 * The stage cluster central manager names for a row. A stage link may join two linked organizations, and the names read
 * here are one organization's, so a stage missing from them is shown by id rather than as removed.
 */
function StageCluster({ organizationId, clusterId }: { organizationId?: string | null; clusterId: string }) {
	const organization = useNamedOrganization(organizationId);
	if (organization?.clusters && !organization.clusters.has(clusterId)) {
		return (
			<span>
				<span className="font-mono text-xs whitespace-nowrap">{clusterId}</span> (in a linked organization)
			</span>
		);
	}
	return <ClusterRef organizationId={organizationId} clusterId={clusterId} inline />;
}

/** What holds a production row back, as central manager reports it; a central manager before #1280 sends nothing. */
function StageHold({ upgrade }: { upgrade: PlannedUpgrade }) {
	const { waitingOn, stageClusterId } = upgrade;
	if (!waitingOn) { return null; }
	const stage = stageClusterId && <StageCluster organizationId={upgrade.organizationId} clusterId={stageClusterId} />;
	return (
		<span className="mb-1 block">
			<span className="block font-medium">
				{waitingOn.outcome === 'held'
					? <>Held: its stage cluster {stage} failed</>
					: <>Waiting for its stage cluster {stage}</>}
			</span>
			{waitingOn.reason && <span className="block text-muted-foreground">{waitingOn.reason}</span>}
		</span>
	);
}

/**
 * Why a due row has not started. `interrupted` is the status report's reason for a row it lists as never started; the
 * plan cannot tell one from a start still to come. Without central manager's own stage for the row, the stage shown is
 * the link both clusters record, as last read, never the reason.
 */
function WaitingOn({ upgrade, now, interrupted }: { upgrade: PlannedUpgrade; now: number; interrupted?: string }) {
	const organization = useNamedOrganization(upgrade.organizationId);
	const pointer = upgrade.role === 'stage' || upgrade.stageClusterId !== undefined
		? null
		: organization?.clusters?.get(upgrade.clusterId)?.upgradeAfterClusterId ?? null;
	const stage = pointer ? organization?.clusters?.get(pointer) : undefined;
	const linkedStage = stage && stage.upgradeBeforeClusterId === upgrade.clusterId ? stage.id : null;
	const scheduled = upgrade.scheduledAt ? Date.parse(upgrade.scheduledAt) : NaN;
	const reason = interrupted !== undefined
		? `Interrupted. ${interrupted || 'It never started.'}`
		: typeof upgrade.waitReason === 'string' && upgrade.waitReason
		? upgrade.waitReason
		: Number.isNaN(scheduled)
		? 'Not tried yet.'
		: scheduled > now
		? `Not due yet: scheduled for ${formatUtc(upgrade.scheduledAt)}.`
		: 'Due now; not started yet.';
	return (
		<span className="block">
			<StageHold upgrade={upgrade} />
			<span className="block">{reason}</span>
			{upgrade.stageClusterId && !upgrade.waitingOn && (
				<span className="mt-1 block text-muted-foreground">
					Its stage cluster: <StageCluster organizationId={upgrade.organizationId} clusterId={upgrade.stageClusterId} />
				</span>
			)}
			{linkedStage && (
				<span className="mt-1 block text-muted-foreground">
					Its stage cluster, as last read:{' '}
					<ClusterRef organizationId={upgrade.organizationId} clusterId={linkedStage} />
				</span>
			)}
		</span>
	);
}

export function PlanSection({ month, onMonth, focusSkipped, onFocused }: {
	month: string;
	onMonth: (month: string) => void;
	/** Set to a month to move focus to that month's Skipped table once it shows. */
	focusSkipped: string | null;
	onFocused: () => void;
}) {
	const query = useQuery(upgradePlanQueryOptions(month));
	const { data: plan, isLoading, isError, error } = query;
	const now = useNow();
	// Central manager tells a start never made from one still to come only in the status report.
	const statusQuery = useQuery(upgradeStatusQueryOptions());
	const status = statusQuery.isError && refusedOutright(statusQuery.error) ? undefined : statusQuery.data;
	const interrupted = useMemo(
		() =>
			new Map(
				(status?.interrupted ?? []).map((row) => [
					`${row.cycleId}:${row.clusterId}`,
					typeof row.reason === 'string' ? row.reason : '',
				]),
			),
		[status],
	);
	const due =
		(plan?.cycles.flatMap((cycle) =>
			cycle.upgrades.filter((upgrade) => upgrade.status === 'due').map((upgrade) => ({ upgrade, cycle }))
		) ?? []).sort((a, b) => (a.upgrade.scheduledAt ?? '').localeCompare(b.upgrade.scheduledAt ?? ''));
	const label = formatMonth(month);

	useEffect(() => {
		const section = focusSkipped && plan?.month === focusSkipped ? document.getElementById('plan-skipped') : null;
		if (!section) { return; }
		section.querySelector<HTMLElement>('h3')?.focus();
		section.scrollIntoView?.({ block: 'start' });
		onFocused();
	});

	return (
		<section aria-labelledby="upgrade-plan-heading" className="space-y-6">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<div>
					<h2 id="upgrade-plan-heading" className="text-xl font-light">Plan for {label}</h2>
					<p className="text-sm text-muted-foreground">
						Each organization's cycle for the month, what is due, and everything left out with why. In dry run, review
						this before choosing a live mode.
					</p>
				</div>
				<div className="flex items-center gap-1">
					<Button
						variant="ghost"
						size="icon"
						aria-label="Previous month"
						onClick={() => onMonth(shiftMonth(month, -1))}
					>
						<ChevronLeftIcon />
					</Button>
					<span className="min-w-20 text-center text-sm" aria-live="polite">{label}</span>
					<Button variant="ghost" size="icon" aria-label="Next month" onClick={() => onMonth(shiftMonth(month, 1))}>
						<ChevronRightIcon />
					</Button>
				</div>
			</div>

			{isLoading
				? <Skeleton className="h-40 w-full" />
				: isError && (!plan || refusedOutright(error))
				? <AdminLoadError what="the plan" error={error} permissions={['upgrade:read']} query={query} />
				: plan && (
					<>
						{isError && <RefreshFailedNotice what="the plan" query={query} />}
						{plan.mode === 'off' && (
							<p className="text-sm text-muted-foreground">
								The mode is off, so nothing new is planned; this shows what earlier runs wrote.
							</p>
						)}
						<ReportSection
							title="Due"
							view={month}
							window={label}
							description="Only clusters whose cycle has reached its stage step, and whose upgrade has not started. A cycle before its stage step has dates but no clusters yet, so it adds nothing here."
							rows={due}
							rowKey={({ upgrade, cycle }) => `${cycle.id}:${upgrade.clusterId}`}
							empty="No upgrade is due this month."
							columns={[
								{
									header: 'Cluster',
									cell: ({ upgrade }) => (
										<ClusterRef organizationId={upgrade.organizationId} clusterId={upgrade.clusterId} />
									),
								},
								{
									header: 'Organization',
									wrap: 'name',
									cell: ({ upgrade, cycle }) => (
										<CycleOwner organizationId={upgrade.organizationId ?? cycle.organizationId} cycleId={cycle.id} />
									),
								},
								{ header: 'Role', cell: ({ upgrade }) => roleLabel(upgrade.role) },
								{ header: 'Versions', cell: ({ upgrade }) => versions(upgrade.fromVersion, upgrade.toVersion) },
								{ header: 'Scheduled', cell: ({ upgrade }) => formatUtc(upgrade.scheduledAt) },
								{
									header: 'Waiting on',
									wrap: 'words',
									cell: ({ upgrade, cycle }) => (
										<WaitingOn
											upgrade={upgrade}
											now={now}
											interrupted={interrupted.get(`${cycle.id}:${upgrade.clusterId}`)}
										/>
									),
								},
							]}
						/>
						<CyclesTable cycles={plan.cycles} window={label} month={month} now={now} />
						<ReportSection<[string, number]>
							title="Builds"
							view={month}
							window={label}
							description="How many due upgrades each pinned build would reach, most first."
							rows={Object.entries(plan.builds).sort(([, a], [, b]) => b - a)}
							rowKey={([version]) => version}
							empty="No due upgrade pins a build this month."
							columns={[
								{ header: 'Build', cell: ([version]) => version },
								{ header: 'Due upgrades', align: 'end', cell: ([, count]) => count },
							]}
						/>
						<ReportSection
							title="Slot spread"
							description="Organizations per slot as assigned now, in calendar order, so an overloaded hour stands out."
							rows={[...plan.spread].sort((a, b) =>
								a.week - b.week || a.weekday - b.weekday || a.startHourUtc - b.startHourUtc
							)}
							rowKey={(slot) => `${slot.week}:${slot.weekday}:${slot.startHourUtc}`}
							empty="No organization has a slot yet."
							columns={[
								{ header: 'Week', cell: (slot) => `Week ${slot.week}` },
								{ header: 'Day', cell: (slot) => WEEKDAYS[slot.weekday] ?? slot.weekday },
								{ header: 'Stage upgrade time', cell: (slot) => formatHourUtc(slot.startHourUtc) },
								{ header: 'Organizations', align: 'end', cell: (slot) => slot.organizations },
							]}
						/>
						<ReportSection
							id="plan-skipped"
							title="Skipped"
							view={month}
							window={label}
							description="Every cycle skipped, missed or with nothing to change, and every cluster left out, with why."
							rows={plan.skipped}
							rowKey={(entry, index) => `${entry.cycleId}:${entry.clusterId ?? entry.status}:${index}`}
							empty="Nothing was left out this month."
							columns={skippedColumns}
						/>
					</>
				)}
		</section>
	);
}

/** An off-cycle owner's result, from its rows: refused only when every row was refused. */
function cycleResult(cycle: UpgradeCycle) {
	const refused = cycle.upgrades.filter((upgrade) => upgrade.skipCode === 'refused').length;
	if (cycle.kind && refused > 0 && refused === cycle.upgrades.length) { return 'Refused'; }
	const status = statusLabel(cycle.status);
	return refused > 0 ? `${status}, ${refused} refused` : status;
}

function upgradeCounts(cycle: UpgradeCycle) {
	const counts = new Map<string, number>();
	for (const upgrade of cycle.upgrades) {
		const status = upgrade.skipCode === 'refused' ? 'refused' : statusLabel(upgrade.status).toLowerCase();
		counts.set(status, (counts.get(status) ?? 0) + 1);
	}
	return [...counts].map(([status, count]) => `${count} ${status}`).join(', ');
}

const cycleDates = (cycle: UpgradeCycle) =>
	[cycle.noticeAt, cycle.stageAt, cycle.productionAt]
		.map((value) => (value ? Date.parse(value) : NaN))
		.filter((value) => !Number.isNaN(value));

/** The next of a cycle's dates still ahead, for ordering what is in flight; the last one once all have passed. */
const nextMilestone = (dates: number[], now: number) => dates.find((value) => value >= now) ?? dates.at(-1) ?? Infinity;

/** Notice, stage and production stacked in one column, so the three dates never run together. */
function CycleDates({ cycle }: { cycle: UpgradeCycle }) {
	return (
		<dl className="grid grid-cols-[auto_auto] gap-x-3 gap-y-0.5">
			{([['Notice', cycle.noticeAt], ['Stage', cycle.stageAt], ['Production', cycle.productionAt]] as const).map((
				[label, value],
			) => (
				<Fragment key={label}>
					<dt className="text-muted-foreground">{label}</dt>
					<dd>{formatUtc(value)}</dd>
				</Fragment>
			))}
		</dl>
	);
}

const OFF_CYCLE_SHOWN = 3;

/** An emergency, catch-up or rollback, read without expanding: its clusters, their target and what came of each. */
function OffCycleSummary({ cycle }: { cycle: UpgradeCycle }) {
	const shown = cycle.upgrades.slice(0, OFF_CYCLE_SHOWN);
	return (
		<ul className="mt-1 space-y-1 text-xs" aria-label={`Clusters of this ${cycle.kind}`}>
			{shown.map((upgrade) => (
				<li key={upgrade.clusterId} className="flex flex-wrap items-baseline gap-x-2">
					<ClusterRef organizationId={upgrade.organizationId ?? cycle.organizationId} clusterId={upgrade.clusterId} />
					<span className="whitespace-nowrap">
						→ {orDash(upgrade.toVersion)}: {upgrade.skipCode === 'refused' ? 'refused' : statusLabel(upgrade.status)}
					</span>
				</li>
			))}
			{cycle.upgrades.length > OFF_CYCLE_SHOWN && (
				<li className="text-muted-foreground">and {cycle.upgrades.length - OFF_CYCLE_SHOWN} more</li>
			)}
		</ul>
	);
}

type CycleView = 'in-flight' | 'finished' | 'all';

function CyclesTable({ cycles, window, month, now }: {
	cycles: UpgradeCycle[];
	window: string;
	month: string;
	now: number;
}) {
	const [open, setOpen] = useState<string | null>(null);
	const [view, setView] = useState<CycleView>('in-flight');
	const headingId = useId();
	const dates = useMemo(() => new Map(cycles.map((cycle) => [cycle.id, cycleDates(cycle)])), [cycles]);
	const shown = useMemo(() => {
		const milestones = new Map(cycles.map((cycle) => [cycle.id, nextMilestone(dates.get(cycle.id) ?? [], now)]));
		return cycles
			.filter((cycle) => view === 'all' || (view === 'finished') === FINISHED_CYCLES.has(cycle.status))
			.sort((a, b) => milestones.get(a.id)! - milestones.get(b.id)! || a.id.localeCompare(b.id));
	}, [cycles, dates, now, view]);
	const paged = usePaged(shown, REPORT_PAGE_SIZE, `${month}:${view}`);
	const finished = cycles.filter((cycle) => FINISHED_CYCLES.has(cycle.status)).length;
	return (
		<section className="space-y-2">
			<div className="flex flex-wrap items-end justify-between gap-2">
				<h3 id={headingId} className="text-base font-medium">
					Cycles · <span className="font-normal text-muted-foreground">{window}</span>{' '}
					<span className="font-normal text-muted-foreground">({shown.length})</span>
				</h3>
				<ViewFilter<CycleView>
					label="Cycles to show"
					value={view}
					onChange={setView}
					options={[
						['in-flight', `In flight (${cycles.length - finished})`],
						['finished', `Done or skipped (${finished})`],
						['all', `All (${cycles.length})`],
					]}
				/>
			</div>
			<p className="text-sm text-muted-foreground">
				Ordered by the next date still ahead. Emergency, catch-up and rollback rows show their clusters and results.
			</p>
			{shown.length === 0
				? (
					<p className="text-sm text-muted-foreground">
						{cycles.length === 0
							? 'No cycle is planned for this month.'
							: view === 'in-flight'
							? 'Every cycle this month is done or skipped.'
							: 'No cycle this month is done or skipped yet.'}
					</p>
				)
				: (
					<>
						<ReadableTable aria-labelledby={headingId}>
							<TableHeader>
								<TableRow>
									<TableHead>Cycle</TableHead>
									<TableHead>Status</TableHead>
									<TableHead>Dates</TableHead>
									<TableHead>Selected builds</TableHead>
									<TableHead>Cluster upgrades</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{paged.visible.map((cycle) => {
									const detailId = `cycle-detail-${cycle.id}`;
									return (
										<Fragment key={cycle.id}>
											<TableRow>
												<TableCell className={columnClass({ wrap: 'name' })}>
													<WrappedText narrow>
														{cycle.organizationId
															? (
																<OrganizationRef
																	organizationId={cycle.organizationId}
																	showId={!cycle.id.includes(cycle.organizationId)}
																/>
															)
															: <span className="block">Free tier</span>}
													</WrappedText>
													<IdLine id={cycle.id} />
												</TableCell>
												<TableCell className={columnClass({})}>
													<span className="flex flex-wrap gap-1">
														{cycleResult(cycle)}
														{cycle.dryRun && <Badge variant="outline">dry run</Badge>}
														{cycle.kind && <Badge variant="secondary">{cycle.kind}</Badge>}
													</span>
													{cycle.skipReason && (
														<WrappedText>
															<span className="text-xs text-muted-foreground">{cycle.skipReason}</span>
														</WrappedText>
													)}
													{cycle.kind && <OffCycleSummary cycle={cycle} />}
												</TableCell>
												<TableCell className={columnClass({})}>
													<CycleDates cycle={cycle} />
												</TableCell>
												<TableCell className={columnClass({})}>
													{Object.entries(cycle.pins ?? {}).sort(([a], [b]) => Number(a) - Number(b)).map((
														[major, pin],
													) => <span key={major} className="block">{major}.x: {orDash(pin)}</span>)}
												</TableCell>
												<TableCell className={columnClass({})}>
													{cycle.upgrades.length === 0
														? (
															<span className="text-muted-foreground">
																{cycle.status === 'planned' || cycle.status === 'notified'
																	? 'Chosen at the stage step'
																	: 'None'}
															</span>
														)
														: (
															<Button
																variant="link"
																className="h-auto p-0"
																aria-expanded={open === cycle.id}
																aria-controls={detailId}
																aria-label={`${
																	open === cycle.id ? 'Hide' : 'Show'
																} the ${cycle.upgrades.length} cluster upgrades of ${cycle.id}`}
																onClick={() => setOpen(open === cycle.id ? null : cycle.id)}
															>
																{upgradeCounts(cycle)}
															</Button>
														)}
												</TableCell>
											</TableRow>
											{open === cycle.id && (
												<TableRow id={detailId}>
													<TableCell colSpan={5} className="whitespace-normal">
														<CycleDetail cycle={cycle} />
													</TableCell>
												</TableRow>
											)}
										</Fragment>
									);
								})}
							</TableBody>
						</ReadableTable>
						<Pager label="Cycles" paged={paged} />
					</>
				)}
		</section>
	);
}

function CycleDetail({ cycle }: { cycle: UpgradeCycle }) {
	const upgrades = [...cycle.upgrades].sort((a, b) =>
		(a.role === 'stage' ? 0 : 1) - (b.role === 'stage' ? 0 : 1) || a.clusterId.localeCompare(b.clusterId)
	);
	const paged = usePaged(upgrades, LIST_PAGE_SIZE);
	const headingId = useId();
	return (
		<div className="space-y-3 py-2 text-sm">
			<h4 id={headingId} className="font-medium">Cluster upgrades of {cycle.id}</h4>
			<ReadableTable aria-labelledby={headingId}>
				<TableHeader>
					<TableRow>
						<TableHead>Cluster</TableHead>
						<TableHead>Role</TableHead>
						<TableHead>Versions</TableHead>
						<TableHead>Status</TableHead>
						<TableHead>Scheduled</TableHead>
						<TableHead>Reason</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{paged.visible.map((upgrade) => (
						<TableRow key={upgrade.clusterId}>
							<TableCell className={columnClass({})}>
								<ClusterRef
									organizationId={upgrade.organizationId ?? cycle.organizationId}
									clusterId={upgrade.clusterId}
								/>
							</TableCell>
							<TableCell className={columnClass({})}>{roleLabel(upgrade.role)}</TableCell>
							<TableCell className={columnClass({})}>{versions(upgrade.fromVersion, upgrade.toVersion)}</TableCell>
							<TableCell className={columnClass({})}>
								{upgrade.skipCode === 'refused' ? 'Refused' : statusLabel(upgrade.status)}
							</TableCell>
							<TableCell className={columnClass({})}>{formatUtc(upgrade.scheduledAt)}</TableCell>
							<TableCell className={columnClass({ wrap: 'words' })}>
								<WrappedText>
									{upgrade.skipReason
										? <ReasonWithExceptions reason={upgrade.skipReason} />
										: orDash(upgrade.waitReason)}
								</WrappedText>
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</ReadableTable>
			<Pager label={`Cluster upgrades of ${cycle.id}`} paged={paged} />
			{(cycle.steps?.length ?? 0) > 0 && (
				<details>
					<summary className="cursor-pointer text-muted-foreground">Steps ({cycle.steps?.length})</summary>
					<ol className="mt-1 space-y-1 text-muted-foreground" aria-label={`Steps of ${cycle.id}`}>
						{cycle.steps?.map((step, index) => (
							<li key={`${step.key}:${index}`}>
								<span className="whitespace-nowrap">{formatUtc(step.at)}</span>: {orDash(step.message ?? step.key)}
							</li>
						))}
					</ol>
				</details>
			)}
		</div>
	);
}
