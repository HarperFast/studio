import { Loading } from '@/components/Loading';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { isLocalStudio } from '@/config/constants';
import { useInstanceClientIdParams } from '@/config/useInstanceClient';
import { getClusterInfoQueryOptions } from '@/features/cluster/queries/getClusterInfoQuery';
import { AgentInstance, OpenAgentSession } from '@/features/instance/config/agent/AgentInstance';
import {
	AgentMember,
	agentMembers,
	anyMemberSupportsAgent,
	instanceLabel,
	isOutOfReach,
	liveInstances,
} from '@/features/instance/config/agent/agentMembers';
import { PageNotice } from '@/features/instance/config/PageNotice';
import { useInstanceAuth } from '@/hooks/useAuth';
import { useInstanceManagePermission, useOrganizationClusterInstancePermissions } from '@/hooks/usePermissions';
import { useRefreshClick } from '@/hooks/useRefreshClick';
import type { Cluster } from '@/integrations/api/api.patch';
import { clusterIsSelfManaged } from '@/integrations/api/clusterIsSelfManaged';
import { AGENT_MIN_VERSION, supportsAgent, useIsWritingToAgent } from '@/integrations/api/instance/agent/agent';
import { getRegistrationInfoQueryOptions } from '@/integrations/api/instance/status/getRegistrationInfo';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { RefreshCwIcon } from 'lucide-react';
import { useId, useMemo, useState } from 'react';

const AGENT_QUERIES: ReadonlySet<unknown> = new Set([
	'list_agent_sessions',
	'get_agent_session',
	'agent_runs_session',
	'agent_setup',
	'cluster_status',
]);

export function ConfigAgentIndex() {
	const { entityId } = useInstanceClientIdParams();
	// The router keeps this page mounted across a switch to another cluster or instance.
	return (
		// Datadog names a click after the clicked text, which here is what someone asked, or what the agent read.
		<div data-dd-action-name="Agent page">
			<AgentPage key={entityId} />
		</div>
	);
}

function AgentPage() {
	const instanceParams = useInstanceClientIdParams();
	const { clusterId, instanceId }: { clusterId?: string; instanceId?: string } = useParams({ strict: false });
	const canManage = useInstanceManagePermission();
	const { user } = useInstanceAuth(instanceParams.entityId);
	const queryClient = useQueryClient();
	// A cluster's own address reaches whichever instance answers, so from its page one is chosen and reached directly.
	const onClusterPage = !isLocalStudio && instanceId === undefined;
	const { data: registrationInfo, isError: isVersionError, refetch: readVersion } = useQuery({
		...getRegistrationInfoQueryOptions(instanceParams),
		enabled: canManage && !onClusterPage,
	});
	const { data: cluster, isError: isClusterError, refetch: readCluster } = useQuery(
		getClusterInfoQueryOptions(!isLocalStudio && clusterId),
	);
	const onRefreshClick = useRefreshClick(() =>
		Promise.all([
			queryClient.invalidateQueries({ predicate: ({ queryKey }) => AGENT_QUERIES.has(queryKey[1]) }),
			canManage && !onClusterPage && readVersion({ throwOnError: true }),
			!isLocalStudio && clusterId && readCluster({ throwOnError: true }),
		])
	);

	const version = registrationInfo?.version || undefined;

	if (!canManage) {
		// No user yet means auth is still resolving, and a super user would otherwise see the denial flash.
		return user
			? <PageNotice>Studio shows the agent to super users only.</PageNotice>
			: <Loading text="Loading..." />;
	}

	let content;
	if (onClusterPage) {
		content = isClusterError && !cluster
			? <PageNotice>This cluster's instances could not be listed, so its agent is not shown.</PageNotice>
			: cluster
			? <ClusterAgent cluster={cluster} />
			: <Loading text="Loading..." />;
	} else if (version === undefined) {
		content = isVersionError || registrationInfo
			? <PageNotice>This Harper's version could not be read, so its agent is not shown.</PageNotice>
			: <Loading text="Loading..." />;
	} else if (!supportsAgent(version)) {
		content = (
			<PageNotice>The agent needs Harper {AGENT_MIN_VERSION} or later. This instance runs {version}.</PageNotice>
		);
	} else {
		content = <OwnAgent cluster={isLocalStudio ? undefined : cluster} instanceId={instanceId} version={version} />;
	}

	return (
		<div className="flex flex-col gap-6 px-4 md:px-0">
			<div className="flex flex-wrap items-start justify-between gap-2">
				<div className="max-w-2xl space-y-1">
					<h2 className="text-lg font-semibold">Agent</h2>
					<p className="text-sm text-muted-foreground">
						Ask Harper's built-in agent about an instance, or to do work on it. It uses the instance's own generative
						model, which may cost money with each request.
					</p>
				</div>
				<Button variant="defaultOutline" aria-label="Refresh" onClick={onRefreshClick}>
					<RefreshCwIcon />
					<span className="hidden lg:inline-block">Refresh</span>
				</Button>
			</div>
			{content}
		</div>
	);
}

