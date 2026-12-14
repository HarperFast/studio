import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { AdminLoadError } from '@/features/admin/components/AdminLoadError';
import {
	orDash,
	RefreshFailedNotice,
	refusedOutright,
	ReportSection,
} from '@/features/admin/upgrades/components/ReportSection';
import { formatHourUtc, formatUtc, shiftMonth, WEEKDAYS } from '@/features/admin/upgrades/upgradeFormat';
import {
	currentUtcMonth,
	OverdueException,
	PlannedUpgrade,
	SkippedEntry,
	UpgradeCycle,
	upgradePlanQueryOptions,
} from '@/features/admin/upgrades/upgradesAdminApi';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';
import { Fragment, useState } from 'react';

const versions = (from?: string | null, to?: string | null) => `${orDash(from)} → ${orDash(to)}`;
const organizationOf = (organizationId?: string | null) => organizationId ?? 'Free tier';

export const skippedColumns = [
	{ header: 'Cycle', cell: (entry: SkippedEntry) => <span className="font-mono text-xs">{entry.cycleId}</span> },
	{ header: 'Organization', cell: (entry: SkippedEntry) => organizationOf(entry.organizationId) },
	{
		header: 'Cluster',
		cell: (entry: SkippedEntry) =>
			entry.clusterId ?? (entry.count !== undefined ? `${entry.count} clusters` : 'Whole cycle'),
	},
	{ header: 'Status', cell: (entry: SkippedEntry) => entry.status },
	{ header: 'Code', cell: (entry: SkippedEntry) => orDash(entry.code) },
	{ header: 'Why', cell: (entry: SkippedEntry) => orDash(entry.reason) },
];

const overdueExceptionColumns = [
	{
		header: 'Exception',
		cell: (exception: OverdueException) => <span className="font-mono text-xs">{exception.id}</span>,
	},
	{ header: 'Organization', cell: (exception: OverdueException) => exception.organizationId },
	{ header: 'Cluster', cell: (exception: OverdueException) => exception.clusterId ?? 'Every cluster' },
	{ header: 'Kind', cell: (exception: OverdueException) => exception.kind },
	{ header: 'Review was due', cell: (exception: OverdueException) => formatUtc(exception.reviewDueAt) },
];

export function PlanSection() {
	const [month, setMonth] = useState(currentUtcMonth);
	const { data: plan, isLoading, isError, error } = useQuery(upgradePlanQueryOptions(month));
	const due = plan?.cycles.flatMap((cycle) =>
		cycle.upgrades
			.filter((upgrade) => upgrade.status === 'due')
			.map((upgrade) => ({ ...upgrade, cycleId: cycle.id }))
	) ?? [];

	return (
		<section aria-labelledby="upgrade-plan-heading" className="space-y-6">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<div>
					<h2 id="upgrade-plan-heading" className="text-xl font-light">Plan</h2>
					<p className="text-sm text-muted-foreground">
						Each organization's cycle for the month, what is due, and everything left out with why. In dry run this is
						the report to review before any live mode.
					</p>
				</div>
				<div className="flex items-center gap-1">
					<Button
						variant="ghost"
						size="icon"
						aria-label="Previous month"
						onClick={() => setMonth(shiftMonth(month, -1))}
					>
						<ChevronLeftIcon />
					</Button>
					<span className="min-w-20 text-center font-mono text-sm" aria-live="polite">{month}</span>
					<Button variant="ghost" size="icon" aria-label="Next month" onClick={() => setMonth(shiftMonth(month, 1))}>
						<ChevronRightIcon />
					</Button>
				</div>
			</div>

			{isLoading
				? <Skeleton className="h-40 w-full" />
				: isError && (!plan || refusedOutright(error))
				? <AdminLoadError what="the plan" error={error} permissions={['upgrade:read']} />
				: plan && (
					<>
						{isError && <RefreshFailedNotice what="the plan" />}
						{plan.mode === 'off' && (
							<p className="text-sm text-muted-foreground">
								The mode is off, so nothing new is planned; this shows what earlier runs wrote.
							</p>
						)}
						<ReportSection<PlannedUpgrade & { cycleId: string }>
							title="Due"
							description="Upgrades planned and not started yet, with why one is waiting."
							rows={due}
							rowKey={(upgrade) => `${upgrade.cycleId}:${upgrade.clusterId}`}
							columns={[
								{ header: 'Cluster', cell: (upgrade) => upgrade.clusterId },
								{ header: 'Organization', cell: (upgrade) => organizationOf(upgrade.organizationId) },
								{ header: 'Role', cell: (upgrade) => orDash(upgrade.role) },
								{ header: 'Versions', cell: (upgrade) => versions(upgrade.fromVersion, upgrade.toVersion) },
								{ header: 'Scheduled', cell: (upgrade) => formatUtc(upgrade.scheduledAt) },
								{ header: 'Waiting on', cell: (upgrade) => orDash(upgrade.waitReason) },
							]}
						/>
						<CyclesTable cycles={plan.cycles} />
						<ReportSection<[string, number]>
							title="Builds"
							description="How many due upgrades each pinned build would reach."
							rows={Object.entries(plan.builds)}
							rowKey={([version]) => version}
							columns={[
								{ header: 'Build', cell: ([version]) => version },
								{ header: 'Clusters', cell: ([, count]) => count },
							]}
						/>
						<ReportSection
							title="Slot spread"
							description="Organizations per slot, so an overloaded hour stands out."
							rows={plan.spread}
							rowKey={(slot) => `${slot.week}:${slot.weekday}:${slot.startHourUtc}`}
							columns={[
								{ header: 'Week', cell: (slot) => slot.week },
								{ header: 'Day', cell: (slot) => WEEKDAYS[slot.weekday] ?? slot.weekday },
								{ header: 'Hour', cell: (slot) => formatHourUtc(slot.startHourUtc) },
								{ header: 'Organizations', cell: (slot) => slot.organizations },
							]}
						/>
						<ReportSection
							title="Skipped"
							description="Every cycle skipped, missed or with nothing to change, and every cluster left out, with why."
							rows={plan.skipped}
							rowKey={(entry, index) => `${entry.cycleId}:${entry.clusterId ?? entry.status}:${index}`}
							columns={skippedColumns}
						/>
						<ReportSection
							title="Exceptions past their review date"
							rows={plan.overdueExceptions}
							rowKey={(exception) => exception.id}
							columns={overdueExceptionColumns}
						/>
					</>
				)}
		</section>
	);
}

