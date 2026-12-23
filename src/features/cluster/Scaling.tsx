import { ContactUs } from '@/components/ContactUs';
import { TextLoadingSkeleton } from '@/components/TextLoadingSkeleton';
import { Button } from '@/components/ui/button';
import { isFailed } from '@/components/ui/utils/badgeStatus';
import { getOrganizationRegionsQueryOptions } from '@/features/admin/organizationRegions/queries/getOrganizationRegions';
import { CloneProgressList } from '@/features/cluster/components/CloneProgress';
import { ClusterContentWithSubNavMenu } from '@/features/cluster/components/ClusterContentWithSubNavMenu';
import { ClusterCardAction } from '@/features/clusters/components/ClusterCardAction';
import { ClusterProgress } from '@/features/clusters/components/ClusterProgress';
import { isConversionComplete, isConversionFailed } from '@/features/clusters/lib/grantExpiry';
import { getRegionLocationsOptions } from '@/features/clusters/queries/getRegionLocationsQuery';
import {
	buildRegionLookup,
	expectedInstanceCount,
	isOrganizationRegionId,
} from '@/features/clusters/upsert/lib/regionLookup';
import { Organization } from '@/integrations/api/api.patch';
import { pollUnlessForbidden } from '@/react-query/pollUnlessForbidden';
import { useQuery } from '@tanstack/react-query';
import { Link, useParams, useRouteContext, useSearch } from '@tanstack/react-router';
import { CloudAlertIcon } from 'lucide-react';
import { useMemo } from 'react';
import { allClusterInstancesSettled } from './allInstancesRunning';
import { latestClusterWorkflowQueryOptions } from './queries/clusterWorkflow';
import { getClusterInfoQueryOptions } from './queries/getClusterInfoQuery';

const ENDED = ['SUCCEEDED', 'UNDONE', 'ABANDONED'];
const WORKFLOW_POLL_MS = 5_000;

