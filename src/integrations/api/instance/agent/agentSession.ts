import { isRecord } from '@/integrations/api/instance/models/models';

export type AgentSessionStatus = 'idle' | 'running' | 'awaiting_approval' | 'completed' | 'aborted' | 'error';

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
	openApprovals: number;
}

function text(value: unknown): string | undefined {
	return typeof value === 'string' && value !== '' ? value : undefined;
}

function number(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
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
		createdAt: number(message.createdAt),
	};
}

function readApproval(approval: Record<string, unknown>): AgentApproval | undefined {
	const id = text(approval.id);
	return id === undefined ? undefined : {
		id,
		toolName: text(approval.toolName) ?? '',
		arguments: approval.arguments,
		toolCallId: text(approval.toolCallId),
		createdAt: number(approval.createdAt),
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
		createdAt: number(value.createdAt),
		updatedAt: number(value.updatedAt),
		runInFlight: typeof value.runInFlight === 'boolean' ? value.runInFlight : undefined,
	};
}

const REQUEST_LENGTH = 160;

export function summarizeAgentSession({ messages, approvals, ...session }: AgentSession): AgentSessionSummary {
	const request = messages.find(({ role }) => role === 'user')?.content.replace(/\s+/g, ' ').trim() ?? '';
	return {
		...session,
		request: request.length > REQUEST_LENGTH ? `${request.slice(0, REQUEST_LENGTH)}…` : request,
		openApprovals: approvals.filter(({ resolved }) => !resolved).length,
	};
}

/** Through Harper 5.2 the list comes in the order of its random ids (harper `agent/session.ts` `listSessions`). */
export function newestFirst(sessions: AgentSessionSummary[]): AgentSessionSummary[] {
	return [...sessions].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

/** How many requests and answers a session has had. Each starts a run, on whichever instance it was sent to. */
export function countHandoffs({ messages, approvals }: Pick<AgentSession, 'messages' | 'approvals'>): number {
	return messages.filter(({ role }) => role === 'user').length + approvals.filter(({ resolved }) => resolved).length;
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

function sameValue(a: unknown, b: unknown): boolean {
	return JSON.stringify(a) === JSON.stringify(b);
}

export function sameAction(a: AgentApproval, b: AgentApproval): boolean {
	return a.id === b.id && a.toolName === b.toolName && sameValue(a.arguments, b.arguments);
}
