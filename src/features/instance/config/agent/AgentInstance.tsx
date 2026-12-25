import { Loading } from '@/components/Loading';
import { Button } from '@/components/ui/button';
import { PromptForm } from '@/features/instance/config/agent/PromptForm';
import { SessionList } from '@/features/instance/config/agent/SessionList';
import { Note, SessionView } from '@/features/instance/config/agent/SessionView';
import { describeFabricSetSetting, fabricSetSettingFor } from '@/features/instance/config/overview/fabricManagedConfig';
import {
	AgentInstanceTarget,
	agentSessionsQueryOptions,
	AgentSetup,
	agentSetupQueryOptions,
	isNotRegistered,
	listedSessionQueryOptions,
	SESSION_PAGE,
	sharesSessionsQueryOptions,
	useIsWritingToAgent,
} from '@/integrations/api/instance/agent/agent';
import { mayBeMoving } from '@/integrations/api/instance/agent/agentSession';
import { supportsModelsWrite } from '@/integrations/api/instance/models/models';
import { buildAbsoluteLinkToPage } from '@/lib/urls/buildAbsoluteLinkToPage';
import { describeError } from '@/react-query/queryClient';
import { keepPreviousData, useQueries, useQuery } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { ArrowLeftIcon } from 'lucide-react';
import { ReactNode, useState } from 'react';

export interface OpenAgentSession {
	id: string;
	justSent: boolean;
}

/** Each read brings a whole transcript, so only the newest few sessions that move are followed. */
const MAX_FOLLOWED = 5;

/** The agent of one instance. It must be keyed by that instance. */
export function AgentInstance({
	target,
	version,
	others,
	allReachable,
	isOutOfReach,
	clustered,
	hosted,
	open,
	onOpen,
	onOpenOn,
}: {
	target: AgentInstanceTarget;
	version: string | undefined;
	others: AgentInstanceTarget[];
	allReachable: boolean;
	isOutOfReach: (entityId: string) => boolean;
	clustered: boolean;
	/** On Fabric, where some settings aren't the customer's to change and there is no config file to edit. */
	hosted: boolean;
	open: OpenAgentSession | undefined;
	onOpen: (session: OpenAgentSession | undefined) => void;
	onOpenOn?: (entityId: string, sessionId: string) => void;
}) {
	const params: { clusterId?: string; instanceId?: string; organizationId?: string } = useParams({ strict: false });
	const [limit, setLimit] = useState(SESSION_PAGE);
	const list = useQuery({ ...agentSessionsQueryOptions(target, limit), placeholderData: keepPreviousData });
	useQueries({
		queries: (list.data?.sessions ?? [])
			.filter((session) => session.id !== open?.id && mayBeMoving(session))
			.slice(0, MAX_FOLLOWED)
			.map((session) => listedSessionQueryOptions(target, session)),
	});
	const { data: setup, error: setupError } = useQuery({
		...agentSetupQueryOptions(target, version),
		enabled: list.isSuccess,
	});
	const shares = useQuery({ ...sharesSessionsQueryOptions(target), enabled: list.isSuccess && !clustered });
	const writing = useIsWritingToAgent();

	const overviewLink = (
		<Link className="underline underline-offset-2" to={buildAbsoluteLinkToPage(params, 'config')}>
			Config &gt; Overview
		</Link>
	);
	const modelsLink = supportsModelsWrite(version)
		? (
			<Link className="underline underline-offset-2" to={buildAbsoluteLinkToPage(params, 'config/ai-models')}>
				Config &gt; AI Models
			</Link>
		)
		: undefined;
	const fixedByFabric = fabricSetSettingFor('agent.enabled', { hosted, version });

	if (!list.data) {
		if (!list.error) {
			return <Loading text="Loading..." />;
		}
		return isNotRegistered(list.error)
			? (
				<Note>
					<p className="font-medium">The agent is off on {target.label}.</p>
					{fixedByFabric
						? <p>{describeFabricSetSetting(fixedByFabric)} Contact Harper support about turning it on.</p>
						: (
							<p>
								Turn on <code className="font-mono text-xs">agent.enabled</code> in{' '}
								{overviewLink}, then restart Harper, which reads it only when it starts.
							</p>
						)}
					<p className="text-muted-foreground">Harper's message: {describeError(list.error).message}</p>
				</Note>
			)
			: (
				<Note alert>
					<p>The agent's sessions could not be read from {target.label}: {describeError(list.error).message}</p>
					<Button type="button" size="sm" variant="defaultOutline" onClick={() => list.refetch()}>Try again</Button>
				</Note>
			);
	}
	if (!clustered && shares.isPending) {
		return <Loading text="Loading..." />;
	}
	const shared = clustered || shares.data !== false;
	const { sessions, full } = list.data;
	const switchedOff = setup?.switchedOff === true;
	const modelsPlace = modelsLink ?? (hosted ? undefined : (
		<>
			the <code className="font-mono text-xs">models</code> section of the config file
		</>
	));
	const needsNewerForModels = 'Setting up a model in Studio needs Harper 5.4 or later.';

	return (
		<div className="flex flex-col gap-6">
			<AgentFacts
				setup={setup}
				shared={shared}
				overviewLink={overviewLink}
				mcpLink={
					<Link className="underline underline-offset-2" to={buildAbsoluteLinkToPage(params, 'config/mcp')}>
						MCP server
					</Link>
				}
			/>

			{!!setupError && (
				<Note alert>
					<p>
						Studio couldn't read the agent's settings{setup ? ' again' : ''}, so {setup
							? 'what it says about them above may be out of date'
							: "it can't say which user the agent acts as, or which of its tools wait for approval"}
						. {describeError(setupError).message}
					</p>
				</Note>
			)}
			{switchedOff && (
				<Note>
					<p>
						The agent was switched off on {target.label}{' '}
						after Harper started, so it takes no new requests. Its sessions are still here. A restart turns it back on
						if <code className="font-mono text-xs">agent.enabled</code> is still on in the config file.
					</p>
				</Note>
			)}
			{setup?.missingModel !== undefined && (
				<Note>
					<p>
						This instance's config has no generative model named{' '}
						<code className="font-mono text-xs break-all">{setup.missingModel}</code>, which the agent uses. Unless an
						application adds one, its sessions end with an error.{' '}
						{modelsPlace ? <>Add one in {modelsPlace}.</> : needsNewerForModels}
					</p>
				</Note>
			)}
			{list.isError && (
				<Note alert>
					<p>This list may be out of date. It could not be read again: {describeError(list.error).message}</p>
				</Note>
			)}

			<div className="grid gap-6 lg:grid-cols-[18rem_minmax(0,1fr)]">
				<div className={open ? 'hidden lg:block' : undefined}>
					<SessionList
						sessions={sessions}
						shared={shared}
						openId={open?.id}
						disabled={writing}
						onOpen={(id) => onOpen({ id, justSent: false })}
						onNew={() => onOpen(undefined)}
						onMore={full ? () => setLimit(limit + SESSION_PAGE) : undefined}
					/>
				</div>
				<div className={open ? 'flex min-w-0 flex-col gap-4' : 'order-first min-w-0 lg:order-none'}>
					{open && (
						<>
							<Button
								type="button"
								size="sm"
								variant="ghost"
								className="self-start lg:hidden"
								disabled={writing}
								onClick={() => onOpen(undefined)}
							>
								<ArrowLeftIcon />
								All sessions
							</Button>
							<SessionView
								key={open.id}
								target={target}
								sessionId={open.id}
								shared={shared}
								others={others}
								allReachable={allReachable}
								isOutOfReach={isOutOfReach}
								switchedOff={switchedOff}
								justSent={open.justSent}
								modelHelp={
									<p>
										{modelsPlace
											? <>If the model is the problem, check it in {modelsPlace}.</>
											: needsNewerForModels} The agent's own settings are in {overviewLink}.
									</p>
								}
								onOpenOn={onOpenOn}
							/>
						</>
					)}
					{/* A request that wasn't sent, and why, are still here after looking at a session. */}
					<div hidden={!!open}>
						<PromptForm
							target={target}
							listed={sessions}
							switchedOff={switchedOff}
							onSent={(id) => onOpen({ id, justSent: true })}
						/>
					</div>
				</div>
			</div>
		</div>
	);
}