function upgradeCounts(cycle: UpgradeCycle) {
	const counts = new Map<string, number>();
	for (const upgrade of cycle.upgrades) { counts.set(upgrade.status, (counts.get(upgrade.status) ?? 0) + 1); }
	return [...counts].map(([status, count]) => `${count} ${status}`).join(', ') || 'none';
}

function CyclesTable({ cycles }: { cycles: UpgradeCycle[] }) {
	const [open, setOpen] = useState<string | null>(null);
	return (
		<section aria-labelledby="upgrade-cycles-heading" className="space-y-2">
			<h3 id="upgrade-cycles-heading" className="text-base font-medium">
				Cycles <span className="font-normal text-muted-foreground">({cycles.length})</span>
			</h3>
			{cycles.length === 0
				? <p className="text-sm text-muted-foreground">No cycle is planned for this month.</p>
				: (
					<div className="rounded-md bg-card dark:bg-black-dark">
						<Table>
							<TableHeader>
								<TableRow>
									<TableHead>Cycle</TableHead>
									<TableHead>Status</TableHead>
									<TableHead>Notice</TableHead>
									<TableHead>Stage</TableHead>
									<TableHead>Production</TableHead>
									<TableHead>Pins</TableHead>
									<TableHead>Upgrades</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{cycles.map((cycle) => (
									<Fragment key={cycle.id}>
										<TableRow>
											<TableCell className="align-top">
												<span className="block">{organizationOf(cycle.organizationId)}</span>
												<span className="block font-mono text-xs text-muted-foreground">{cycle.id}</span>
											</TableCell>
											<TableCell className="align-top">
												<span className="flex flex-wrap gap-1">
													{cycle.status}
													{cycle.dryRun && <Badge variant="outline">dry run</Badge>}
													{cycle.kind && <Badge variant="secondary">{cycle.kind}</Badge>}
												</span>
												{cycle.skipReason && (
													<span className="block text-xs text-muted-foreground">{cycle.skipReason}</span>
												)}
											</TableCell>
											<TableCell className="align-top">{formatUtc(cycle.noticeAt)}</TableCell>
											<TableCell className="align-top">{formatUtc(cycle.stageAt)}</TableCell>
											<TableCell className="align-top">{formatUtc(cycle.productionAt)}</TableCell>
											<TableCell className="align-top">
												{Object.entries(cycle.pins ?? {}).map(([major, pin]) => (
													<span key={major} className="block">{major}: {orDash(pin)}</span>
												))}
											</TableCell>
											<TableCell className="align-top">
												<Button
													variant="link"
													className="h-auto p-0"
													aria-expanded={open === cycle.id}
													onClick={() => setOpen(open === cycle.id ? null : cycle.id)}
												>
													{upgradeCounts(cycle)}
												</Button>
											</TableCell>
										</TableRow>
										{open === cycle.id && (
											<TableRow>
												<TableCell colSpan={7} className="whitespace-normal">
													<CycleDetail cycle={cycle} />
												</TableCell>
											</TableRow>
										)}
									</Fragment>
								))}
							</TableBody>
						</Table>
					</div>
				)}
		</section>
	);
}

function CycleDetail({ cycle }: { cycle: UpgradeCycle }) {
	return (
		<div className="space-y-3 py-2 text-sm">
			<ul className="space-y-1" aria-label={`Upgrades in ${cycle.id}`}>
				{cycle.upgrades.length === 0 && <li className="text-muted-foreground">No cluster upgrades.</li>}
				{cycle.upgrades.map((upgrade) => (
					<li key={upgrade.clusterId}>
						<span className="font-mono text-xs">{upgrade.clusterId}</span> ({orDash(upgrade.role)}):{' '}
						{versions(upgrade.fromVersion, upgrade.toVersion)}, {upgrade.status}
						{upgrade.scheduledAt && `, ${formatUtc(upgrade.scheduledAt)}`}
						{(upgrade.skipReason ?? upgrade.waitReason) && (
							<span className="text-muted-foreground">: {upgrade.skipReason ?? upgrade.waitReason}</span>
						)}
					</li>
				))}
			</ul>
			{(cycle.steps?.length ?? 0) > 0 && (
				<ol className="space-y-1 text-muted-foreground" aria-label={`Steps of ${cycle.id}`}>
					{cycle.steps?.map((step, index) => (
						<li key={`${step.key}:${index}`}>{formatUtc(step.at)}: {orDash(step.message ?? step.key)}</li>
					))}
				</ol>
			)}
		</div>
	);
}
