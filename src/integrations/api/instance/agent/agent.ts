import { InstanceClientConfig, InstanceClientIdConfig } from '@/config/instanceClientConfig';
import { isRecord, readModelsBlock } from '@/integrations/api/instance/models/models';
import { isUnansweredWrite, UnconfirmedWriteError } from '@/integrations/api/unansweredWrite';
import { errorStatus } from '@/lib/errorStatus';
import { errorText } from '@/lib/errorText';
import { wasAReleasedBeforeB } from '@/lib/string/wasAReleasedBeforeB';
import { pollUnlessForbidden, retryUnlessRejected } from '@/react-query/pollUnlessForbidden';
import {
	QueryClient,
	queryOptions,
	skipToken,
	useIsMutating,
	useMutation,
	useQueryClient,
} from '@tanstack/react-query';
import {
	AgentApproval,
	AgentSession,
	AgentSessionSummary,
	countHandoffs,
	firstRequest,
	isActive,
	isStalled,
	newestFirst,
	nextFollowUp,
	readAgentSession,
	sameAction,
	summarizeAgentSession,
} from './agentSession';

export const AGENT_MIN_VERSION = '5.2.0';
/** The first tag with `get_agent_config`; 5.4.0-alpha.1 and alpha.2 were cut before it. */
const AGENT_CONFIG_MIN_VERSION = '5.4.0-beta.1';

export function supportsAgent(version: string | undefined): boolean {
	return !!version && wasAReleasedBeforeB(AGENT_MIN_VERSION, version);
}

export function supportsAgentConfig(version: string | undefined): boolean {
	return !!version && wasAReleasedBeforeB(AGENT_CONFIG_MIN_VERSION, version);
}

const RUNNING_POLL_MS = 2_000;
const WAITING_POLL_MS = 5_000;
const LIST_POLL_MS = 15_000;
export const SESSION_PAGE = 100;

/**
 * The instance a session was seen to run on, which Harper's record doesn't say. Kept in memory only. `handoffs`: what
 * `countHandoffs` gave then. Once it gives more, someone may have continued the session on another instance.
 */
export interface AgentSessionPlace {
	entityId: string;
	label: string;
	handoffs: number;
}

/** One instance, reached at its own address and named, so an answer can only go where its question came from. */
export interface AgentInstanceTarget extends InstanceClientIdConfig {
	label: string;
}

const PLACE = 'agent_session_place';

export function agentSessionPlaceQueryOptions(sessionId: string) {
	return queryOptions<AgentSessionPlace>({
		queryKey: [PLACE, sessionId],
		queryFn: skipToken,
		staleTime: Infinity,
		gcTime: Infinity,
	});
}

function rememberPlace(
	queryClient: QueryClient,
	sessionId: string,
	{ entityId, label }: AgentInstanceTarget,
	handoffs: number,
) {
	queryClient.setQueryDefaults([PLACE], { gcTime: Infinity });
	queryClient.setQueryData(agentSessionPlaceQueryOptions(sessionId).queryKey, { entityId, label, handoffs });
}

export function agentSessionsQueryKey(entityId: string) {
	return [entityId, 'list_agent_sessions'] as const;
}

export function agentSessionQueryKey(entityId: string, sessionId: string) {
	return [entityId, 'get_agent_session', sessionId] as const;
}

const NOT_REGISTERED = /^Operation '\w+' not found$/;

/** With the agent off at startup Harper registers none of its operations (harper `agent/agent.ts`). */
export function isNotRegistered(error: unknown): boolean {
	const response = (error as { response?: { status?: unknown; data?: { error?: unknown } } } | null)?.response;
	return response?.status === 400 && NOT_REGISTERED.test(errorText(response.data?.error) ?? '');
}

/** `quietErrors`, though the page shows each failure: Datadog collects `console.error`, and none of this may reach it. */
const SESSION_READ_META = { isAnswer: isNotRegistered, quietErrors: true };

async function fetchSessions({ instanceClient }: InstanceClientConfig, limit: number): Promise<AgentSession[]> {
	const { data } = await instanceClient.post<{ sessions?: unknown }>('/', { operation: 'list_agent_sessions', limit });
	return (Array.isArray(data?.sessions) ? data.sessions : [])
		.map(readAgentSession)
		.filter((session) => session !== undefined);
}

async function fetchSession({ instanceClient }: InstanceClientConfig, sessionId: string): Promise<AgentSession> {
	const { data } = await instanceClient.post<unknown>('/', { operation: 'get_agent_session', session_id: sessionId });
	const session = readAgentSession(data);
	if (session?.id !== sessionId) {
		throw new Error("Harper's answer wasn't a session Studio can read.");
	}
	return session;
}