export function Scaling() {
	const { clusterId }: { organizationId: string; clusterId: string } = useParams({ strict: false });
	// The router JSON-parses search values, but a hand-edited URL can leave `immediate`
	// as an arbitrary (truthy) string — only accept an explicit true.
	const { immediate, workflow: startedWorkflowId }: { immediate?: boolean | string; workflow?: string } = useSearch({
		strict: false,
	});
	const isImmediate = immediate === true || immediate === 'true';
	const { data: cluster, isLoading: clusterIsLoading } = useQuery(
		getClusterInfoQueryOptions(clusterId, 2_000),
	);
	const organizationId = cluster?.organizationId;
	const { data: catalog } = useQuery({ ...getRegionLocationsOptions({ organizationId }), enabled: !!organizationId });
	const hasCustomRegions = !!cluster?.plans?.some((plan) => isOrganizationRegionId(plan.regionId));
	const { data: organizationRegions } = useQuery(
		getOrganizationRegionsQueryOptions(hasCustomRegions ? organizationId : undefined),
	);
	const { organization } = useRouteContext({ strict: false }) as { organization?: Organization };
	const expectedInstances = useMemo(() => {
		if (!catalog || (hasCustomRegions && organizationRegions === undefined) || !organization) {
			return undefined;
		}
		const provider = organization.channel === 'Akamai' ? 'linode' : undefined;
		return expectedInstanceCount(cluster?.plans, buildRegionLookup(catalog, organizationRegions ?? [], provider));
	}, [catalog, hasCustomRegions, organizationRegions, organization, cluster?.plans]);
	const status = cluster?.status;
	const heldBy = cluster?.workflowId;
	const workflowOptions = latestClusterWorkflowQueryOptions(clusterId, heldBy);
	const {
		data: latest,
		isFetching: readingWorkflow,
		isError: workflowUnread,
		isFetchedAfterMount: workflowFresh,
	} = useQuery({
		...workflowOptions,
		enabled: !!cluster,
		// A workflow can start and end between two cluster reads, so the hold alone can't drive the poll.
		refetchInterval: heldBy
			? workflowOptions.refetchInterval
			: (query) =>
				pollUnlessForbidden(
					query.state.data && !ENDED.includes(query.state.data.status) ? WORKFLOW_POLL_MS : false,
				)(query),
	});
	const workflow = latest && (!startedWorkflowId || latest.id === startedWorkflowId) ? latest : undefined;
	// A cached outcome may be an earlier update's, so the first read since this page opened is waited for.
	const firstRead = readingWorkflow && !workflowFresh;
	const outcomeUnknown = !firstRead && (workflowUnread || (!!startedWorkflowId && !workflow));
	const awaitingWorkflow = !!heldBy || firstRead || (!!workflow && !ENDED.includes(workflow.status));
	// Not RUNNING alone: a trial->paid conversion reaches RUNNING before the server applies the plan,
	// and a scale-up reaches it while new members are still cloning.
	const updateIsDone = useMemo(
		() => !!cluster && !awaitingWorkflow && isConversionComplete(cluster) && allClusterInstancesSettled(cluster),
		[cluster, awaitingWorkflow],
	);

	if (clusterIsLoading || !cluster) {
		return (
			<ClusterContentWithSubNavMenu className="flex justify-center">
				<TextLoadingSkeleton />
			</ClusterContentWithSubNavMenu>
		);
	}

	// A failed conversion must not sit behind the progress copy — the server marked it, nothing was
	// charged (payment is only verified up front; blocks mint inside the plan change), and the only
	// useful next step is trying again.
	if (isConversionFailed(cluster)) {
		return (
			<ClusterContentWithSubNavMenu className="flex justify-center">
				<div className="center w-2xl flex flex-col gap-4">
					<h1 className="text-xl text-center">Your upgrade did not go through</h1>
					<p>
						The plan change could not be applied, and nothing was charged. You can try again from the plan editor, or
						contact us if this keeps happening.
					</p>
				</div>
			</ClusterContentWithSubNavMenu>
		);
	}

	// The cluster reads the same after an undone update as after a finished one, so a missing answer is not a success.
	// A cluster that is FAILED now gets its own screen below, whatever its last update's record says.
	const reportsOutcome = !heldBy && !isFailed(status);
	if (reportsOutcome && outcomeUnknown) {
		return (
			<ClusterContentWithSubNavMenu className="flex justify-center">
				<div className="center w-2xl flex flex-col gap-4 items-center">
					<CloudAlertIcon className="w-24 h-24" />
					<h1 className="text-xl text-center">We couldn't check how your update ended</h1>
					<p>
						The update is no longer running, but Studio couldn't read its result. Check the instances and the cluster's
						plans before sending it again.
					</p>
					<Link to={`/${cluster.organizationId}/${cluster.id}/instances`}>
						<Button type="button" variant="positiveOutline">View Instances</Button>
					</Link>
				</div>
			</ClusterContentWithSubNavMenu>
		);
	}

	// Staff can stop an update before or after its changes applied, and the read doesn't say which.
	if (reportsOutcome && workflow?.status === 'ABANDONED') {
		return (
			<ClusterContentWithSubNavMenu className="flex justify-center">
				<div className="center w-2xl flex flex-col gap-4 items-center">
					<CloudAlertIcon className="w-24 h-24" />
					<h1 className="text-xl text-center">Your cluster's update was stopped</h1>
					<p>
						Our team stopped this update, and some of it may already have applied. Check the instances and the cluster's
						plans, and contact us if they aren't what you expect.
					</p>
					<ContactUs />
					<Link to={`/${cluster.organizationId}/${cluster.id}/instances`}>
						<Button type="button" variant="positiveOutline">View Instances</Button>
					</Link>
				</div>
			</ClusterContentWithSubNavMenu>
		);
	}

	if (reportsOutcome && workflow?.type === 'UPDATE_HARPER_VERSION' && workflow.status === 'UNDONE') {
		return (
			<ClusterContentWithSubNavMenu className="flex justify-center">
				<div className="center w-2xl flex flex-col gap-4 items-center">
					<CloudAlertIcon className="w-24 h-24" />
					<h1 className="text-xl text-center">Your cluster's upgrade didn't finish</h1>
					<p>
						{workflow.message ? `${workflow.message} ` : ''}Some instances may still run the earlier version. You can
						run the upgrade again from Version.
					</p>
					<Link to={`/${cluster.organizationId}/${cluster.id}/edit/version`}>
						<Button type="button" variant="positiveOutline">Open Version</Button>
					</Link>
				</div>
			</ClusterContentWithSubNavMenu>
		);
	}

	if (reportsOutcome && workflow?.type === 'SCALE_CLUSTER' && workflow.status === 'UNDONE') {
		return (
			<ClusterContentWithSubNavMenu className="flex justify-center">
				<div className="center w-2xl flex flex-col gap-4 items-center">
					<CloudAlertIcon className="w-24 h-24" />
					<h1 className="text-xl text-center">Your cluster's update didn't complete</h1>
					<p>
						{workflow.message ? `${workflow.message} ` : ''}The cluster is on the plans it had, and nothing was charged.
						You can send the change again.{' '}
						<span className="text-muted-foreground">
							<ContactUs /> if this keeps happening.
						</span>
					</p>
					<Link to={`/${cluster.organizationId}/${cluster.id}/edit`}>
						<Button type="button" variant="positiveOutline">Edit Cluster</Button>
					</Link>
				</div>
			</ClusterContentWithSubNavMenu>
		);
	}

	if (heldBy && workflow?.id === heldBy && workflow.status === 'PAUSED') {
		return (
			<ClusterContentWithSubNavMenu className="flex justify-center">
				<div className="center w-2xl flex flex-col gap-4 items-center">
					<CloudAlertIcon className="w-24 h-24" />
					<h1 className="text-xl text-center">Your cluster's update has stopped</h1>
					<ClusterProgress cluster={cluster} forceProgressBarVisible={true} />
					<p>
						It needs our team to continue. The cluster can't take another change until then.{' '}
						<span className="text-muted-foreground">
							<ContactUs /> if you want more help.
						</span>
					</p>
					<Link to={`/${cluster.organizationId}/${cluster.id}/instances`}>
						<Button type="button" variant="positiveOutline">View Instances</Button>
					</Link>
				</div>
			</ClusterContentWithSubNavMenu>
		);
	}

	if (isFailed(status)) {
		return (
			<ClusterContentWithSubNavMenu className="flex justify-center">
				<div className="center w-2xl flex flex-col gap-4 items-center">
					<CloudAlertIcon className="w-24 h-24" />
					<h1 className="text-xl text-center">Your cluster's update didn't finish</h1>
					<ClusterProgress cluster={cluster} forceProgressBarVisible={true} />
					<p>
						Some of the changes may already be applied, so check the instances. The cluster can't take another update
						until it's healthy again, so get in touch and we'll help get it back into a state you can update.{' '}
						<span className="text-muted-foreground">
							We also get notified about these failures. <ContactUs /> if you want more help.
						</span>
					</p>
					<Link to={`/${cluster.organizationId}/${cluster.id}/instances`}>
						<Button type="button" variant="positiveOutline">View Instances</Button>
					</Link>
				</div>
			</ClusterContentWithSubNavMenu>
		);
	}

	if (updateIsDone) {
		return (
			<ClusterContentWithSubNavMenu className="flex justify-center">
				<div className="center w-2xl flex flex-col gap-4">
					<h1 className="text-xl text-center">All done!</h1>
					<ClusterProgress cluster={cluster} forceProgressBarVisible={true} />
					<p>Your cluster finished updating, and is ready for interaction.</p>
					<div className="text-center">
						<ClusterCardAction cluster={cluster} />
					</div>
				</div>
			</ClusterContentWithSubNavMenu>
		);
	}

	return (
		<ClusterContentWithSubNavMenu className="flex justify-center">
			<div className="center w-2xl flex flex-col gap-4">
				<h1 className="text-xl text-center">Here we go!</h1>
				<ClusterProgress cluster={cluster} forceProgressBarVisible={true} expectedInstances={expectedInstances} />
				<CloneProgressList instances={cluster.instances} />
				<p>
					{isImmediate
						? 'Your cluster is applying the latest changes immediately, without waiting to take instances out of rotation.'
						: 'Your cluster is updating with the latest changes. This includes waiting several minutes to let traffic drain safely.'}
					{' '}
					<span className="text-muted-foreground">
						We will let you know when we are ready for you to connect! In the meantime, join us on{' '}
						<a
							href="https://discord.gg/VzZuaw3Xay"
							target="_blank"
							rel="noreferrer"
							className="underline hover:text-blue-300"
						>
							Discord
						</a>! Get real-time help from our engineers, see feature drops early, and connect with others building on
						Fabric.
					</span>
				</p>
			</div>
		</ClusterContentWithSubNavMenu>
	);
}
