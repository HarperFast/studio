import { isRecord } from '@/integrations/api/instance/models/models';

type AgentSessionStatus = 'idle' | 'running' | 'awaiting_approval' | 'completed' | 'aborted' | 'error';

const STATUSES: ReadonlySet<unknown> = new Set<AgentSessionStatus>([
	'idle',
	'running',
	'awaiting_approval',
	'completed',
	'aborted',
	'error',
]);

export interface AgentToolCall {
	id: string;
	name: string;
	arguments: unknown;
}

export interface AgentMessage {
	role: string;
	content: string;
	toolCalls: AgentToolCall[];
	toolCallId?: string;
	createdAt?: number;
}

/** An action the agent can't take until someone answers. `consumed`: the run has since carried the answer out. */
export interface AgentApproval {
	id: string;
	toolName: string;
	arguments: unknown;
	toolCallId?: string;
	createdAt?: number;
	resolved: boolean;
	approved: boolean;
	consumed: boolean;
}

export interface AgentSession {
	id: string;
	user?: string;
	/** `unknown` for a status this Studio doesn't know, so nothing is offered on it. */
	status: AgentSessionStatus | 'unknown';
	messages: AgentMessage[];
	approvals: AgentApproval[];
	lastError?: string;
	createdAt?: number;
	updatedAt?: number;
	/** Whether the instance that answered is running it now. Harper 5.4+; undefined before that. */
	runInFlight?: boolean;
}

/** A session as the list shows it. The transcript is left out: it can hold database content, and it is large. */
export interface AgentSessionSummary extends Omit<AgentSession, 'messages' | 'approvals'> {
	request: string;
	/** When this session was read. Its neighbours in the list may be older or newer. */
	readAt: number;
}

function text(value: unknown): string | undefined {
	return typeof value === 'string' && value !== '' ? value : undefined;
}

/** A time `Date` can hold: past that, formatting one throws. */
function time(value: unknown): number | undefined {
	return typeof value === 'number' && Math.abs(value) <= 8.64e15 ? value : undefined;
}

function records(value: unknown): Record<string, unknown>[] {
	return Array.isArray(value) ? value.filter(isRecord) : [];
}

function readMessage(message: Record<string, unknown>): AgentMessage {
	const { content } = message;
	return {
		role: text(message.role) ?? 'unknown',
		content: typeof content === 'string' ? content : content == null ? '' : JSON.stringify(content, null, 2),
		toolCalls: records(message.toolCalls).map((call, index) => ({
			id: text(call.id) ?? `call-${index}`,
			name: text(call.name) ?? '',
			arguments: call.arguments,
		})),
		toolCallId: text(message.toolCallId),
		createdAt: time(message.createdAt),
	};
}

function readApproval(approval: Record<string, unknown>): AgentApproval | undefined {
	const id = text(approval.id);
	return id === undefined ? undefined : {
		id,
		toolName: text(approval.toolName) ?? '',
		arguments: approval.arguments,
		toolCallId: text(approval.toolCallId),
		createdAt: time(approval.createdAt),
		resolved: approval.resolved === true,
		approved: approval.approved === true,
		consumed: approval.consumed === true,
	};
}

/** Harper's `AgentSessionRow` (harper `agent/types.ts`); nothing about a stored record's shape is assumed. */
export function readAgentSession(value: unknown): AgentSession | undefined {
	const id = isRecord(value) ? text(value.session_id) : undefined;
	if (!isRecord(value) || id === undefined) {
		return undefined;
	}
	return {
		id,
		user: text(value.user),
		status: STATUSES.has(value.status) ? value.status as AgentSessionStatus : 'unknown',
		messages: records(value.messages).map(readMessage),
		approvals: records(value.pendingApprovals).map(readApproval).filter((approval) => approval !== undefined),
		lastError: text(value.lastError),
		createdAt: time(value.createdAt),
		updatedAt: time(value.updatedAt),
		runInFlight: typeof value.runInFlight === 'boolean' ? value.runInFlight : undefined,
	};
}

const REQUEST_LENGTH = 160;