export interface AgentSessionList {
	sessions: AgentSessionSummary[];
	/** Harper returned as many as it was asked for, so there may be more. */
	full: boolean;
}

/** The open session is read more often than the list, which would otherwise show an older status beside it. */
function updateListed(client: QueryClient, entityId: string, read: AgentSessionSummary) {
	for (
		const [queryKey, list] of client.getQueriesData<AgentSessionList>({ queryKey: agentSessionsQueryKey(entityId) })
	) {
		if (list) {
			const sessions = list.sessions.map((session) =>
				session.id === read.id && (session.updatedAt ?? 0) <= (read.updatedAt ?? 0) ? read : session
			);
			client.setQueryData<AgentSessionList>(queryKey, { ...list, sessions: newestFirst(sessions) }, {
				// The other sessions are as old as they were, and the list's next read is timed from this.
				updatedAt: client.getQueryState(queryKey)?.dataUpdatedAt,
			});
		}
	}
}

/** `openId`: the open session, whose own reads keep its entry here current (`updateListed`). */
export function agentSessionsQueryOptions(target: AgentInstanceTarget, limit: number, openId?: string) {
	return queryOptions({
		queryKey: [...agentSessionsQueryKey(target.entityId), limit] as const,
		queryFn: async ({ client }): Promise<AgentSessionList> => {
			const sessions = await fetchSessions(target, limit);
			for (const session of sessions) {
				if (session.runInFlight) {
					rememberPlace(client, session.id, target, countHandoffs(session));
				}
			}
			return { sessions: newestFirst(sessions.map(summarizeAgentSession)), full: sessions.length >= limit };
		},
		// Every session in the answer carries its whole transcript, so this is slower than the open session's.
		refetchInterval: (query) => {
			const { data, dataUpdatedAt, errorUpdatedAt } = query.state;
			const moving = data?.sessions.some((session) =>
				session.id !== openId && isActive(session) && !isStalled(session, dataUpdatedAt)
			);
			const quiet = Date.now() - Math.max(dataUpdatedAt, errorUpdatedAt);
			return pollUnlessForbidden(moving === true && Math.max(LIST_POLL_MS - quiet, 1_000))(query);
		},
		retry: retryUnlessRejected(),
		meta: SESSION_READ_META,
	});
}

/** How long to look for a follow-up's run once it is due, since Harper's clock may be behind this one. */
const FOLLOW_UP_GRACE_MS = 30_000;

function sessionPollInterval(session: AgentSession | undefined): number | false {
	if (!session) {
		return false;
	}
	const now = Date.now();
	if (isActive(session)) {
		return now - (session.updatedAt ?? 0) < 60_000 ? RUNNING_POLL_MS : WAITING_POLL_MS;
	}
	if (session.status === 'awaiting_approval') {
		return WAITING_POLL_MS;
	}
	const followUp = nextFollowUp(session, now - FOLLOW_UP_GRACE_MS);
	return followUp !== undefined && Math.max(followUp - now, WAITING_POLL_MS);
}

/** `startingUntil`: a run just asked for, which the record may not show yet, is followed until then. */
export function agentSessionQueryOptions(target: AgentInstanceTarget, sessionId: string, startingUntil = 0) {
	return queryOptions({
		queryKey: agentSessionQueryKey(target.entityId, sessionId),
		queryFn: async ({ client }) => {
			const session = await fetchSession(target, sessionId);
			if (session.runInFlight) {
				rememberPlace(client, sessionId, target, countHandoffs(session));
			}
			updateListed(client, target.entityId, summarizeAgentSession(session));
			return session;
		},
		refetchInterval: (query) => {
			const interval = sessionPollInterval(query.state.data);
			return pollUnlessForbidden(interval || (Date.now() < startingUntil && RUNNING_POLL_MS))(query);
		},
		retry: (failureCount, error) => errorStatus(error) !== 404 && retryUnlessRejected()(failureCount, error),
		meta: SESSION_READ_META,
	});
}

export interface AgentSetup {
	/** Switched off since Harper started, which leaves its operations answering. Only 5.4 and later can say. */
	switchedOff: boolean;
	user: string;
	allowDestructive: boolean;
	autoApprove: boolean;
	/** The generative model the agent asks for, when the config file has no entry by that name. */
	missingModel?: string;
	/** Read from the config file, so a `set_agent_config` since Harper started isn't in it. */
	fromFile: boolean;
}

const DEFAULT_AGENT_USER = 'hdb_agent';
/** Harper uses the generative model of this name when the agent names none (harper `resources/models/Models.ts`). */
const DEFAULT_MODEL = 'default';

