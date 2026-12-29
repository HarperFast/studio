/** @vitest-environment jsdom */
import { mutationErrorHandler, queryErrorHandler } from '@/react-query/queryClient';
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import { createElement, ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	agentSessionPlaceQueryOptions,
	agentSessionQueryOptions,
	agentSessionsQueryOptions,
	agentSetupQueryOptions,
	AnswerNotUsedError,
	followUpsClearedQueryOptions,
	isNotRegistered,
	SESSION_PAGE,
	sharesSessionsQueryOptions,
	supportsAgent,
	supportsAgentConfig,
	useAnswerAgentApproval,
	useSendAgentPrompt,
	useStopAgentRun,
} from './agent';
import { AgentSession, AgentSessionSummary, readAgentSession, summarizeAgentSession } from './agentSession';
import { fakeAgentHarper, noAnswer, refusal, StoredSession, storedSession } from './agentTestHelpers';

const newClient = () =>
	new QueryClient({
		queryCache: new QueryCache({ onError: queryErrorHandler }),
		mutationCache: new MutationCache({ onError: mutationErrorHandler }),
	});

function render<T>(hook: () => T, client = newClient()) {
	const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children);
	return { client, ...renderHook(hook, { wrapper }) };
}

const placeOf = (client: QueryClient, id = 's-1') => client.getQueryData(agentSessionPlaceQueryOptions(id).queryKey);
const read = (stored: StoredSession): AgentSession => readAgentSession(stored)!;

afterEach(cleanup);

describe('versions', () => {
	it.each([[undefined, false, false], ['5.1.9', false, false], ['5.2.0', true, false], ['5.3.7', true, false]])(
		'%s',
		(version, agent, config) => {
			expect([supportsAgent(version), supportsAgentConfig(version)]).toEqual([agent, config]);
		},
	);

	it('asks for the live settings only from the first 5.4 that has them', () => {
		expect(supportsAgentConfig('5.4.0-alpha.2')).toBe(false);
		expect(supportsAgentConfig('5.4.0-beta.1')).toBe(true);
	});
});

describe('answering an approval', () => {
	const open = { id: 'a-1', toolName: 'write_file', arguments: { path: 'a.js' } };
	const waiting = (fields: Partial<StoredSession> = {}) =>
		storedSession({ status: 'awaiting_approval', pendingApprovals: [{ ...open }], ...fields });
	const shown = read(waiting()).approvals[0];

	async function answer(harper: ReturnType<typeof fakeAgentHarper>, approved = true) {
		const { result, client } = render(useAnswerAgentApproval);
		const error = await act(() =>
			result.current.mutateAsync({ target: harper.target(), sessionId: 's-1', approval: shown, approved })
				.then(() => undefined, (failure: unknown) => failure)
		);
		return { error, client, sent: harper.sentFor('approve_agent_action') };
	}

	it('sends the answer for exactly the action shown, and remembers the instance it went to', async () => {
		const { error, sent, client } = await answer(fakeAgentHarper([waiting()], { approve_agent_action: () => ({}) }));
		expect(error).toBeUndefined();
		expect(sent).toEqual([
			{ operation: 'approve_agent_action', session_id: 's-1', approval_id: 'a-1', approved: true },
		]);
		expect(placeOf(client)).toEqual({ entityId: 'ins-a', label: 'node-a', handoffs: 2 });
	});

	it.each([
		['answered by someone else', waiting({ pendingApprovals: [{ ...open, resolved: true, approved: false }] })],
		['gone', waiting({ pendingApprovals: [] })],
		['changed inputs', waiting({ pendingApprovals: [{ ...open, arguments: { path: 'b.js' } }] })],
		['a changed tool', waiting({ pendingApprovals: [{ ...open, toolName: 'inspector_evaluate' }] })],
		['a stopped session, which 5.3 would start again', waiting({ status: 'aborted' })],
		['a session at work on another answer', waiting({ status: 'running' })],
	])('sends nothing when the session has moved on: %s', async (_, stored) => {
		const { error, sent, client } = await answer(fakeAgentHarper([stored], { approve_agent_action: () => ({}) }));
		expect(error).toBeInstanceOf(AnswerNotUsedError);
		expect(sent).toEqual([]);
		expect(placeOf(client)).toBeUndefined();
	});

	it("sends nothing when the session can't be read again", async () => {
		const { error, sent } = await answer(fakeAgentHarper([], { approve_agent_action: () => ({}) }));
		expect(error).toBeInstanceOf(AnswerNotUsedError);
		expect(sent).toEqual([]);
	});

	it.each([
		[true, true, undefined],
		[true, false, /This action had already been denied/],
		[false, undefined, /timeout/],
	])('after no answer, reads the session: stored %s as %s, so it says %s', async (resolved, approved, says) => {
		const stored = waiting();
		const { error, sent, client } = await answer(fakeAgentHarper([stored], {
			approve_agent_action: (operation) => {
				Object.assign(stored.pendingApprovals[0], { resolved, approved });
				throw noAnswer(operation);
			},
		}));
		expect((error as Error | undefined)?.message).toEqual(says && expect.stringMatching(says));
		expect(sent).toHaveLength(1);
		// The same answer may have come from someone on another instance.
		expect(placeOf(client)).toBeUndefined();
	});
});

