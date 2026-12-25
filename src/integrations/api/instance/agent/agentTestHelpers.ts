import { AxiosError, AxiosHeaders, AxiosInstance } from 'axios';
import type { AgentInstanceTarget } from './agent';

export type FakeOperation = { operation: string } & Record<string, unknown>;

export function refusal(status: number, error: string, sent: FakeOperation, details: object = {}): AxiosError {
	const config = { headers: new AxiosHeaders(), method: 'post', data: JSON.stringify(sent) };
	return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_RESPONSE', config, undefined, {
		status,
		statusText: '',
		headers: {},
		config,
		data: { error, ...details },
	});
}

export function noAnswer(sent: FakeOperation): AxiosError {
	return new AxiosError('timeout of 60000ms exceeded', 'ECONNABORTED', {
		headers: new AxiosHeaders(),
		method: 'post',
		data: JSON.stringify(sent),
	});
}

export interface StoredSession extends Record<string, unknown> {
	session_id: string;
	status: string;
	messages: Record<string, unknown>[];
	pendingApprovals: Record<string, unknown>[];
}

export function storedSession(fields: Partial<StoredSession> = {}): StoredSession {
	return {
		session_id: 's-1',
		user: 'admin',
		status: 'completed',
		messages: [{ role: 'user', content: 'count the orders' }],
		pendingApprovals: [],
		createdAt: Date.now(),
		updatedAt: Date.now(),
		runInFlight: false,
		...fields,
	};
}

/** What a stop does to the record on 5.4 (harper `agent/session.ts` `cancelSession`). 5.2 and 5.3 leave approvals open. */
function stopStored(session: StoredSession) {
	for (const approval of session.pendingApprovals.filter(({ consumed }) => !consumed)) {
		session.messages.push({
			role: 'tool',
			toolCallId: approval.toolCallId,
			content: JSON.stringify({ ok: false, error: 'cancelled_by_operator', tool: approval.toolName }),
		});
		Object.assign(approval, { approved: approval.approved ?? false, resolved: true, consumed: true });
	}
	Object.assign(session, { status: 'aborted', updatedAt: Date.now() });
}

/** One instance's Harper. `answers` adds to, or replaces, what a 5.4 with a model does. */
export function fakeAgentHarper(
	sessions: StoredSession[] = [],
	answers: Record<string, (sent: FakeOperation) => unknown> = {},
) {
	const sent: FakeOperation[] = [];
	const known: Record<string, (sent: FakeOperation) => unknown> = {
		list_agent_sessions: () => ({ sessions }),
		get_agent_session: (operation) => {
			const found = sessions.find(({ session_id }) => session_id === operation.session_id);
			if (!found) {
				throw refusal(404, `Unknown session ${operation.session_id}`, operation);
			}
			return found;
		},
		cancel_agent_run: ({ session_id }) => {
			const found = sessions.find((session) => session.session_id === session_id)!;
			const cancelled = !['completed', 'aborted', 'error'].includes(found.status);
			if (cancelled) {
				stopStored(found);
			}
			return { cancelled, signalledLiveRun: found.runInFlight === true };
		},
		get_configuration: () => ({ models: { generative: { default: { backend: 'openai', apiKey: 'provider-key' } } } }),
		get_agent_config: () => ({ enabled: true, user: 'hdb_agent', allowDestructive: true, autoApprove: false }),
		...answers,
	};
	const post = async (_path: string, body: FakeOperation) => {
		sent.push(body);
		const answer = known[body.operation];
		if (!answer) {
			throw refusal(400, `Operation '${body.operation}' not found`, body);
		}
		return { data: structuredClone(await answer(body)) };
	};
	return {
		sessions,
		sent,
		sentFor: (...names: string[]) => sent.filter(({ operation }) => names.includes(operation)),
		target: (entityId = 'ins-a', label = 'node-a'): AgentInstanceTarget => ({
			entityId,
			label,
			instanceClient: { post } as unknown as AxiosInstance,
		}),
	};
}
