import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { AdminLoadError } from '@/features/admin/components/AdminLoadError';
import {
	ClusterRef,
	ExceptionRef,
	IdLine,
	OrganizationRef,
	StaffRef,
} from '@/features/admin/upgrades/components/EntityRefs';
import {
	orDash,
	RefreshFailedNotice,
	refusedOutright,
	ReportSection,
} from '@/features/admin/upgrades/components/ReportSection';
import { roleLabel, statusLabel, versions } from '@/features/admin/upgrades/overview/PlanSection';
import { failureCodeText, failureLabel } from '@/features/admin/upgrades/upgradeCodes';
import { formatMonth, formatUtc } from '@/features/admin/upgrades/upgradeFormat';
import { upgradeStatusQueryOptions } from '@/features/admin/upgrades/upgradesAdminApi';
import { useStaffPermission } from '@/hooks/useAuth';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';

const EXCEPTIONS_SHOWN = 3;

function Organization({ organizationId }: { organizationId?: string | null }) {
	return organizationId ? <OrganizationRef organizationId={organizationId} /> : <span>—</span>;
}

function Exceptions({ ids: listed }: { ids?: unknown }) {
	const ids = Array.isArray(listed) ? listed.filter((id): id is string => typeof id === 'string') : [];
	if (!ids.length) { return <>—</>; }
	return (
		<span className="flex flex-col">
			{ids.slice(0, EXCEPTIONS_SHOWN).map((id) => <ExceptionRef key={id} exceptionId={id} />)}
			{ids.length > EXCEPTIONS_SHOWN && (
				<span className="text-xs text-muted-foreground">and {ids.length - EXCEPTIONS_SHOWN} more</span>
			)}
		</span>
	);
}

function Workflow({ workflowId, status }: { workflowId?: string | null; status?: string | null }) {
	const canOpen = useStaffPermission('workflow:read');
	if (!workflowId) { return <>—</>; }
	return (
		<span className="block">
			{canOpen
				? (
					<Link
						to="/admin/workflows/$workflowId"
						params={{ workflowId }}
						className="text-primary hover:underline dark:text-white"
					>
						{status ? `Workflow ${status}` : 'Workflow'}
					</Link>
				)
				: <span>{status ? `Workflow ${status}` : 'Workflow'}</span>}
			<IdLine id={workflowId} />
		</span>
	);
}

/** What failed in words, with central manager's codes and its error under it: one column, so Finished stays in view. */
function Failure({ row, toPatch }: {
	row: { failureCode?: string | null; failedCheck?: string | null; error?: string | null };
	toPatch: boolean;
}) {
	const codes = failureCodeText(row.failureCode, row.failedCheck);
	const label = failureLabel(row.failureCode, row.failedCheck);
	return (
		<span className="block">
			<span className="block">{label ?? (codes || '—')}</span>
			{label && <IdLine id={codes} />}
			{row.error && <span className="mt-1 block text-muted-foreground">{orDash(row.error)}</span>}
			{toPatch && <Badge variant="warning" className="mt-1 block w-fit">Patch by hand</Badge>}
		</span>
	);
}