describe('sending a request', () => {
	async function send(
		harper: ReturnType<typeof fakeAgentHarper>,
		variables: { session?: AgentSession; listed?: AgentSessionSummary[] } = {},
	) {
		const { result, client } = render(useSendAgentPrompt);
		const outcome = await act(() =>
			result.current.mutateAsync({ target: harper.target(), message: ' go on ', ...variables })
				.catch((failure: unknown) => failure)
		);
		return { outcome, client, sent: harper.sentFor('agent_prompt') };
	}

	it('starts a session, or continues the one given', async () => {
		const harper = fakeAgentHarper([storedSession()], { agent_prompt: () => ({ session_id: 's-1' }) });
		expect((await send(harper)).sent).toEqual([{ operation: 'agent_prompt', message: 'go on' }]);
		const { sent, client } = await send(harper, { session: read(storedSession()) });
		expect(sent[1]).toEqual({ operation: 'agent_prompt', message: 'go on', session_id: 's-1' });
		expect(placeOf(client)).toEqual({ entityId: 'ins-a', label: 'node-a', handoffs: 2 });
	});

	it('finds an unanswered request in its session instead of sending it again', async () => {
		const stored = storedSession();
		const { outcome, sent, client } = await send(
			fakeAgentHarper([stored], {
				agent_prompt: (operation) => {
					stored.messages.push({ role: 'user', content: 'go on' });
					throw noAnswer(operation);
				},
			}),
			{ session: read(storedSession()) },
		);
		expect(outcome).toEqual({ sessionId: 's-1', confirmed: false });
		expect(sent).toHaveLength(1);
		// Someone may have sent the same words to another instance, which copied them here.
		expect(placeOf(client)).toBeUndefined();
	});

	it("doesn't take an earlier request with the same words for this one", async () => {
		const stored = storedSession({ messages: [{ role: 'user', content: 'go on' }] });
		const { outcome, sent, client } = await send(
			fakeAgentHarper([stored], {
				agent_prompt: (operation) => {
					throw noAnswer(operation);
				},
			}),
			{ session: read(stored) },
		);
		expect(outcome).toBeInstanceOf(Error);
		expect(sent).toHaveLength(1);
		expect(placeOf(client)).toBeUndefined();
	});

	it('finds the new session an unanswered request started, unless two could be it', async () => {
		const seen = storedSession({ createdAt: 1000 });
		const listed = [summarizeAgentSession(read(seen), 1000)];
		const mine = (session_id: string, createdAt = 2000) =>
			storedSession({
				session_id,
				createdAt,
				messages: [{ role: 'system', content: 'be brief' }, { role: 'user', content: 'go on' }],
			});
		const unanswered = (...sessions: StoredSession[]) =>
			fakeAgentHarper([seen, ...sessions], {
				agent_prompt: (operation) => {
					throw noAnswer(operation);
				},
			});
		expect((await send(unanswered(mine('s-2')), { listed })).outcome).toEqual({ sessionId: 's-2', confirmed: false });
		expect((await send(unanswered(mine('s-2'), mine('s-3')), { listed })).outcome).toBeInstanceOf(Error);
		expect((await send(unanswered(mine('s-2')))).outcome).toBeInstanceOf(Error);
		expect((await send(unanswered(mine('older than the newest that was listed', 500)), { listed })).outcome)
			.toBeInstanceOf(Error);
		const fullPage = Array.from({ length: SESSION_PAGE }, () => listed[0]);
		expect((await send(unanswered(mine('may have been left out of the page')), { listed: fullPage })).outcome)
			.toBeInstanceOf(Error);
	});
});

