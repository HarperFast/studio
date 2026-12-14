import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { describeUnresolvedOrganization, resolveOrganization } from '@/features/admin/hosts';
import { formatOrgLabel } from '@/features/admin/regions/queries/getOrganizations';
import { RefreshFailed } from '@/features/admin/workflows/components/WorkflowBits';
import { statusHeader } from '@/features/cluster/scheduledScaling/scheduleText';
import { useDebounce } from '@/hooks/useDebounce';
import { AdminScaleSchedule } from '@/integrations/api/cluster/scaleSchedule';
import { pluralize } from '@/lib/pluralize';
import { deviceTimeZone, formatZonedDateTime } from '@/lib/zonedTime';
import { describeError } from '@/react-query/queryClient';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import {
	adminScaleSchedulesQueryOptions,
	byPlannedStart,
	FIT_KIND_LABELS,
	fitKind,
	needsAttention,
} from './adminScaleSchedules';

const NEEDS_ATTENTION = 'needs-attention';
const RUNNING = 'running';
const ALL = 'all';
type View = typeof NEEDS_ATTENTION | typeof RUNNING | typeof ALL;

const VIEWS: Array<{ value: View; label: string }> = [
	{ value: NEEDS_ATTENTION, label: 'Needs attention' },
	{ value: RUNNING, label: 'Not finished' },
	{ value: ALL, label: 'All schedules' },
];

function Time({ value, timeZone }: { value: string | null; timeZone: string }) {
	if (!value) { return <span className="text-muted-foreground">—</span>; }
	return <time dateTime={value} className="block min-w-28">{formatZonedDateTime(value, timeZone)}</time>;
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

function Fit({ row }: { row: AdminScaleSchedule }) {
	const kind = fitKind(row);
	return (
		<div className="grid min-w-44 gap-1">
			{kind
				? (
					<Badge variant={kind === 'insufficient' ? 'destructive' : 'warning'} className="whitespace-normal text-left">
						{FIT_KIND_LABELS[kind]}
					</Badge>
				)
				: <span className="text-muted-foreground">{row.fit.status === 'fits' ? 'Fits' : '—'}</span>}
			{kind === 'needs-scale-down' && row.fit.reliesOn.length > 0 && (
				<span className="text-xs">
					Relies on {row.fit.reliesOn.map((other, index) => (
						<span key={other.clusterId}>
							{index > 0 && ', '}
							{other.organizationId
								? (
									<Link
										to={`/${other.organizationId}/${other.clusterId}/scheduled-scaling`}
										className="underline"
									>
										{other.clusterName ?? other.clusterId}
									</Link>
								)
								: other.clusterName ?? other.clusterId}
						</span>
					))}
				</span>
			)}
			{row.lastFailure && (
				<span className="text-xs text-destructive">Last failure: {row.lastFailure.message || 'no reason given'}</span>
			)}
		</div>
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
	const { data: rows, isLoading, error } = useQuery(adminScaleSchedulesQueryOptions());

	// Named by the list itself, so a staff role without org:read still gets labels and a working filter.
	const organizations = useMemo(() => {
		const byId = new Map<string, { id: string; name: string }>();
		for (const row of rows ?? []) {
			byId.set(row.organizationId, { id: row.organizationId, name: row.organizationName ?? '' });
		}
		return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
	}, [rows]);
	const organizationPick = useMemo(
		() => resolveOrganization(debouncedOrganizationText, organizations),
		[debouncedOrganizationText, organizations],
	);
	const organizationProblem = organizationPick && !('id' in organizationPick)
		? 'ambiguous' in organizationPick
			? `${organizationPick.ambiguous} organizations are named “${debouncedOrganizationText.trim()}” — pick one from the list.`
			: describeUnresolvedOrganization(debouncedOrganizationText.trim(), rows ? 'complete' : 'loading')
		: null;

	const visible = useMemo(() => {
		const organizationId = organizationPick && 'id' in organizationPick ? organizationPick.id : undefined;
		return (rows ?? [])
			.filter((row) => !organizationId || row.organizationId === organizationId)
			.filter((row) =>
				view === ALL
					? true
					: view === RUNNING
					? !['done', 'cancelled'].includes(row.schedule.status)
					: needsAttention(row)
			)
			.sort(byPlannedStart);
	}, [organizationPick, rows, view]);

	return (
		<div>
			<h1 className="text-2xl font-light">Scheduled scaling</h1>
			<p className="mt-2 max-w-3xl text-sm text-muted-foreground">
				Every cluster's scheduled scale-up, earliest start first. Opens on the ones that need attention. Times are in
				{' '}
				{timeZone}.
			</p>

			<div className="mt-6 flex flex-wrap gap-2">
				<Select value={view} onValueChange={(value) => setView(value as View)}>
					<SelectTrigger className="w-48" aria-label="Show">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{VIEWS.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
					</SelectContent>
				</Select>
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
				{rows && !!error && <RefreshFailed error={error} />}
				{organizationProblem
					? <p className="text-sm text-muted-foreground">{organizationProblem}</p>
					: isLoading
					? <p className="text-sm text-muted-foreground">Loading schedules…</p>
					: !rows
					? (
						<p className="text-sm text-destructive">
							Couldn't load the schedules: {error ? describeError(error).message : 'please try again.'}
						</p>
					)
					: visible.length === 0
					? (
						<p className="text-sm text-muted-foreground">
							{view === NEEDS_ATTENTION ? 'No schedules need attention.' : 'No schedules match these filters.'}
						</p>
					)
					: (
						<>
							<p className="mb-2 text-xs text-muted-foreground">
								{visible.length === rows.length
									? pluralize(visible.length, 'schedule', 'schedules')
									: `${visible.length} of ${pluralize(rows.length, 'schedule', 'schedules')}`}
							</p>
							<div className="overflow-x-auto">
								<Table className="[&_td]:px-3 [&_td]:py-2 [&_td]:align-top [&_td]:whitespace-normal [&_th]:px-3 text-xs">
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
											<TableHead>Fit</TableHead>
											<TableHead>Last checked</TableHead>
										</TableRow>
									</TableHeader>
									<TableBody>
										{visible.map((row) => (
											<TableRow key={`${row.clusterId}:${row.schedule.id}`}>
												<TableCell>{formatOrgLabel(row.organizationId, row.organizationName ?? undefined)}</TableCell>
												<TableCell className="min-w-36">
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
												<TableCell>{row.fit.region ?? '—'}</TableCell>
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
													<span className="whitespace-nowrap">{statusHeader(row.schedule.status)}</span>
													{row.schedule.attention && (
														<span className="block text-muted-foreground">{row.schedule.attention.kind}</span>
													)}
												</TableCell>
												<TableCell>
													<Fit row={row} />
												</TableCell>
												<TableCell>
													{row.fit.checkedAt
														? <Time value={row.fit.checkedAt} timeZone={timeZone} />
														: <span className="text-muted-foreground">Never</span>}
												</TableCell>
											</TableRow>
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
