import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Table, TABLE_CELL_INSET, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { describeUnresolvedOrganization, resolveOrganization } from '@/features/admin/hosts';
import { formatOrgLabel } from '@/features/admin/regions/queries/getOrganizations';
import { RefreshFailed } from '@/features/admin/workflows/components/WorkflowBits';
import { statusHeader } from '@/features/cluster/scheduledScaling/scheduleText';
import { useDebounce } from '@/hooks/useDebounce';
import { AdminScaleSchedule } from '@/integrations/api/cluster/scaleSchedule';
import { cn } from '@/lib/cn';
import { errorStatus } from '@/lib/errorStatus';
import { pluralize } from '@/lib/pluralize';
import { deviceTimeZone, formatZonedDateTimeLines } from '@/lib/zonedTime';
import { describeError } from '@/react-query/queryClient';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Fragment, useMemo, useState } from 'react';
import {
	adminScaleSchedulesQueryOptions,
	byPlannedStart,
	FORECAST_KIND_LABELS,
	forecastKind,
	needsAttention,
	scheduleFailed,
	willAddHosts,
} from './adminScaleSchedules';

const NEEDS_ATTENTION = 'needs-attention';
const ADDS_HOSTS = 'adds-hosts';
const ALL = 'all';
type View = typeof NEEDS_ATTENTION | typeof ADDS_HOSTS | typeof ALL;

const VIEWS: Array<{ value: View; label: string }> = [
	{ value: NEEDS_ATTENTION, label: 'Needs attention' },
	{ value: ADDS_HOSTS, label: 'Will add hosts' },
	{ value: ALL, label: 'All schedules' },
];

const VIEW_FILTERS: Record<View, (row: AdminScaleSchedule) => boolean> = {
	[NEEDS_ATTENTION]: needsAttention,
	[ADDS_HOSTS]: willAddHosts,
	[ALL]: () => true,
};

/** The date over the time of day, neither broken inside, so the four time columns stay narrow and even. */
function Time({ value, timeZone }: { value: string | null; timeZone: string }) {
	if (!value) { return <span className="text-muted-foreground">—</span>; }
	const [date, timeOfDay] = formatZonedDateTimeLines(value, timeZone);
	return (
		<time dateTime={value} className="grid whitespace-nowrap">
			<span>{date}</span>
			<span>{timeOfDay}</span>
		</time>
	);
}

function Sizes({ row }: { row: AdminScaleSchedule }) {
	const changed = row.schedule.regions.filter((region) => region.target !== region.before);
	return (
		<ul className="grid gap-0.5">
			{(changed.length ? changed : row.schedule.regions).map((region) => (
				<li key={region.regionId} className="whitespace-nowrap">
					{region.region}: {region.before} → {region.target}
					{row.schedule.scaleDownAt ? ` → ${region.after}` : ''}
				</li>
			))}
		</ul>
	);
}

function Forecast({ row }: { row: AdminScaleSchedule }) {
	const kind = forecastKind(row);
	if (!kind) {
		return (
			<span className="text-muted-foreground">
				{row.forecast.outcome === 'fits' && !row.forecast.stale ? 'Fits on existing hosts' : '—'}
			</span>
		);
	}
	if (kind === 'problem') {
		return (
			<div className="grid min-w-42 gap-1">
				{row.forecast.stale && <Badge variant="warning">{FORECAST_KIND_LABELS['unknown-or-stale']}</Badge>}
				<Badge variant="warning" className="whitespace-normal text-left">{row.forecast.problem}</Badge>
			</div>
		);
	}
	return (
		<div className="grid min-w-42 gap-1">
			<Badge variant={kind === 'adds-hosts' ? 'outline' : 'warning'}>
				{FORECAST_KIND_LABELS[kind]}
			</Badge>
			{kind === 'adds-hosts' && (
				<ul className="grid gap-0.5">
					{row.forecast.hostsByRegion.map((region) => (
						<li key={region.regionId}>{region.region}: {pluralize(region.hosts, 'host', 'hosts')}</li>
					))}
				</ul>
			)}
		</div>
	);
}

function Status({ row }: { row: AdminScaleSchedule }) {
	return (
		<div className="grid gap-1">
			{scheduleFailed(row)
				? <Badge variant="destructive">Failed</Badge>
				: <span className="whitespace-nowrap">{statusHeader(row.schedule.status)}</span>}
			{row.schedule.attention?.kind === 'needs-replan' && (
				<span className="whitespace-nowrap text-muted-foreground">Needs a re-plan</span>
			)}
		</div>
	);
}