it("reports whether a stop reached a run, and doesn't take the instance for the one running it when it didn't", async () => {
	const harper = fakeAgentHarper([storedSession({ status: 'running' })], {
		cancel_agent_run: () => ({ cancelled: true, signalledLiveRun: false }),
	});
	const { result, client } = render(useStopAgentRun);
	const session = read(harper.sessions[0]);
	const outcome = await act(() => result.current.mutateAsync({ target: harper.target(), session }));
	expect(outcome).toEqual({ stoppedRun: false });
	expect(placeOf(client)).toBeUndefined();
	const cleared = client.getQueryCache().find(followUpsClearedQueryOptions(harper.target(), 's-1'));
	expect(cleared).toMatchObject({ state: { data: 1 }, gcTime: Infinity });
	expect(client.getQueryData(followUpsClearedQueryOptions(harper.target('ins-b'), 's-1').queryKey)).toBeUndefined();
});

it('sends a stop only after the answer before it, which would start the session again', async () => {
	const stored = storedSession({
		status: 'awaiting_approval',
		pendingApprovals: [{ id: 'a-1', toolName: 'write_file', arguments: {} }],
	});
	let arrive = () => {};
	const harper = fakeAgentHarper([stored], {
		approve_agent_action: () => new Promise((resolve) => (arrive = () => resolve({}))),
		cancel_agent_run: () => ({ signalledLiveRun: true }),
	});
	const { result } = render(() => ({ answer: useAnswerAgentApproval(), stop: useStopAgentRun() }));
	const session = read(stored);
	const target = harper.target();
	await act(async () => {
		result.current.answer.mutate({ target, sessionId: 's-1', approval: session.approvals[0], approved: true });
		result.current.stop.mutate({ target, session });
	});
	expect(harper.sent.map(({ operation }) => operation)).toEqual(['get_agent_session', 'approve_agent_action']);
	await act(async () => arrive());
	expect(harper.sent.at(-1)?.operation).toBe('cancel_agent_run');
});

