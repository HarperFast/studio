import { Skeleton } from '@/components/ui/skeleton';
import { AdminLoadError } from '@/features/admin/components/AdminLoadError';
import {
	orDash,
	RefreshFailedNotice,
	refusedOutright,
	ReportSection,
} from '@/features/admin/upgrades/components/ReportSection';
import { skippedColumns } from '@/features/admin/upgrades/overview/PlanSection';
import { formatUtc } from '@/features/admin/upgrades/upgradeFormat';
import { upgradeStatusQueryOptions } from '@/features/admin/upgrades/upgradesAdminApi';
import { useQuery } from '@tanstack/react-query';

const versions = (from?: string | null, to?: string | null) => `${orDash(from)} → ${orDash(to)}`;

export function StatusSection() {
	const { data: status, isLoading, isError, error } = useQuery(upgradeStatusQueryOptions());
	if (status === null && !isError) { return null; }

	return (
		<section aria-labelledby="upgrade-status-heading" className="space-y-6">
			<div>
				<h2 id="upgrade-status-heading" className="text-xl font-light">Status</h2>
				<p className="text-sm text-muted-foreground">
					Which clusters are behind and why, and what needs staff
					{status?.months.length ? ` (${status.months.join(' and ')})` : ''}. Escalation is not automated: this is it.
				</p>
			</div>
			{isLoading
				? <Skeleton className="h-40 w-full" />
				: isError && (!status || refusedOutright(error))
				? <AdminLoadError what="the status report" error={error} permissions={['upgrade:read']} />
				: status && (
					<>
						{isError && <RefreshFailedNotice what="the status report" />}
						<ReportSection
							title="Behind"
							description="Clusters running below their major's minimum, with their last upgrade and the exceptions covering them."
							rows={status.behind}
							rowKey={(row) => row.clusterId}
							columns={[
								{ header: 'Cluster', cell: (row) => row.clusterId },
								{ header: 'Organization', cell: (row) => orDash(row.organizationId) },
								{ header: 'Kind', cell: (row) => orDash(row.kind) },
								{ header: 'Runs', cell: (row) => row.version },
								{ header: 'Minimum', cell: (row) => row.minimum },
								{
									header: 'Last upgrade',
									cell: (row) =>
										row.lastUpgrade
											? `${orDash(row.lastUpgrade.status)} (${orDash(row.lastUpgrade.month)})${
												row.lastUpgrade.reason ? `: ${row.lastUpgrade.reason}` : ''
											}`
											: 'None',
								},
								{ header: 'Exceptions', cell: (row) => row.exceptionIds?.join(', ') || '—' },
							]}
						/>
						<ReportSection
							title="Failed"
							rows={status.failed}
							rowKey={(row) => row.id}
							columns={[
								{ header: 'Cluster', cell: (row) => row.clusterId },
								{ header: 'Versions', cell: (row) => versions(row.fromVersion, row.toVersion) },
								{
									header: 'Failure',
									cell: (row) => [row.failureCode, row.failedCheck].filter(Boolean).join(': ') || '—',
								},
								{ header: 'Error', cell: (row) => orDash(row.error) },
								{ header: 'Finished', cell: (row) => formatUtc(row.finishedAt) },
							]}
						/>
						<ReportSection
							title="Stuck"
							description="Running for the stuck-days setting or longer, or held by a paused workflow, until staff act."
							rows={status.stuck}
							rowKey={(row) => row.id}
							columns={[
								{ header: 'Cluster', cell: (row) => row.clusterId },
								{ header: 'Versions', cell: (row) => versions(row.fromVersion, row.toVersion) },
								{ header: 'Started', cell: (row) => formatUtc(row.startedAt) },
								{ header: 'Workflow', cell: (row) => `${orDash(row.workflowId)} (${orDash(row.workflowStatus)})` },
							]}
						/>
						<ReportSection
							title="To patch by hand"
							description="Production held behind its stage, failed stage clusters and builds that never started, with the build each was meant to get."
							rows={status.toPatch}
							rowKey={(row) => row.id}
							columns={[
								{ header: 'Cluster', cell: (row) => row.clusterId },
								{ header: 'Role', cell: (row) => orDash(row.role) },
								{ header: 'Meant for', cell: (row) => orDash(row.meantFor) },
								{ header: 'Why', cell: (row) => orDash(row.reason) },
								{ header: 'Month', cell: (row) => orDash(row.month) },
							]}
						/>
						<ReportSection
							title="Waiting"
							rows={status.waiting}
							rowKey={(row) => row.id}
							columns={[
								{ header: 'Cluster', cell: (row) => row.clusterId },
								{ header: 'Scheduled', cell: (row) => formatUtc(row.scheduledAt) },
								{ header: 'Waiting on', cell: (row) => orDash(row.waitReason) },
							]}
						/>
						<ReportSection
							title="Interrupted"
							description="Staff upgrades queued and never started."
							rows={status.interrupted}
							rowKey={(row) => row.id}
							columns={[
								{ header: 'Cluster', cell: (row) => row.clusterId },
								{ header: 'Scheduled', cell: (row) => formatUtc(row.scheduledAt) },
								{ header: 'Why', cell: (row) => orDash(row.reason) },
							]}
						/>
						<ReportSection
							title="Skipped this month and last"
							rows={status.skipped}
							rowKey={(entry, index) => `${entry.month}:${entry.cycleId}:${entry.clusterId ?? entry.status}:${index}`}
							columns={[{ header: 'Month', cell: (entry) => orDash(entry.month) }, ...skippedColumns]}
						/>
						<ReportSection
							title="Dead deliveries"
							description="Upgrade notice emails and webhooks that gave up."
							rows={status.deadDeliveries}
							rowKey={(row) => row.id}
							columns={[
								{ header: 'Notice', cell: (row) => <span className="font-mono text-xs">{row.notificationId}</span> },
								{ header: 'Organization', cell: (row) => orDash(row.organizationId) },
								{ header: 'Channel', cell: (row) => orDash(row.channel) },
								{ header: 'Step', cell: (row) => orDash(row.event) },
								{ header: 'Last error', cell: (row) => orDash(row.lastError) },
							]}
						/>
						<ReportSection
							title="Paused builds"
							rows={status.paused}
							rowKey={(row) => row.version}
							columns={[
								{ header: 'Build', cell: (row) => row.version },
								{ header: 'Paused', cell: (row) => `${formatUtc(row.pausedAt)} by ${orDash(row.pausedBy)}` },
								{ header: 'Why', cell: (row) => orDash(row.pauseReason) },
							]}
						/>
						<ReportSection
							title="Lines the scheduler paused"
							rows={Object.entries(status.autoPausedLines)}
							rowKey={([line]) => line}
							columns={[
								{ header: 'Line', cell: ([line]) => line },
								{ header: 'Paused', cell: ([, entry]) => formatUtc(entry.at) },
								{ header: 'Failures counted', cell: ([, entry]) => orDash(entry.failures) },
							]}
						/>
					</>
				)}
		</section>
	);
}