function readAgentSetup(live: unknown, configuration: unknown): AgentSetup {
	const stored = isRecord(configuration) ? configuration.agent : undefined;
	const settings = isRecord(live) ? live : isRecord(stored) ? stored : {};
	const model = typeof settings.model === 'string' && settings.model ? settings.model : DEFAULT_MODEL;
	const generative = readModelsBlock(configuration)?.generative;
	return {
		switchedOff: isRecord(live) && live.enabled !== true,
		user: typeof settings.user === 'string' && settings.user ? settings.user : DEFAULT_AGENT_USER,
		allowDestructive: settings.allowDestructive === true,
		autoApprove: settings.autoApprove === true,
		missingModel: isRecord(generative) && Object.hasOwn(generative, model) ? undefined : model,
		fromFile: !isRecord(live),
	};
}

/**
 * How this instance's agent is set up. Before 5.4 only the config file can say. Only these answers are kept: the file
 * also holds the model providers' keys.
 */
export function agentSetupQueryOptions({ entityId, instanceClient }: InstanceClientIdConfig, version?: string) {
	const reportsConfig = supportsAgentConfig(version);
	return queryOptions({
		queryKey: [entityId, 'agent_setup', reportsConfig] as const,
		queryFn: async () => {
			const [{ data: configuration }, live] = await Promise.all([
				instanceClient.post<unknown>('/', { operation: 'get_configuration' }),
				reportsConfig ? instanceClient.post<unknown>('/', { operation: 'get_agent_config' }) : undefined,
			]);
			return readAgentSetup(live?.data, configuration);
		},
		retry: retryUnlessRejected(),
		meta: { isAnswer: isNotRegistered, quietErrors: true },
	});
}

/**
 * Whether Harper copies this instance's sessions to others: `hdb_agent_session` is in the `system` database and isn't
 * on `NON_REPLICATING_SYSTEM_TABLES` (harper `resources/databases.ts`). Open-source Harper has no `cluster_status`.
 */
export function sharesSessionsQueryOptions({ entityId, instanceClient }: InstanceClientIdConfig) {
	return queryOptions({
		queryKey: [entityId, 'cluster_status', 'shares_system'] as const,
		staleTime: 60_000,
		queryFn: async () => {
			try {
				const { data } = await instanceClient.post<unknown>('/', { operation: 'cluster_status' });
				const connections = isRecord(data) && Array.isArray(data.connections) ? data.connections : [];
				return connections.some((connection) =>
					isRecord(connection) && Array.isArray(connection.database_sockets)
					&& connection.database_sockets.some((socket) => isRecord(socket) && socket.database === 'system')
				);
			} catch (error) {
				if (isNotRegistered(error)) {
					return false;
				}
				throw error;
			}
		},
		retry: retryUnlessRejected(),
		meta: { quietErrors: true },
	});
}

const AGENT_WRITE = ['agent_write'];

/** While one is in flight its form must stay on screen: it holds what was sent, and what to say if no answer comes. */
export function useIsWritingToAgent(): boolean {
	return useIsMutating({ mutationKey: AGENT_WRITE }) > 0;
}

function useAgentWrite<
	Variables extends { target: AgentInstanceTarget; sessionId?: string; session?: AgentSession },
	Result,
>(
	mutationFn: (variables: Variables) => Promise<Result>,
	ranHere?: (result: Result, variables: Variables) => { sessionId: string; handoffs: number } | undefined,
) {
	const queryClient = useQueryClient();
	return useMutation({
		mutationKey: AGENT_WRITE,
		mutationFn,
		// Each form shows its own failure beside what was typed or asked.
		meta: { skipGlobalErrorToast: true },
		onSuccess: (result, variables) => {
			const ran = ranHere?.(result, variables);
			if (ran) {
				rememberPlace(queryClient, ran.sessionId, variables.target, ran.handoffs);
			}
		},
		onSettled: (_result, _error, { target, session, sessionId = session?.id }) => {
			if (sessionId) {
				void queryClient.invalidateQueries({ queryKey: agentSessionQueryKey(target.entityId, sessionId) });
			}
			void queryClient.invalidateQueries({ queryKey: agentSessionsQueryKey(target.entityId) });
		},
	});
}

interface SendPrompt {
	target: AgentInstanceTarget;
	message: string;
	/** The session to continue, as last read. Without one, this starts a session. */
	session?: AgentSession;
	/** The sessions already there, so a new one can be told apart. */
	listed?: AgentSessionSummary[];
}

/** Harper saved the request without running it, so sending it again would repeat it in the session. */
export class PromptNotRunError extends Error {}

function wasSavedNotRun(error: unknown): boolean {
	const response = (error as { response?: { status?: unknown; data?: { retryable?: unknown } } } | null)?.response;
	return response?.status === 409 && response.data?.retryable === false;
}

