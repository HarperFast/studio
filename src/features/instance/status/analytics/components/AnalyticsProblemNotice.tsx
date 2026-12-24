import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import type { InstanceClientIdConfig, InstanceTypeConfig } from '@/config/instanceClientConfig';
import { useInstanceManagePermission } from '@/hooks/usePermissions';
import { errorStatus } from '@/lib/errorStatus';
import { buildAbsoluteLinkToPage } from '@/lib/urls/buildAbsoluteLinkToPage';
import { describeError } from '@/react-query/queryClient';
import { Link, useParams } from '@tanstack/react-router';
import { AlertCircleIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { type AnalyticsCapability, type AnalyticsProblem, PROBE_WINDOW_MINUTES } from '../hooks/useAnalyticsCapability';

interface NoticeProps {
	problem: AnalyticsProblem;
	capability: Pick<AnalyticsCapability, 'supported' | 'isFetching' | 'retry'>;
	instanceParams: InstanceClientIdConfig & InstanceTypeConfig;
	onOpenOverview: () => void;
}

const SETTING = <code>analytics.aggregatePeriod</code>;

/** Says why a chart tab can't show its charts, what still works, and what to do about it. */
export function AnalyticsProblemNotice({ problem, capability, instanceParams, onOpenOverview }: NoticeProps) {
	const target = instanceParams.entityType === 'cluster' ? 'cluster' : 'instance';
	const retry = (label: string) => (
		<Button
			type="button"
			variant="defaultOutline"
			size="sm"
			onClick={capability.retry}
			disabled={capability.isFetching}
		>
			{capability.isFetching ? 'Checking…' : label}
		</Button>
	);
	const overview = (
		<Button type="button" variant="defaultOutline" size="sm" onClick={onOpenOverview}>Open Overview</Button>
	);

	switch (problem.kind) {
		case 'too-old':
			return (
				<Notice title="These charts need Harper 4.6 or later">
					<p>This {target} runs Harper {problem.version}. Upgrade it to see them.</p>
				</Notice>
			);
		case 'sign-in-refused':
			return (
				<Notice title={`This ${target} refused your sign-in`} actions={retry('Retry')}>
					<p>It may have expired, or the password may have changed. Sign out, sign in again, then retry.</p>
				</Notice>
			);
		case 'role-refused':
			return (
				<Notice title="Your role can't read analytics" actions={<>{retry('Retry')}{overview}</>}>
					<p>
						Harper refused <code>get_analytics</code> for the user you're signed in as. Ask someone who manages this
						{' '}
						{target}'s roles to allow it, then retry.
					</p>
					<p>The Overview tab doesn't use analytics, so it isn't affected.</p>
				</Notice>
			);
		case 'off':
			return (
				<AnalyticsOffNotice
					aggregatePeriod={problem.aggregatePeriod}
					target={target}
					showsCharts={capability.supported}
					instanceParams={instanceParams}
					actions={<>{overview}{retry('Check again')}</>}
				/>
			);
		case 'maybe-off':
			return (
				<Notice
					title={`No analytics from the last ${PROBE_WINDOW_MINUTES} minutes`}
					role="status"
					actions={retry('Check again')}
				>
					<p>
						Harper may have just started, or analytics may be turned off. Studio couldn't read this{' '}
						{target}'s configuration to tell which.
					</p>
					<p>
						If the charts stay empty, ask someone who can open the configuration to check that {SETTING}{' '}
						is a number above 0, such as 60.
					</p>
				</Notice>
			);
		case 'check-failed':
			return (
				<Notice title="Couldn't check analytics" actions={<>{retry('Retry')}{overview}</>}>
					<p>{describeFailure(problem.error, target)}</p>
					<p>The Overview tab doesn't use analytics, so it may still work.</p>
				</Notice>
			);
	}
}

function AnalyticsOffNotice({ aggregatePeriod, target, showsCharts, instanceParams, actions }: {
	aggregatePeriod: number | undefined;
	target: 'cluster' | 'instance';
	showsCharts: boolean;
	instanceParams: InstanceClientIdConfig;
	actions: ReactNode;
}) {
	const params: { clusterId?: string; instanceId?: string; organizationId?: string } = useParams({ strict: false });
	const canOpenConfig = useInstanceManagePermission(instanceParams.entityId);
	const isCluster = target === 'cluster';

	return (
		<Notice
			title="Analytics is turned off"
			role="status"
			actions={
				<>
					{canOpenConfig && (
						<Button asChild variant="defaultOutline" size="sm">
							<Link to={buildAbsoluteLinkToPage(params, 'config')}>Open Config</Link>
						</Button>
					)}
					{actions}
				</>
			}
		>
			<p>
				{isCluster ? 'The instance that answered for this cluster' : 'This instance'} has {SETTING}{' '}
				{aggregatePeriod === undefined ? 'missing from its configuration' : <>set to {aggregatePeriod}</>}, so it
				records nothing new for these charts.{showsCharts && ' They can still show what it recorded before.'}
			</p>
			{canOpenConfig
				? (
					<p>
						To turn it on, open Config, choose Analytics, set Aggregate period to 60 (seconds) and save. Saving restarts
						{' '}
						{isCluster ? 'the instances one at a time' : 'Harper'}, and the charts start to fill in a minute or two
						later.
					</p>
				)
				: (
					<p>
						To turn it on, ask someone who can change this{' '}
						{target}'s configuration to set it to 60 (seconds) and restart Harper.
					</p>
				)}
			{isCluster && canOpenConfig && (
				<p>
					Each instance keeps its own configuration. If Config already shows 60, it read another instance: open them one
					by one from the cluster's Instances page to find the one that's off.
				</p>
			)}
			<p>The Overview tab doesn't use analytics, so it isn't affected.</p>
		</Notice>
	);
}

function describeFailure(error: Error, target: string): string {
	const status = errorStatus(error);
	if (status !== undefined && status < 500) {
		return `This ${target} answered: ${describeError(error).message}`;
	}
	// A gateway's 5xx body can be a whole HTML page, so only the status is said.
	const outcome = status === undefined ? "didn't answer" : `answered with an error (${status})`;
	return `This ${target} ${outcome}. It may be busy or restarting: try again in a moment.`;
}

function Notice({ title, role = 'alert', actions, children }: {
	title: string;
	role?: 'alert' | 'status';
	actions?: ReactNode;
	children: ReactNode;
}) {
	return (
		<Alert variant="warning" role={role} className="mb-4">
			<AlertCircleIcon />
			<AlertTitle className="line-clamp-none">{title}</AlertTitle>
			<AlertDescription className="max-w-prose gap-2">
				{children}
				{actions && <div className="mt-1 flex flex-wrap gap-2">{actions}</div>}
			</AlertDescription>
		</Alert>
	);
}