describe('reading', () => {
	it('knows the agent is off only from the refusal Harper gives an operation it never registered', () => {
		const sent = { operation: 'list_agent_sessions' };
		expect(isNotRegistered(refusal(400, "Operation 'list_agent_sessions' not found", sent))).toBe(true);
		expect(isNotRegistered(refusal(404, 'Unknown session s-1', sent))).toBe(false);
		expect(isNotRegistered(refusal(400, 'Invalid limit', sent))).toBe(false);
		expect(isNotRegistered(noAnswer(sent))).toBe(false);
	});

	it('learns where a session runs from the instance running it, and puts what it read in the list', async () => {
		const stored = storedSession({ status: 'running', runInFlight: true });
		const harper = fakeAgentHarper([stored]);
		const client = newClient();
		await client.fetchQuery(agentSessionsQueryOptions(harper.target(), 100));
		expect(placeOf(client)).toEqual({ entityId: 'ins-a', label: 'node-a', handoffs: 1 });
		Object.assign(stored, { status: 'completed', runInFlight: false, updatedAt: Date.now() + 1000 });
		await client.fetchQuery(agentSessionQueryOptions(harper.target(), 's-1'));
		const list = client.getQueryData(agentSessionsQueryOptions(harper.target(), 100).queryKey);
		expect(list?.sessions.map(({ status }) => status)).toEqual(['completed']);
	});

	it('looks again within the hour, though a follow-up is further off than a browser can time', async () => {
		const stored = storedSession({
			messages: [
				{ role: 'assistant', toolCalls: [{ id: 't-1', name: 'schedule_followup' }] },
				{ role: 'tool', toolCallId: 't-1', content: JSON.stringify({ result: { fireAt: Date.now() + 1e10 } }) },
			],
		});
		const client = newClient();
		const { queryKey, refetchInterval, ...options } = agentSessionQueryOptions(
			fakeAgentHarper([stored]).target(),
			's-1',
		);
		await client.fetchQuery({ queryKey, ...options });
		const interval = refetchInterval as unknown as (query: unknown) => number;
		expect(interval(client.getQueryCache().find({ queryKey }))).toBe(3_600_000);
	});

	it('keeps nothing of a session in the list but its request', async () => {
		const harper = fakeAgentHarper([
			storedSession({ messages: [{ role: 'user', content: 'hi' }, { role: 'tool', content: 'card number' }] }),
		]);
		const client = newClient();
		await client.fetchQuery(agentSessionsQueryOptions(harper.target(), 100));
		expect(JSON.stringify(client.getQueryCache().getAll().map(({ state }) => state.data))).not.toContain('card number');
	});

	it('never logs a failure where Datadog collects it', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
		vi.spyOn(console, 'debug').mockImplementation(() => undefined);
		const harper = fakeAgentHarper([]);
		await expect(newClient().fetchQuery({ ...agentSessionQueryOptions(harper.target(), 's-9'), retry: false }))
			.rejects.toThrow();
		expect(logged).not.toHaveBeenCalled();
		vi.restoreAllMocks();
	});

	it.each([
		['5.4.6', { enabled: false }, { switchedOff: true }],
		['5.4.6', { enabled: true, user: 'ops', model: 'big' }, {
			switchedOff: false,
			user: 'ops',
			missingModel: 'big',
			fromFile: false,
		}],
		['5.3.7', { enabled: false }, { switchedOff: false, user: 'from-file', allowDestructive: true, fromFile: true }],
	])("reads %s's setup and none of the providers' keys", async (version, live, expected) => {
		const harper = fakeAgentHarper([], {
			get_agent_config: () => live,
			get_configuration: () => ({
				agent: { user: 'from-file', allowDestructive: true },
				models: { generative: { default: { apiKey: 'provider-key' } } },
			}),
		});
		const setup = await newClient().fetchQuery(agentSetupQueryOptions(harper.target(), version));
		expect(setup).toMatchObject(expected);
		expect(JSON.stringify(setup)).not.toContain('provider-key');
		expect(harper.sentFor('get_agent_config')).toHaveLength(version === '5.4.6' ? 1 : 0);
	});

	it.each([
		['another node takes its system database', () => ({
			connections: [{ database_sockets: [{ database: 'data' }, { database: 'system' }] }],
		}), true],
		['no node takes it', () => ({ connections: [{ database_sockets: [{ database: 'data' }] }] }), false],
		['Harper has no clustering', undefined, false],
	])('tells whether sessions are copied: %s', async (_, clusterStatus, expected) => {
		const harper = fakeAgentHarper([], clusterStatus ? { cluster_status: clusterStatus } : {});
		expect(await newClient().fetchQuery(sharesSessionsQueryOptions(harper.target()))).toBe(expected);
	});

	it("doesn't guess that sessions stay here when it can't tell", async () => {
		const harper = fakeAgentHarper([], {
			cluster_status: (sent) => {
				throw refusal(403, 'Not allowed', sent);
			},
		});
		await expect(newClient().fetchQuery(sharesSessionsQueryOptions(harper.target()))).rejects.toThrow();
	});
});