/** Comma-separated, a name never broken inside, in a cell wide enough that two short names share a line. */
function Regions({ row }: { row: AdminScaleSchedule }) {
	const names = (row.forecast.hostsByRegion.length
		? row.forecast.hostsByRegion
		: row.schedule.regions.filter((region) => region.target !== region.before)).map((region) => region.region);
	if (!names.length) { return <span className="text-muted-foreground">—</span>; }
	return (
		<span className="block min-w-20">
			{names.map((name, index) => (
				<Fragment key={`${index}:${name}`}>
					<span className="whitespace-nowrap">{index < names.length - 1 ? `${name},` : name}</span>
					{index < names.length - 1 && ' '}
				</Fragment>
			))}
		</span>
	);
}

/**
 * Every cluster's scheduled scale-up, for staff, read-only. The list route takes no filters, so the views, the
 * organization filter and the order are applied here, over the whole list.
 */
export function ScheduledScalingAdminIndex() {
	const [view, setView] = useState<View>(NEEDS_ATTENTION);
	const [organizationText, setOrganizationText] = useState('');
	const debouncedOrganizationText = useDebounce(organizationText, 300);
	const [timeZone] = useState(deviceTimeZone);
	const { data: list, isLoading, error } = useQuery(adminScaleSchedulesQueryOptions());
	const rows = list?.rows;
	// Refused now: what was read before is no longer this person's to see.
	const refused = !!error && [401, 403, 404].includes(errorStatus(error) ?? 0);

	// Named by the list itself, so a staff role without org:read still gets labels and a working filter.
	const organizations = useMemo(() => {
		const byId = new Map<string, { id: string; name: string }>();
		for (const row of refused ? [] : rows ?? []) {
			byId.set(row.organizationId, { id: row.organizationId, name: row.organizationName ?? '' });
		}
		return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
	}, [refused, rows]);
	const organizationPick = useMemo(
		() => resolveOrganization(debouncedOrganizationText, organizations),
		[debouncedOrganizationText, organizations],
	);
	const organizationProblem = organizationPick && !('id' in organizationPick)
		? 'ambiguous' in organizationPick
			? `${organizationPick.ambiguous} organizations are named “${debouncedOrganizationText.trim()}” — pick one from the list.`
			: describeUnresolvedOrganization(
				debouncedOrganizationText.trim(),
				!rows ? 'loading' : list?.unreadable ? 'truncated' : 'complete',
			)
		: null;

	const visible = useMemo(() => {
		const organizationId = organizationPick && 'id' in organizationPick ? organizationPick.id : undefined;
		return (rows ?? [])
			.filter((row) => !organizationId || row.organizationId === organizationId)
			.filter(VIEW_FILTERS[view])
			.sort(byPlannedStart);
	}, [organizationPick, rows, view]);

	return (
		<div>
			<h1 className="text-2xl font-light">Scheduled scaling</h1>
			<p className="mt-2 max-w-3xl text-sm text-muted-foreground">
				Every cluster's scheduled scale-up, earliest start first. Opens on the ones that need attention: failed, with a
				forecast problem or no forecast to trust, or needing a re-plan. Times are in {timeZone}.
			</p>

			<div className="mt-6 flex flex-wrap gap-2">
				<div role="group" aria-label="Show" className="flex flex-wrap gap-2">
					{VIEWS.map((option) => (
						<Button
							key={option.value}
							type="button"
							size="sm"
							variant={view === option.value ? 'default' : 'outline'}
							aria-pressed={view === option.value}
							onClick={() => setView(option.value)}
						>
							{option.label}
						</Button>
					))}
				</div>
				<Input
					value={organizationText}
					onChange={(event) => setOrganizationText(event.target.value)}
					list="admin-scale-schedule-organizations"
					placeholder="Organization id or name…"
					aria-label="Organization"
					className="w-64"
				/>
				<datalist id="admin-scale-schedule-organizations">
					{organizations.map((org) => <option key={org.id} value={formatOrgLabel(org.id, org.name || undefined)} />)}
				</datalist>
			</div>

			<div className="mt-4">
				{rows && !!error && !refused && <RefreshFailed error={error} />}
				{!refused && !!list?.unreadable && (
					<p className="mb-2 text-sm text-destructive">
						{list.unreadable === 1
							? "1 schedule couldn't be read and isn't listed."
							: `${list.unreadable} schedules couldn't be read and aren't listed.`}
					</p>
				)}
				{refused
					? (
						<p className="text-sm text-destructive">
							The schedules can't be read any more: {describeError(error).message}
						</p>
					)
					: organizationProblem
					? <p className="text-sm text-muted-foreground">{organizationProblem}</p>
					: isLoading
					? <p className="text-sm text-muted-foreground">Loading schedules…</p>
					: !rows
					? (
						<p className="text-sm text-destructive">
							Couldn't load the schedules: {error ? describeError(error).message : 'please try again.'}
						</p>
					)
					: visible.length === 0 && !(rows.length === 0 && list?.unreadable)
					? (
						<p className="text-sm text-muted-foreground">
							{list?.unreadable
								? 'None of the schedules that could be read match.'
								: view === NEEDS_ATTENTION
								? 'No schedules need attention.'
								: view === ADDS_HOSTS
								? 'No scale-up is forecast to add hosts.'
								: 'No schedules match these filters.'}
						</p>
					)
					: visible.length === 0
					? null
					: (
						<>
							<p className="mb-2 text-xs text-muted-foreground">
								{visible.length === rows.length
									? pluralize(visible.length, 'schedule', 'schedules')
									: `${visible.length} of ${pluralize(rows.length, 'schedule', 'schedules')}`}
							</p>
							<div className="overflow-x-auto">
								<Table className={cn(TABLE_CELL_INSET, '[&_td]:align-top [&_td]:whitespace-normal text-xs')}>
									<TableHeader>
										<TableRow>
											<TableHead>Organization</TableHead>
											<TableHead>Cluster</TableHead>
											<TableHead>Region</TableHead>
											<TableHead>Sizes</TableHead>
											<TableHead>Planned start</TableHead>
											<TableHead>Capacity needed by</TableHead>
											<TableHead>Scale-down</TableHead>
											<TableHead>Status</TableHead>
											<TableHead>Forecast</TableHead>
											<TableHead>Last checked</TableHead>
										</TableRow>
									</TableHeader>
									<TableBody>
										{visible.map((row) => (
											<Fragment key={`${row.clusterId}:${row.schedule.id}:${row.schedule.createdAt ?? ''}`}>
												<TableRow className={row.lastFailure ? 'border-b-0' : undefined}>
													<TableCell className="min-w-24">
														{formatOrgLabel(row.organizationId, row.organizationName ?? undefined)}
													</TableCell>
													{/* Wide enough that an id breaks once, at a hyphen; with every cell's inset, 1680 px fits no more. */}
													<TableCell className="min-w-28">
														<Link
															to={`/${row.organizationId}/${row.clusterId}/scheduled-scaling`}
															className="font-medium underline underline-offset-2"
														>
															{row.clusterName ?? row.clusterId}
														</Link>
														{row.clusterName && (
															<span className="block font-mono text-muted-foreground">{row.clusterId}</span>
														)}
													</TableCell>
													<TableCell>
														<Regions row={row} />
													</TableCell>
													<TableCell>
														<Sizes row={row} />
													</TableCell>
													<TableCell>
														<Time value={row.schedule.scaleUpStartsAt} timeZone={timeZone} />
													</TableCell>
													<TableCell>
														<Time value={row.schedule.capacityNeededBy} timeZone={timeZone} />
													</TableCell>
													<TableCell>
														{row.schedule.scaleDownAt
															? <Time value={row.schedule.scaleDownAt} timeZone={timeZone} />
															: <span className="text-muted-foreground">None</span>}
													</TableCell>
													<TableCell>
														<Status row={row} />
													</TableCell>
													<TableCell>
														<Forecast row={row} />
													</TableCell>
													<TableCell>
														{row.forecast.checkedAt
															? <Time value={row.forecast.checkedAt} timeZone={timeZone} />
															: <span className="text-muted-foreground">Never</span>}
													</TableCell>
												</TableRow>
												{/* Under its row and across the whole table, so a long reason takes a line or two, not a column's height. */}
												{row.lastFailure && (
													<TableRow>
														<TableCell colSpan={10} className="text-destructive">
															<span className="sr-only">{row.clusterName ?? row.clusterId}:</span>{' '}
															<span>Last failure: {row.lastFailure.message || 'no reason given'}</span>
														</TableCell>
													</TableRow>
												)}
											</Fragment>
										))}
									</TableBody>
								</Table>
							</div>
						</>
					)}
			</div>
		</div>
	);
}
