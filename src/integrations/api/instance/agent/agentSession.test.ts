import { describe, expect, it } from 'vitest';
import {
	AgentSession,
	approvalsToAnswer,
	canPrompt,
	canStop,
	countHandoffs,
	isStalled,
	mayBeMoving,
	newestFirst,
	nextFollowUp,
	pairToolCalls,
	readAgentSession,
	sameAction,
	summarizeAgentSession,
} from './agentSession';

const READ_AT = 1_900_000_000_000;

function session(fields: Record<string, unknown> = {}): AgentSession {
	return readAgentSession({ session_id: 's-1', status: 'completed', updatedAt: READ_AT, ...fields })!;
}

const approval = { id: 'a-1', toolName: 'write_file', arguments: { path: 'a.js', content: 'x' } };

describe('readAgentSession', () => {
	it.each([undefined, null, 'text', [], {}, { session_id: 7 }])('reads %j as no session', (value) => {
		expect(readAgentSession(value)).toBeUndefined();
	});

	it('survives a record whose every field is the wrong shape', () => {
		expect(
			readAgentSession({
				session_id: 's-1',
				status: 'paused',
				messages: [null, 'x', { role: 3, content: { a: 1 }, toolCalls: [null, { id: 5 }] }],
				pendingApprovals: [{}, 'x', { id: 'a-1', resolved: 'yes', approved: 1 }],
				createdAt: 1e18,
				updatedAt: 'now',
				runInFlight: 'no',
			}),
		).toEqual({
			id: 's-1',
			status: 'unknown',
			messages: [{ role: 'unknown', content: '{\n  "a": 1\n}', toolCalls: [{ id: 'call-0', name: '' }] }],
			approvals: [{ id: 'a-1', toolName: '', resolved: false, approved: false, consumed: false }],
		});
	});
});

describe('what a session offers', () => {
	it.each([
		['idle', true, true],
		['running', false, true],
		['awaiting_approval', false, true],
		['completed', true, false],
		['aborted', true, false],
		['error', true, false],
		['something-new', false, false],
	])('%s: another request %s, a stop %s', (status, prompt, stop) => {
		expect([canPrompt(session({ status })), canStop(session({ status }))]).toEqual([prompt, stop]);
	});

	it('takes no request while a stopped run is still finishing its step', () => {
		const finishing = session({ status: 'aborted', runInFlight: true });
		expect([canPrompt(finishing), canStop(finishing)]).toEqual([false, true]);
	});

	it('has nothing to answer unless it is waiting, though a stopped session keeps its approvals before Harper 5.4', () => {
		expect(approvalsToAnswer(session({ status: 'aborted', pendingApprovals: [approval] }))).toEqual([]);
		expect(
			approvalsToAnswer(
				session({
					status: 'awaiting_approval',
					pendingApprovals: [approval, { ...approval, id: 'a-2', resolved: true }],
				}),
			).map(({ id }) => id),
		).toEqual(['a-1']);
	});
});

describe('isStalled', () => {
	it.each([
		['5.4, just asked for', { runInFlight: false }, 9_000, false],
		['5.4, not running it', { runInFlight: false }, 11_000, true],
		['5.4, running it, however quiet', { runInFlight: true }, 3_600_000, false],
		['before 5.4, quiet as long as a slow model', {}, 4 * 60_000, false],
		['before 5.4, quiet for longer', {}, 6 * 60_000, true],
	])('%s', (_, fields, quietFor, expected) => {
		expect(isStalled(session({ status: 'running', ...fields }), READ_AT + quietFor)).toBe(expected);
	});

	it.each(['completed', 'aborted', 'error', 'awaiting_approval'])(
		'never for %s, which nothing is running',
		(status) => {
			expect(isStalled(session({ status, runInFlight: false }), READ_AT + 3_600_000)).toBe(false);
		},
	);
});

describe('nextFollowUp', () => {
	const asked = (at: unknown, fields: Record<string, unknown> = {}, name = 'schedule_followup') =>
		session({
			messages: [
				{ role: 'assistant', toolCalls: [{ id: 't-1', name, arguments: { delayMs: 60_000, prompt: 'again' } }] },
				{ role: 'tool', toolCallId: 't-1', content: JSON.stringify({ ok: true, result: { id: 'f-1', fireAt: at } }) },
			],
			...fields,
		});

	it.each(['completed', 'error', 'aborted'])('is when a session that is %s starts again', (status) => {
		expect(nextFollowUp(asked(READ_AT + 60_000, { status }), READ_AT)).toBe(READ_AT + 60_000);
	});

	it.each([
		['its time has passed', asked(READ_AT - 1)],
		['the session is running', asked(READ_AT + 60_000, { status: 'running' })],
		['another tool answered with a time', asked(READ_AT + 60_000, {}, 'search')],
		['Harper refused it', asked(undefined)],
		['its time is no time', asked(1e18)],
		[
			'the result was cut short',
			session({
				messages: [
					{ role: 'assistant', toolCalls: [{ id: 't-1', name: 'schedule_followup' }] },
					{ role: 'tool', toolCallId: 't-1', content: '{"ok":true,"resu…[truncated]' },
				],
			}),
		],
	])('is nothing when %s', (_, read) => {
		expect(nextFollowUp(read, READ_AT)).toBeUndefined();
	});
});