/** Only what Harper does, not what it should do. */
function AgentFacts({ setup, shared, overviewLink, mcpLink }: {
	setup: AgentSetup | undefined;
	shared: boolean;
	overviewLink: ReactNode;
	mcpLink: ReactNode;
}) {
	return (
		<ul className="flex list-disc flex-col gap-1 rounded-md border p-3 pl-7 text-sm text-muted-foreground">
			{setup && (
				<>
					<li>
						The agent acts as the Harper user{' '}
						<code className="font-mono text-xs break-all">{setup.user}</code>, not as you.
						{setup.user === 'hdb_agent' && " If that user doesn't exist, Harper gives the agent super user access."}
						{' '}
						The Harper operations it can use are the ones the {mcpLink}{' '}
						allows. Its file, web and debugging tools aren't limited by that user's role.
					</li>
					<li>
						{!setup.allowDestructive
							? 'Tools that Harper marks as destructive are off.'
							: setup.autoApprove
							? 'Tools that Harper marks as destructive are on, and run without asking anyone.'
							: 'Tools that Harper marks as destructive are on, and each use waits for approval here.'}{' '}
						Its other tools run without asking. Change this in {overviewLink}.
						{setup.fromFile
							&& " This is what the config file says. This version of Harper can't report a change made since it started."}
					</li>
				</>
			)}
			<li>
				Every super user can read, continue, answer or stop any session here, not only the person who started it. So can
				anyone whose role allows the agent's operations.
				{shared && ' Harper also copies sessions to the other instances of a cluster.'}
			</li>
			<li>Harper keeps sessions with everything their tools returned, and has no command to delete one.</li>
		</ul>
	);
}