function OwnAgent({ cluster, instanceId, version }: {
	cluster: Cluster | undefined;
	instanceId: string | undefined;
	version: string;
}) {
	const instanceParams = useInstanceClientIdParams();
	const instances = liveInstances(cluster?.instances);
	const self = instances.find(({ id }) => id === instanceId);
	const label = self ? instanceLabel(self) : instanceId ?? 'this instance';
	const target = useMemo(() => ({ ...instanceParams, label }), [instanceParams, label]);
	const { update: canUpdateCluster } = useOrganizationClusterInstancePermissions();
	const hosted = !isLocalStudio && !clusterIsSelfManaged(cluster);
	const members = useMemo(() => hosted ? agentMembers(cluster?.instances) : [], [hosted, cluster]);
	const siblings = useMemo(
		() => canUpdateCluster ? members.filter(({ id }) => id !== instanceId) : [],
		[members, canUpdateCluster, instanceId],
	);
	const others = useMemo(() => reachable(siblings), [siblings]);
	const [open, setOpen] = useState<OpenAgentSession>();
	return (
		<AgentInstance
			target={target}
			version={version}
			others={others}
			allReachable={others.length === siblings.length}
			isOutOfReach={(id) => isOutOfReach(members, id)}
			clustered={instances.length > 1}
			hosted={hosted}
			open={open}
			onOpen={setOpen}
		/>
	);
}

function reachable(members: AgentMember[]) {
	return members.filter(({ unavailable }) => !unavailable).map(({ target }) => target);
}

function ClusterAgent({ cluster }: { cluster: Cluster }) {
	const { update: canUpdateCluster } = useOrganizationClusterInstancePermissions();
	const members = useMemo(() => agentMembers(cluster.instances), [cluster.instances]);
	if (clusterIsSelfManaged(cluster)) {
		return (
			<PageNotice>
				Studio can reach one instance of a self-hosted cluster only from that instance's own page. Open an instance from
				this cluster's Instances list, then Config, then Agent.
			</PageNotice>
		);
	}
	if (!canUpdateCluster) {
		return (
			<PageNotice>
				Studio reaches each instance through Fabric, which needs permission to update this cluster. Ask an organization
				admin for it.
			</PageNotice>
		);
	}
	if (members.length === 0) {
		return <PageNotice>This cluster has no instances yet.</PageNotice>;
	}
	return anyMemberSupportsAgent(cluster.instances) || members.some(({ version }) => version === undefined)
		? <MemberAgent members={members} />
		: (
			<PageNotice>
				The agent needs Harper {AGENT_MIN_VERSION} or later. None of this cluster's instances runs it yet.
			</PageNotice>
		);
}

function MemberAgent({ members }: { members: AgentMember[] }) {
	const selectId = useId();
	const writing = useIsWritingToAgent();
	const firstChoice = members.find(({ unavailable }) => !unavailable) ?? members[0];
	const [{ id: chosenId, open }, setView] = useState<{ id: string; open?: OpenAgentSession }>({ id: firstChoice.id });
	const chosen = members.find(({ id }) => id === chosenId);
	const others = useMemo(
		() => reachable(members.filter(({ id }) => id !== chosenId)),
		[members, chosenId],
	);

	return (
		<>
			<div className="flex flex-col gap-1">
				<div className="flex flex-wrap items-center gap-2">
					<Label htmlFor={selectId}>Instance</Label>
					<select
						id={selectId}
						className="h-10 max-w-full rounded-md border border-input bg-card px-3 text-sm"
						value={chosen ? chosenId : ''}
						disabled={writing}
						onChange={(event) => setView({ id: event.target.value })}
					>
						{!chosen && <option value="" disabled>Choose an instance</option>}
						{members.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
					</select>
				</div>
				<p className="text-sm text-muted-foreground">Everything on this page is sent to this instance only.</p>
			</div>
			{!chosen
				? <PageNotice>The instance you chose is no longer in this cluster. Choose another one.</PageNotice>
				: chosen.unavailable
				? <PageNotice>{chosen.unavailable}</PageNotice>
				: (
					<AgentInstance
						key={chosen.id}
						target={chosen.target}
						version={chosen.version}
						others={others}
						allReachable={others.length === members.length - 1}
						isOutOfReach={(id) => isOutOfReach(members, id)}
						clustered={members.length > 1}
						hosted
						open={open}
						onOpen={(session) => setView({ id: chosen.id, open: session })}
						onOpenOn={(entityId, sessionId) => setView({ id: entityId, open: { id: sessionId, justSent: false } })}
					/>
				)}
		</>
	);
}