it('leaves out the follow-ups a stop cleared, and finds one asked for since', () => {
	const ask = (id: string, fireAt: number) => [
		{ role: 'assistant', toolCalls: [{ id, name: 'schedule_followup' }] },
		{ role: 'tool', toolCallId: id, content: JSON.stringify({ ok: true, result: { fireAt } }) },
	];
	const cleared = ask('t-1', READ_AT + 60_000);
	expect(nextFollowUp(session({ messages: cleared }), READ_AT, cleared.length)).toBeUndefined();
	const since = session({ messages: [...cleared, ...ask('t-2', READ_AT + 90_000)] });
	expect(nextFollowUp(since, READ_AT, cleared.length)).toBe(READ_AT + 90_000);
});

describe('mayBeMoving', () => {
	it.each([
		['running here, however long one request takes', { status: 'running', runInFlight: true, updatedAt: 0 }, true],
		[
			'running somewhere else, a moment ago',
			{ status: 'running', runInFlight: false, updatedAt: READ_AT - 60_000 },
			true,
		],
		['left running by a restart', { status: 'running', runInFlight: false, updatedAt: READ_AT - 3_600_000 }, false],
		['finished', { status: 'completed', updatedAt: READ_AT }, false],
	])('%s', (_, fields, moving) => {
		expect(mayBeMoving(summarizeAgentSession(session(fields), READ_AT))).toBe(moving);
	});
});

describe('pairToolCalls', () => {
	const call = (createdAt: number, name = 'read_file', args = {}) => ({
		role: 'assistant',
		createdAt,
		toolCalls: [{ id: 'call_0', name, arguments: args }],
	});
	const result = (content: string) => ({ role: 'tool', toolCallId: 'call_0', content });

	it('keeps each result with its own call when a provider uses the same id again', () => {
		const read = session({ messages: [call(1), result('first'), call(2), result('second'), call(3)] });
		const { results } = pairToolCalls(read);
		expect(read.messages.flatMap(({ toolCalls }) => toolCalls).map((made) => results.get(made)?.content))
			.toEqual(['first', 'second', undefined]);
	});

	it('gives an approval to the latest call it can be for', () => {
		const read = session({
			messages: [call(1, 'write_file'), result('done'), call(5, 'write_file'), result('done'), call(9, 'write_file')],
			pendingApprovals: [{ ...approval, toolName: 'write_file', toolCallId: 'call_0', createdAt: 6 }],
		});
		const { approvals } = pairToolCalls(read);
		expect(read.messages.flatMap(({ toolCalls }) => toolCalls).map((made) => approvals.get(made)?.id))
			.toEqual([undefined, approval.id, undefined]);
	});

	it('leaves a result nothing asked for on its own', () => {
		const read = session({ messages: [result('early'), call(1), result('answer'), result('answered twice')] });
		const { paired } = pairToolCalls(read);
		expect(read.messages.filter((message) => paired.has(message)).map(({ content }) => content)).toEqual(['answer']);
	});
});

describe('sameAction', () => {
	const read = (fields: object) => session({ pendingApprovals: [{ ...approval, ...fields }] }).approvals[0];

	it('tells a different tool, or any difference in the inputs', () => {
		expect(sameAction(read({}), read({ resolved: true }))).toBe(true);
		expect(sameAction(read({}), read({ toolName: 'inspector_evaluate' }))).toBe(false);
		expect(sameAction(read({}), read({ arguments: { path: 'a.js', content: 'x\u200b' } }))).toBe(false);
	});
});

it('summarizes without the transcript, which can hold database content', () => {
	const summary = summarizeAgentSession(
		session({
			messages: [
				{ role: 'system', content: 'secret-1' },
				{ role: 'user', content: `count\n  the orders ${'x'.repeat(300)}` },
				{ role: 'tool', content: 'secret-2' },
			],
			pendingApprovals: [{ ...approval, arguments: { content: 'secret-3' } }],
		}),
		READ_AT,
	);
	expect(summary.request).toMatch(/^count the orders x+…$/);
	expect(summary.request.length).toBe(161);
	expect(JSON.stringify(summary)).not.toContain('secret');
});

it('counts each request and each answer, since either may have been sent to another instance', () => {
	expect(
		countHandoffs(session({
			messages: [{ role: 'user' }, { role: 'assistant' }, { role: 'user' }],
			pendingApprovals: [{ ...approval, resolved: true }, { ...approval, id: 'a-2' }],
		})),
	).toBe(3);
});

it.each([
	['Harper closed when the session was stopped', false, 'cancelled_by_operator', 1],
	['someone denied', false, 'denied_by_operator', 2],
	['someone approved just before a stop', true, 'cancelled_by_operator', 2],
])('counts as answered only what someone answered, not what %s', (_, approved, error, handoffs) => {
	expect(countHandoffs(session({
		messages: [
			{ role: 'user' },
			{ role: 'assistant', toolCalls: [{ id: 't-1', name: approval.toolName }] },
			{ role: 'tool', toolCallId: 't-1', content: JSON.stringify({ ok: false, error, tool: approval.toolName }) },
		],
		pendingApprovals: [{ ...approval, toolCallId: 't-1', resolved: true, approved, consumed: true }],
	}))).toBe(handoffs);
});

it("doesn't end a summary in half a character", () => {
	const content = `${'a'.repeat(159)}\u{1F600} and more`;
	expect(summarizeAgentSession(session({ messages: [{ role: 'user', content }] }), READ_AT).request)
		.toBe(`${'a'.repeat(159)}…`);
});

it('lists the newest first, whatever order Harper gave', () => {
	const summaries = [5, undefined, 9].map((updatedAt, index) =>
		summarizeAgentSession(session({ session_id: `s-${index}`, updatedAt }), READ_AT)
	);
	expect(newestFirst(summaries).map(({ id }) => id)).toEqual(['s-2', 's-0', 's-1']);
});