/** Never sent again by itself: an unanswered prompt may be running. The session is read instead, to find it there. */
async function sendPrompt({ target, message, session, listed }: SendPrompt): Promise<string> {
	const sent = message.trim();
	try {
		const { data } = await target.instanceClient.post<{ session_id?: unknown }>('/', {
			operation: 'agent_prompt',
			message: sent,
			...(session ? { session_id: session.id } : {}),
		});
		if (typeof data?.session_id !== 'string') {
			throw new UnconfirmedWriteError('Harper accepted the request without naming its session.');
		}
		return data.session_id;
	} catch (error) {
		if (wasSavedNotRun(error)) {
			throw new PromptNotRunError(
				"The session was stopped as your request arrived. Harper added the request to it, but didn't run it. Send another to go on.",
				{ cause: error },
			);
		}
		const arrived = isUnansweredWrite(error)
			? await findPrompt(target, sent, session, listed).catch(() => undefined)
			: undefined;
		if (arrived) {
			return arrived;
		}
		throw error;
	}
}

async function findPrompt(
	target: AgentInstanceTarget,
	sent: string,
	session: AgentSession | undefined,
	listed: AgentSessionSummary[] | undefined,
): Promise<string | undefined> {
	if (session) {
		const { messages } = await fetchSession(target, session.id);
		return messages.slice(session.messages.length).some(({ role, content }) => role === 'user' && content === sent)
			? session.id
			: undefined;
	}
	if (!listed) {
		return undefined;
	}
	// The list was one page of them, so an older session may be missing from it.
	const newest = Math.max(0, ...listed.map(({ createdAt = 0 }) => createdAt));
	const started = (await fetchSessions(target, SESSION_PAGE)).filter((candidate) =>
		(candidate.createdAt ?? 0) > newest && !listed.some(({ id }) => id === candidate.id)
		&& firstRequest(candidate) === sent
	);
	return started.length === 1 ? started[0].id : undefined;
}

export function useSendAgentPrompt() {
	return useAgentWrite(
		sendPrompt,
		(sessionId, { session }) => ({ sessionId, handoffs: session ? countHandoffs(session) + 1 : 1 }),
	);
}

/** An answer Studio didn't send. */
export class ApprovalNotSentError extends Error {}

/**
 * Answers one waiting action. Harper checks only that the approval is open, not the session's status or what the person
 * saw (harper `agent/session.ts` `resolveApproval`), so the session is read again first and an answer to anything but
 * the action shown isn't sent.
 */
async function answerApproval({ target, sessionId, approval, approved }: {
	target: AgentInstanceTarget;
	sessionId: string;
	approval: AgentApproval;
	approved: boolean;
}): Promise<number | undefined> {
	const session = await fetchSession(target, sessionId).catch((error: unknown) => {
		throw new ApprovalNotSentError("Your answer wasn't sent, because Studio couldn't read the session again first.", {
			cause: error,
		});
	});
	const waiting = session.approvals.find(({ id }) => id === approval.id);
	if (!waiting || waiting.resolved || !sameAction(waiting, approval)) {
		throw new ApprovalNotSentError("This session has moved on, so your answer wasn't sent.");
	}
	if (session.status !== 'awaiting_approval') {
		throw new ApprovalNotSentError(
			isActive(session)
				? "The agent is still working on an earlier answer, so this one wasn't sent. Try again in a moment."
				: "This session isn't waiting any more, so your answer wasn't sent.",
		);
	}
	const handoffs = countHandoffs(session) + 1;
	try {
		await target.instanceClient.post('/', {
			operation: 'approve_agent_action',
			session_id: sessionId,
			approval_id: approval.id,
			approved,
		});
		return handoffs;
	} catch (error) {
		if (isUnansweredWrite(error)) {
			const after = await fetchSession(target, sessionId).catch(() => undefined);
			const answered = after?.approvals.find(({ id }) => id === approval.id);
			if (answered?.resolved && answered.approved === approved) {
				// Someone may have given the same answer on another instance, so where it runs stays unknown.
				return undefined;
			}
		}
		throw error;
	}
}

export function useAnswerAgentApproval() {
	return useAgentWrite(
		answerApproval,
		(handoffs, { sessionId }) => handoffs === undefined ? undefined : { sessionId, handoffs },
	);
}

export interface StopOutcome {
	/** Whether this instance was running it. When not, another instance's run, if there is one, carries on. */
	stoppedRun: boolean;
}

async function stopRun(
	{ target, sessionId }: { target: AgentInstanceTarget; sessionId: string },
): Promise<StopOutcome> {
	const { data } = await target.instanceClient.post<{ signalledLiveRun?: unknown }>('/', {
		operation: 'cancel_agent_run',
		session_id: sessionId,
	});
	return { stoppedRun: data?.signalledLiveRun === true };
}

export function useStopAgentRun() {
	return useAgentWrite(stopRun);
}