export function StatusSection({ onShowSkipped }: { onShowSkipped: (month: string) => void }) {
	const query = useQuery(upgradeStatusQueryOptions());
	const { data: status, isLoading, isError, error } = query;
	if (status === null && !isError) { return null; }
	const window = status?.months.length ? status.months.map(formatMonth).join(' and ') : undefined;
	const patchIds = new Set(status?.toPatch.map((row) => row.id));

	return (
		<section aria-labelledby="upgrade-status-heading" className="space-y-6">
			<div>
				<h2 id="upgrade-status-heading" className="text-xl font-light">Status</h2>
				<p className="text-sm text-muted-foreground">
					What needs staff now. Nothing here escalates on its own: check it each working day, patch or restart what is
					listed, and confirm or end exceptions past their review date.
				</p>
			</div>
			{isLoading
				? <Skeleton className="h-40 w-full" />
				: isError && (!status || refusedOutright(error))
				? <AdminLoadError what="the status report" error={error} permissions={['upgrade:read']} query={query} />
				: status && (
					<>
						{isError && <RefreshFailedNotice what="the status report" query={query} />}
						<ReportSection
							title="Below minimum version"
							description="Clusters running below their major's minimum, with their last upgrade and the exceptions that cover them."
							rows={status.behind}
							rowKey={(row) => row.clusterId}
							empty="Every cluster runs at least its major's minimum."
							columns={[
								{
									header: 'Cluster',
									cell: (row) => <ClusterRef organizationId={row.organizationId} clusterId={row.clusterId} />,
								},
								{
									header: 'Organization',
									wrap: 'name',
									cell: (row) => <Organization organizationId={row.organizationId} />,
								},
								{ header: 'Plan', cell: (row) => (row.kind === 'free' ? 'Free' : row.kind === 'paid' ? 'Paid' : '—') },
								{ header: 'Current version', cell: (row) => orDash(row.version) },
								{ header: 'Minimum', cell: (row) => orDash(row.minimum) },
								{
									header: 'Last upgrade',
									wrap: 'words',
									cell: (row) =>
										row.lastUpgrade
											? `${statusLabel(row.lastUpgrade.status)} (${formatMonth(row.lastUpgrade.month)})${
												row.lastUpgrade.reason ? `: ${row.lastUpgrade.reason}` : ''
											}`
											: 'None recorded',
								},
								{ header: 'Exceptions', cell: (row) => <Exceptions ids={row.exceptionIds} /> },
							]}
						/>
						<ReportSection
							title="Failed"
							window={window}
							description="Upgrades that failed for good. Those also listed under Patch by hand are marked."
							rows={status.failed}
							rowKey={(row) => row.id}
							empty="No upgrade failed."
							columns={[
								{
									header: 'Cluster',
									cell: (row) => <ClusterRef organizationId={row.organizationId} clusterId={row.clusterId} />,
								},
								{
									header: 'Organization',
									wrap: 'name',
									cell: (row) => <Organization organizationId={row.organizationId} />,
								},
								{ header: 'Versions', cell: (row) => versions(row.fromVersion, row.toVersion) },
								{
									header: 'Failure',
									wrap: 'words',
									cell: (row) => <Failure row={row} toPatch={patchIds.has(row.id)} />,
								},
								{ header: 'Finished', cell: (row) => formatUtc(row.finishedAt) },
							]}
						/>
						<ReportSection
							title="Needs intervention"
							window={window}
							description="Running for the stuck-days setting or longer, or held by a paused workflow. Each holds its cluster until staff act."
							rows={status.stuck}
							rowKey={(row) => row.id}
							empty="No upgrade is stuck."
							columns={[
								{
									header: 'Cluster',
									cell: (row) => <ClusterRef organizationId={row.organizationId} clusterId={row.clusterId} />,
								},
								{
									header: 'Organization',
									wrap: 'name',
									cell: (row) => <Organization organizationId={row.organizationId} />,
								},
								{ header: 'Versions', cell: (row) => versions(row.fromVersion, row.toVersion) },
								{ header: 'Started', cell: (row) => formatUtc(row.startedAt) },
								{
									header: 'Workflow',
									cell: (row) => <Workflow workflowId={row.workflowId} status={row.workflowStatus} />,
								},
							]}
						/>
						<ReportSection
							title="Patch by hand"
							window={window}
							description="Production held behind its stage or its failures, failed stage clusters and builds that never started. Upgrade each to its target version once a fix ships."
							rows={status.toPatch}
							rowKey={(row) => row.id}
							empty="Nothing needs patching by hand."
							columns={[
								{
									header: 'Cluster',
									cell: (row) => <ClusterRef organizationId={row.organizationId} clusterId={row.clusterId} />,
								},
								{
									header: 'Organization',
									wrap: 'name',
									cell: (row) => <Organization organizationId={row.organizationId} />,
								},
								{ header: 'Role', cell: (row) => roleLabel(row.role) },
								{ header: 'Target version', cell: (row) => orDash(row.meantFor) },
								{ header: 'Reason', wrap: 'words', cell: (row) => orDash(row.reason) },
								{ header: 'Month', cell: (row) => formatMonth(row.month) },
							]}
						/>
						<ReportSection
							title="Waiting"
							window={window}
							description="Upgrades whose start was tried and declined, with what they wait on."
							rows={status.waiting}
							rowKey={(row) => row.id}
							empty="No upgrade is waiting."
							columns={[
								{
									header: 'Cluster',
									cell: (row) => <ClusterRef organizationId={row.organizationId} clusterId={row.clusterId} />,
								},
								{
									header: 'Organization',
									wrap: 'name',
									cell: (row) => <Organization organizationId={row.organizationId} />,
								},
								{ header: 'Scheduled', cell: (row) => formatUtc(row.scheduledAt) },
								{ header: 'Waiting on', wrap: 'words', cell: (row) => orDash(row.waitReason) },
							]}
						/>
						<ReportSection
							title="Interrupted"
							window={window}
							description="Upgrades queued more than 15 minutes ago that never started. Start them again or skip them."
							rows={status.interrupted}
							rowKey={(row) => row.id}
							empty="No upgrade was interrupted."
							columns={[
								{
									header: 'Cluster',
									cell: (row) => <ClusterRef organizationId={row.organizationId} clusterId={row.clusterId} />,
								},
								{
									header: 'Organization',
									wrap: 'name',
									cell: (row) => <Organization organizationId={row.organizationId} />,
								},
								{ header: 'Scheduled', cell: (row) => formatUtc(row.scheduledAt) },
								{ header: 'Reason', wrap: 'words', cell: (row) => orDash(row.reason) },
							]}
						/>
						<SkippedCounts months={status.months} skipped={status.skipped} onShow={onShowSkipped} />
						<ReportSection
							title="Notice delivery failed"
							description="Upgrade notice emails and webhooks that gave up. Tell the organization another way."
							rows={status.deadDeliveries}
							rowKey={(row) => row.id}
							empty="Every upgrade notice was delivered or is still being tried."
							columns={[
								{
									header: 'Organization',
									wrap: 'name',
									cell: (row) => <Organization organizationId={row.organizationId} />,
								},
								{ header: 'Channel', cell: (row) => orDash(row.channel) },
								{ header: 'Event', cell: (row) => orDash(row.event) },
								{ header: 'Last error', wrap: 'words', cell: (row) => orDash(row.lastError) },
								{ header: 'Notice', cell: (row) => <IdLine id={row.notificationId} /> },
							]}
						/>
						<ReportSection
							title="Paused builds"
							description={
								<>
									No cycle pins a paused build. Unpause one on{' '}
									<Link
										to="/admin/upgrades/releases"
										search={{ state: 'paused' }}
										className="text-primary hover:underline dark:text-white"
									>
										Releases
									</Link>
									.
								</>
							}
							rows={status.paused}
							rowKey={(row) => row.version}
							empty="No build is paused."
							columns={[
								{ header: 'Build', cell: (row) => orDash(row.version) },
								{ header: 'Paused', cell: (row) => formatUtc(row.pausedAt) },
								{ header: 'By', cell: (row) => (row.pausedBy ? <StaffRef userId={row.pausedBy} /> : '—') },
								{ header: 'Reason', wrap: 'words', cell: (row) => orDash(row.pauseReason) },
							]}
						/>
						<ReportSection
							title="Lines the scheduler paused"
							description="Build lines paused after too many failures in a row."
							rows={Object.entries(status.autoPausedLines)}
							rowKey={([line]) => line}
							empty="The scheduler has paused no build line."
							columns={[
								{ header: 'Line', cell: ([line]) => line },
								{ header: 'Paused', cell: ([, entry]) => formatUtc(entry.at) },
								{ header: 'Failures counted', align: 'end', cell: ([, entry]) => orDash(entry.failures) },
							]}
						/>
					</>
				)}
		</section>
	);
}

/** The plan already lists each month's skips, so the status report counts them and links there. */
function SkippedCounts({ months, skipped, onShow }: {
	months: string[];
	skipped: Array<{ month?: string }>;
	onShow: (month: string) => void;
}) {
	return (
		<section aria-label="Skipped" className="space-y-1">
			<h3 className="text-base font-medium">Skipped</h3>
			<ul className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
				{months.map((month) => {
					const count = skipped.filter((entry) => entry.month === month).length;
					return (
						<li key={month} className="flex items-center gap-2">
							<span>{count} in {formatMonth(month)}</span>
							{count > 0 && (
								<Button variant="link" className="h-auto p-0" onClick={() => onShow(month)}>
									Show {formatMonth(month)} in the plan
								</Button>
							)}
						</li>
					);
				})}
			</ul>
		</section>
	);
}