export function firstRequest({ messages }: Pick<AgentSession, 'messages'>): string {
	return messages.find(({ role }) => role === 'user')?.content ?? '';
}

export function summarizeAgentSession(session: AgentSession, readAt: number): AgentSessionSummary {
	const request = firstRequest(session).replace(/\s+/g, ' ').trim();
	const { id, user, status, lastError, createdAt, updatedAt, runInFlight } = session;
	return {
		id,
		user,
		status,
		lastError,
		createdAt,
		updatedAt,
		runInFlight,
		request: request.length > REQUEST_LENGTH
			? `${request.slice(0, REQUEST_LENGTH).replace(/[\uD800-\uDBFF]$/, '')}…`
			: request,
		readAt,
	};
}

/** Through Harper 5.2 the list comes in the order of its random ids (harper `agent/session.ts` `listSessions`). */
export function newestFirst(sessions: AgentSessionSummary[]): AgentSessionSummary[] {
	return [...sessions].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

/** A stop closes the approvals still open, from 5.4 (harper `agent/session.ts` `cancelSession`). Nobody answered those. */
export function closedByStop({ resolved, approved }: AgentApproval, result: AgentMessage | undefined): boolean {
	return resolved && !approved && !!result?.content.includes('"cancelled_by_operator"');
}

/** How many requests and answers a session has had. Each starts a run, on whichever instance it was sent to. */
export function countHandoffs(session: Pick<AgentSession, 'messages' | 'approvals'>): number {
	const { results, approvals } = pairToolCalls(session);
	const closed = [...approvals].filter(([call, approval]) => closedByStop(approval, results.get(call))).length;
	return session.messages.filter(({ role }) => role === 'user').length
		+ session.approvals.filter(({ resolved }) => resolved).length - closed;
}

export function hasEnded({ status }: Pick<AgentSession, 'status'>): boolean {
	return status === 'completed' || status === 'aborted' || status === 'error';
}

/** A run is under way as far as the record says. `idle` is what a session reads between an answer and its run. */
export function isActive(session: Pick<AgentSession, 'status' | 'runInFlight'>): boolean {
	return session.status === 'running' || session.status === 'idle' || session.runInFlight === true;
}

const MOVING_GRACE_MS = 10_000;
/** Without `runInFlight` only silence can tell, and one model request can take minutes. */
const SILENT_MS = 5 * 60_000;

/**
 * Whether a session that reads as under way isn't being run by the instance that answered. Harper keeps a run in the
 * process that started it and nothing corrects the record afterwards, so a restart leaves it `running` for good
 * (harper `agent/loop.ts` `inFlight`). `readAt`: when the record was read, so a tab left hidden doesn't age it.
 */
export function isStalled(
	session: Pick<AgentSession, 'status' | 'runInFlight' | 'updatedAt' | 'createdAt'>,
	readAt: number,
): boolean {
	if (!isActive(session) || session.runInFlight) {
		return false;
	}
	return quietFor(session, readAt) > (session.runInFlight === false ? MOVING_GRACE_MS : SILENT_MS);
}

/** Whether a session in the list is worth reading again: some instance may be running it, if not the one that answered. */
export function mayBeMoving(session: AgentSessionSummary): boolean {
	return session.runInFlight === true || (isActive(session) && quietFor(session, session.readAt) <= SILENT_MS);
}

function quietFor({ updatedAt, createdAt }: Pick<AgentSession, 'updatedAt' | 'createdAt'>, readAt: number): number {
	return readAt - (updatedAt ?? createdAt ?? 0);
}

/**
 * Whether a run another instance started may still be going in a session already marked stopped. From 5.4
 * `runInFlight` answers that; before it, only how lately the record changed can.
 */
export function mayOutliveStop(
	session: Pick<AgentSession, 'status' | 'runInFlight' | 'updatedAt' | 'createdAt'>,
	readAt: number,
): boolean {
	return session.status === 'aborted' && session.runInFlight === undefined && quietFor(session, readAt) <= SILENT_MS;
}

/** Harper refuses a prompt with a 409 while either holds (harper `agent/operations.ts` `agentPrompt`). */
export function canPrompt({ status, runInFlight }: Pick<AgentSession, 'status' | 'runInFlight'>): boolean {
	return status !== 'running' && status !== 'awaiting_approval' && status !== 'unknown' && !runInFlight;
}

export function canStop(session: Pick<AgentSession, 'status' | 'runInFlight'>): boolean {
	return session.runInFlight === true || (!hasEnded(session) && session.status !== 'unknown');
}

/**
 * A stopped session keeps its open approvals on Harper 5.2 and 5.3, and answering one there starts the run again, so
 * only a session that is waiting has any to answer.
 */
export function approvalsToAnswer({ status, approvals }: Pick<AgentSession, 'status' | 'approvals'>): AgentApproval[] {
	return status === 'awaiting_approval' ? approvals.filter(({ resolved }) => !resolved) : [];
}

function followUpTime(result: string): number | undefined {
	try {
		const { result: scheduled }: { result?: unknown } = JSON.parse(result);
		return isRecord(scheduled) ? time(scheduled.fireAt) : undefined;
	} catch {
		return undefined;
	}
}

/**
 * When a session that isn't running starts again by itself, because the agent called `schedule_followup`. The timer is in
 * the process that ran it. Only a stop sent there clears it (harper `agent/agent.ts` `cancelRun`), so a session that
 * another instance marked stopped starts again too. `cleared`: how many messages there were at a stop that cleared it.
 */
export function nextFollowUp(session: AgentSession, now: number, cleared = 0): number | undefined {
	if (!hasEnded(session)) {
		return undefined;
	}
	const messages = session.messages.slice(cleared);
	const asked = new Set(
		messages.flatMap(({ toolCalls }) => toolCalls.filter(({ name }) => name === 'schedule_followup'))
			.map(({ id }) => id),
	);
	const times = messages
		.filter(({ role, toolCallId }) => role === 'tool' && toolCallId !== undefined && asked.has(toolCallId))
		.map(({ content }) => followUpTime(content))
		.filter((at) => at !== undefined)
		.filter((at) => at > now);
	return times.length > 0 ? Math.min(...times) : undefined;
}

interface PairedToolCalls {
	results: ReadonlyMap<AgentToolCall, AgentMessage>;
	approvals: ReadonlyMap<AgentToolCall, AgentApproval>;
	/** The messages in `results`. */
	paired: ReadonlySet<AgentMessage>;
}

/**
 * What came of each tool call. A provider may reuse a call's id in a later turn (harper `agent/session.ts`
 * `unansweredCalls`), so a result or an approval belongs to the latest turn before it that made a call with its id.
 */
export function pairToolCalls({ messages, approvals }: Pick<AgentSession, 'messages' | 'approvals'>): PairedToolCalls {
	const made = new Map<string, { call: AgentToolCall; at: number }[]>();
	const results = new Map<AgentToolCall, AgentMessage>();
	const paired = new Set<AgentMessage>();
	for (const message of messages) {
		for (const call of message.toolCalls) {
			const calls = made.get(call.id) ?? [];
			calls.push({ call, at: message.createdAt ?? 0 });
			made.set(call.id, calls);
		}
		const latest = message.role === 'tool' && message.toolCallId ? made.get(message.toolCallId)?.at(-1) : undefined;
		if (latest && !results.has(latest.call)) {
			results.set(latest.call, message);
			paired.add(message);
		}
	}
	const asked = new Map<AgentToolCall, AgentApproval>();
	for (const approval of approvals) {
		const { toolCallId = '', toolName, createdAt = Infinity } = approval;
		const its = made.get(toolCallId)?.filter(({ call, at }) => call.name === toolName && at <= createdAt).at(-1);
		if (its) {
			asked.set(its.call, approval);
		}
	}
	return { results, approvals: asked, paired };
}

function sameValue(a: unknown, b: unknown): boolean {
	return JSON.stringify(a) === JSON.stringify(b);
}

export function sameAction(a: AgentApproval, b: AgentApproval): boolean {
	return a.id === b.id && a.toolName === b.toolName && sameValue(a.arguments, b.arguments);
}
