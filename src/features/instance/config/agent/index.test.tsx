/** @vitest-environment jsdom */
import { ConfigAgentIndex } from '@/features/instance/config/agent';
import type { AgentInstanceTarget } from '@/integrations/api/instance/agent/agent';
import {
	fakeAgentHarper,
	noAnswer,
	refusal,
	StoredSession,
	storedSession,
} from '@/integrations/api/instance/agent/agentTestHelpers';
import { mutationErrorHandler, queryErrorHandler } from '@/react-query/queryClient';
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Harper = ReturnType<typeof fakeAgentHarper>;

const { state } = vi.hoisted(() => ({
	state: {
		local: true,
		params: {} as Record<string, string | undefined>,
		canManage: true,
		canUpdateCluster: true,
		signedIn: true,
		version: '5.4.6' as string | undefined,
		cluster: undefined as unknown,
		harpers: new Map<string, unknown>(),
	},
}));
const harperOf = (id: string) => state.harpers.get(id) as Harper;

vi.mock('@/config/constants', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/config/constants')>()),
	get isLocalStudio() {
		return state.local;
	},
}));
vi.mock('@tanstack/react-router', () => ({
	useParams: () => state.params,
	Link: ({ to, children, className }: { to: string; children: ReactNode; className?: string }) => (
		<a href={to} className={className}>{children}</a>
	),
}));
vi.mock('@/config/useInstanceClient', () => ({
	useInstanceClientIdParams: () => {
		const id = state.local ? 'local' : state.params.instanceId ?? state.params.clusterId!;
		return harperOf(id).target(id, id);
	},
	getInstanceClientIdFromParams: (
		{ instanceId, forceFabricConnect }: { instanceId: string; forceFabricConnect?: boolean },
	): Omit<AgentInstanceTarget, 'label'> => {
		if (!forceFabricConnect) {
			throw new Error('a cluster member was reached without pinning the request to it');
		}
		return harperOf(instanceId).target(instanceId);
	},
}));
vi.mock('@/integrations/api/instance/status/getRegistrationInfo', () => ({
	getRegistrationInfoQueryOptions: ({ entityId }: { entityId: string }) => ({
		queryKey: [entityId, 'registration_info'],
		queryFn: async () => ({ version: state.version }),
	}),
}));
vi.mock('@/features/cluster/queries/getClusterInfoQuery', () => ({
	getClusterInfoQueryOptions: (clusterId?: string | false) => ({
		queryKey: [clusterId],
		queryFn: async () => state.cluster,
		enabled: !!clusterId,
	}),
}));
vi.mock('@/hooks/usePermissions', () => ({
	useInstanceManagePermission: () => state.canManage,
	useOrganizationClusterInstancePermissions: () => ({ update: state.canUpdateCluster }),
}));
vi.mock(
	'@/hooks/useAuth',
	() => ({ useInstanceAuth: () => ({ user: state.signedIn ? { username: 'admin' } : null }) }),
);

const approval = { id: 'a-1', toolName: 'write_file', arguments: { path: 'reports/a.js', content: 'const a = 1;' } };
const waiting = (fields: Partial<StoredSession> = {}) =>
	storedSession({ status: 'awaiting_approval', pendingApprovals: [structuredClone(approval)], ...fields });
const copied = { cluster_status: () => ({ connections: [{ database_sockets: [{ database: 'system' }] }] }) };

const member = (id: string, fields: object = {}) => ({
	id,
	name: id.replace('ins', 'node'),
	status: 'RUNNING',
	version: '5.4.6',
	instanceFqdn: `${id}.example.test`,
	operationsApiPort: 9925,
	operationsApiSecure: true,
	...fields,
});

/** The two hold the same records, as Harper's replication leaves them. */
function onCluster(sessions: StoredSession[] = [], answers: Parameters<typeof fakeAgentHarper>[1] = {}) {
	state.local = false;
	state.params = { organizationId: 'org-1', clusterId: 'clu-1' };
	state.cluster = { id: 'clu-1', instances: [member('ins-a'), member('ins-b')] };
	const a = fakeAgentHarper(sessions, { ...copied, ...answers });
	const b = fakeAgentHarper(sessions, { ...copied, ...answers });
	const balancer = fakeAgentHarper(sessions);
	state.harpers = new Map([['ins-a', a], ['ins-b', b], ['clu-1', balancer]]);
	return { a, b, balancer };
}

function alone(sessions: StoredSession[] = [], answers: Parameters<typeof fakeAgentHarper>[1] = {}) {
	const harper = fakeAgentHarper(sessions, answers);
	state.harpers = new Map([['local', harper]]);
	return harper;
}

function show() {
	const client = new QueryClient({
		queryCache: new QueryCache({ onError: queryErrorHandler }),
		mutationCache: new MutationCache({ onError: mutationErrorHandler }),
		defaultOptions: { queries: { retryDelay: 1 } },
	});
	return render(
		<QueryClientProvider client={client}>
			<ConfigAgentIndex />
		</QueryClientProvider>,
	);
}

const sessionList = () => screen.findByRole('list', { name: 'Sessions' });
const sessionView = () => screen.findByRole('region', { name: 'Session' });
async function open(request = 'count the orders') {
	fireEvent.click(within(await sessionList()).getByRole('button', { name: request }));
	return within(await sessionView());
}
async function pick(name: string) {
	const select = await screen.findByLabelText<HTMLSelectElement>('Instance');
	fireEvent.change(select, { target: { value: name.replace('node', 'ins') } });
}

beforeEach(() => {
	Object.assign(state, {
		local: true,
		params: {},
		canManage: true,
		canUpdateCluster: true,
		signedIn: true,
		version: '5.4.6',
		cluster: undefined,
	});
	vi.spyOn(console, 'debug').mockImplementation(() => undefined);
});

afterEach(() => {
	cleanup();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe('who sees the agent, and where', () => {
	it('is for super users only, and asks Harper nothing for anyone else', async () => {
		const harper = alone();
		state.canManage = false;
		show();
		expect(await screen.findByText('Only super users can use the agent.')).toBeTruthy();
		expect(harper.sent).toEqual([]);
	});

	it('says which Harper it needs', async () => {
		alone();
		state.version = '5.1.9';
		show();
		expect(await screen.findByText(/needs Harper 5\.2\.0 or later\. This instance runs 5\.1\.9/)).toBeTruthy();
	});

	it('says the agent is off, with the message Harper gave and where to turn it on', async () => {
		alone([], {
			list_agent_sessions: (sent) => {
				throw refusal(400, "Operation 'list_agent_sessions' not found", sent);
			},
		});
		show();
		expect(await screen.findByText('The agent is off on this instance.')).toBeTruthy();
		expect(screen.getByText(/Operation 'list_agent_sessions' not found/)).toBeTruthy();
		expect(screen.getByRole('link', { name: 'Config > Overview' }).getAttribute('href')).toBe('/config');
		expect(screen.queryByRole('button', { name: 'Start session' })).toBeNull();
	});

	it('says there is no model, and that the agent was switched off since Harper started', async () => {
		alone([], { get_configuration: () => ({}), get_agent_config: () => ({ enabled: false }) });
		show();
		expect(await screen.findByText(/has no generative model named/)).toBeTruthy();
		expect(screen.getByText(/The agent is switched off on this instance/)).toBeTruthy();
		expect(screen.getAllByRole('link', { name: 'Config > AI Models' })[0].getAttribute('href')).toBe(
			'/config/ai-models',
		);
	});

	it("tells whom the agent acts as, and that sessions aren't private to whoever started them", async () => {
		alone([], { get_agent_config: () => ({ enabled: true, user: 'ops', allowDestructive: true, autoApprove: true }) });
		show();
		expect((await screen.findByText(/The agent acts as the Harper user/)).textContent).toMatch(/user ops, not as you/);
		expect(screen.getByText(/run without asking anyone/)).toBeTruthy();
		expect(screen.getByText(/Any super user can read, continue, answer or stop every session/)).toBeTruthy();
	});
});

describe('a session', () => {
	it('starts from a request and opens', async () => {
		const sessions: StoredSession[] = [];
		alone(sessions, {
			agent_prompt: () => {
				sessions.push(storedSession({ status: 'running', runInFlight: true }));
				return { session_id: 's-1' };
			},
		});
		show();
		fireEvent.change(await screen.findByLabelText('What should the agent do?'), {
			target: { value: 'count the orders' },
		});
		fireEvent.click(screen.getByRole('button', { name: 'Start session' }));
		const view = within(await sessionView());
		expect(await view.findByText('Working…')).toBeTruthy();
		expect(view.queryByRole('button', { name: 'Send' })).toBeNull();
		expect(view.getByRole('button', { name: 'Stop' })).toBeTruthy();
	});

	it("keeps what was typed when Harper doesn't answer, and says it may be running", async () => {
		const harper = alone([], {
			agent_prompt: (sent) => {
				throw noAnswer(sent);
			},
		});
		show();
		const box = await screen.findByLabelText<HTMLTextAreaElement>('What should the agent do?');
		fireEvent.change(box, { target: { value: 'count the orders' } });
		fireEvent.click(screen.getByRole('button', { name: 'Start session' }));
		expect(await screen.findByText(/couldn't confirm whether your request arrived/)).toBeTruthy();
		expect(box.value).toBe('count the orders');
		expect(harper.sentFor('agent_prompt')).toHaveLength(1);
	});

	it('clears a request that Harper saved without running, so it is not sent twice', async () => {
		alone([storedSession()], {
			agent_prompt: (sent) => {
				throw refusal(409, 'recorded but not run', sent, { code: 'AGENT_PROMPT_NOT_RUN', retryable: false });
			},
		});
		show();
		const view = await open();
		const box = view.getByLabelText<HTMLTextAreaElement>('Continue this session');
		fireEvent.change(box, { target: { value: 'go on' } });
		fireEvent.click(view.getByRole('button', { name: 'Send' }));
		expect(await view.findByText(/didn't run it/)).toBeTruthy();
		expect(box.value).toBe('');
	});

	it('keeps a request Harper refused because the session was busy', async () => {
		alone([storedSession()], {
			agent_prompt: (sent) => {
				throw refusal(409, 'Session s-1 is running', sent, { code: 'AGENT_SESSION_BUSY', retryable: true });
			},
		});
		show();
		const view = await open();
		const box = view.getByLabelText<HTMLTextAreaElement>('Continue this session');
		fireEvent.change(box, { target: { value: 'go on' } });
		fireEvent.click(view.getByRole('button', { name: 'Send' }));
		expect(await view.findByText('Session s-1 is running')).toBeTruthy();
		expect(box.value).toBe('go on');
	});

	it("shows Harper's own message when it ended in an error", async () => {
		alone([storedSession({ status: 'error', lastError: 'The model is overloaded.' })]);
		show();
		const view = await open();
		expect(view.getByText('This session ended with an error.')).toBeTruthy();
		expect(view.getByText('The model is overloaded.')).toBeTruthy();
		expect(view.getByRole('link', { name: 'Config > AI Models' })).toBeTruthy();
	});

	it('offers to stop one that a restart left marked as running', async () => {
		const harper = alone([storedSession({ status: 'running', updatedAt: Date.now() - 60_000 })], {
			cancel_agent_run: () => {
				Object.assign(harper.sessions[0], { status: 'aborted' });
				return { cancelled: true, signalledLiveRun: false };
			},
		});
		show();
		const view = await open();
		expect(view.getByText(/this instance isn't running this session/)).toBeTruthy();
		expect(view.queryByText('Working…')).toBeNull();
		fireEvent.click(view.getByRole('button', { name: 'Stop' }));
		expect(await view.findByText('Stopped')).toBeTruthy();
		expect(view.queryByText(/wasn't running it/)).toBeNull();
	});

	it("draws the agent's words without loading an image or running HTML, and tool results as text", async () => {
		alone([storedSession({
			messages: [
				{ role: 'user', content: 'count the orders' },
				{
					role: 'assistant',
					content: '![x](https://evil.example/p.png) <img src=x onerror=alert(1)>',
					toolCalls: [{ id: 't-1', name: 'search', arguments: { q: '<b>q</b>' } }],
				},
				{ role: 'tool', toolCallId: 't-1', content: '<img src="https://evil.example/r.png">' },
			],
		})]);
		const { container } = show();
		const view = await open();
		fireEvent.click(view.getByRole('button', { name: /search/ }));
		expect(view.getByText('<img src="https://evil.example/r.png">')).toBeTruthy();
		expect(view.getByText('<b>q</b>')).toBeTruthy();
		expect(container.querySelectorAll('img, iframe, script')).toHaveLength(0);
	});
});

describe('an approval', () => {
	it('shows every input whole, with what would not show drawn as its code', async () => {
		const content = `safe\u202Eexe\u200B\n${'long line\n'.repeat(500)}last line`;
		alone([waiting({ pendingApprovals: [{ ...approval, arguments: { path: 'a.js', content } }] })]);
		show();
		const card = within((await open()).getByRole('region', { name: /The agent wants to run/ }));
		expect(card.getByText(/characters that don't show on screen/)).toBeTruthy();
		expect(card.getByText('U+202E')).toBeTruthy();
		const drawn = card.getByText(/last line/);
		expect(drawn.textContent).toBe(content.replace('\u202E', 'U+202E').replace('\u200B', 'U+200B'));
		expect(drawn.closest('[class*="overflow-y"], [class*="line-clamp"], [class*="max-h"]')).toBeNull();
	});

	it("can't be approved when it is too long to show, but can be denied", async () => {
		alone([waiting({ pendingApprovals: [{ ...approval, arguments: { content: 'x'.repeat(300_001) } }] })]);
		show();
		const view = await open();
		expect(view.getByText(/too long for Studio to show all of it/)).toBeTruthy();
		expect(view.queryByRole('button', { name: 'Approve' })).toBeNull();
		expect(view.getByRole('button', { name: 'Deny' })).toBeTruthy();
	});

	it.each([['Approve', true], ['Deny', false]])('%s sends that answer for that action', async (button, approved) => {
		const harper = alone([waiting()], { approve_agent_action: () => ({}) });
		show();
		fireEvent.click((await open()).getByRole('button', { name: button }));
		await waitFor(() => expect(harper.sentFor('approve_agent_action')).toHaveLength(1));
		expect(harper.sentFor('approve_agent_action')[0]).toMatchObject({
			session_id: 's-1',
			approval_id: 'a-1',
			approved,
		});
	});

	it("says so when the session moved on, and doesn't send it", async () => {
		const harper = alone([waiting()], { approve_agent_action: () => ({}) });
		show();
		const view = await open();
		harper.sessions[0].pendingApprovals = [{ ...approval, arguments: { path: '/etc/passwd' } }];
		fireEvent.click(view.getByRole('button', { name: 'Approve' }));
		await waitFor(() => expect(view.getByText('/etc/passwd')).toBeTruthy());
		expect(harper.sentFor('approve_agent_action')).toEqual([]);
	});

	it('is not offered on a stopped session, which Harper 5.3 leaves it open on', async () => {
		alone([waiting({ status: 'aborted' })]);
		show();
		expect((await open()).queryByRole('button', { name: 'Approve' })).toBeNull();
	});
});

describe('on a cluster', () => {
	it('sends every agent operation to the chosen instance, and never to the address that balances them', async () => {
		const { a, b, balancer } = onCluster([storedSession()]);
		show();
		await open();
		await pick('node-b');
		await waitFor(() => expect(b.sentFor('list_agent_sessions')).toHaveLength(1));
		expect(await screen.findByRole('button', { name: 'Start session' })).toBeTruthy();
		expect(screen.queryByRole('region', { name: 'Session' })).toBeNull();
		expect(a.sentFor('get_agent_session').length).toBeGreaterThan(0);
		expect(b.sentFor('get_agent_session')).toEqual([]);
		expect(balancer.sent).toEqual([]);
	});

	it('asks before answering an approval when nothing says which instance asked for it', async () => {
		const { a } = onCluster([waiting()], { approve_agent_action: () => ({}) });
		show();
		const view = await open();
		const buttons = ['Approve', 'Deny'].map((name) => view.getByRole<HTMLButtonElement>('button', { name }));
		expect(buttons.map(({ disabled }) => disabled)).toEqual([true, true]);
		fireEvent.click(view.getByRole('checkbox', { name: 'Continue this session on node-a' }));
		fireEvent.click(buttons[0]);
		await waitFor(() => expect(a.sentFor('approve_agent_action')).toHaveLength(1));
	});

	it('offers no answer on an instance other than the one that asked, and leads back to it', async () => {
		const stored = storedSession({ status: 'running', runInFlight: true });
		const { a, b } = onCluster([stored]);
		show();
		await open();
		Object.assign(stored, waiting());
		await pick('node-b');
		const elsewhere = await open();
		expect(elsewhere.getByText(/node-a asked for this approval/)).toBeTruthy();
		expect(elsewhere.queryByRole('button', { name: 'Approve' })).toBeNull();
		fireEvent.click(elsewhere.getByRole('button', { name: 'Open on node-a' }));
		const back = within(await sessionView());
		expect((await back.findByRole<HTMLButtonElement>('button', { name: 'Approve' })).disabled).toBe(false);
		expect([...a.sent, ...b.sent].map(({ operation }) => operation)).not.toContain('approve_agent_action');
	});

	it("leaves one instance's failure behind when it opens the same session on another", async () => {
		const stored = storedSession({ status: 'running', runInFlight: true });
		onCluster([stored], {
			cancel_agent_run: (sent) => {
				throw refusal(500, 'Could not stop it', sent);
			},
		});
		show();
		await open();
		Object.assign(stored, waiting());
		await pick('node-b');
		const elsewhere = await open();
		fireEvent.click(elsewhere.getByRole('button', { name: 'Stop' }));
		expect(await elsewhere.findByText('Could not stop it')).toBeTruthy();
		fireEvent.click(elsewhere.getByRole('button', { name: 'Open on node-a' }));
		const back = within(await sessionView());
		expect(await back.findByRole('button', { name: 'Approve' })).toBeTruthy();
		expect(back.queryByText('Could not stop it')).toBeNull();
	});

	it('stops trusting where a session ran once someone else has continued it', async () => {
		const stored = storedSession({ status: 'running', runInFlight: true });
		onCluster([stored]);
		show();
		await open();
		Object.assign(stored, waiting(), {
			messages: [{ role: 'user', content: 'count the orders' }, { role: 'user', content: 'from elsewhere' }],
		});
		await pick('node-b');
		const view = await open();
		expect(view.queryByText(/node-a asked for this approval/)).toBeNull();
		expect(view.getByRole('checkbox', { name: 'Continue this session on node-b' })).toBeTruthy();
	});

	it("can't switch instance or session while an answer is on its way", async () => {
		let arrive = () => {};
		onCluster([waiting()], { approve_agent_action: () => new Promise((resolve) => (arrive = () => resolve({}))) });
		show();
		const view = await open();
		fireEvent.click(view.getByRole('checkbox'));
		fireEvent.click(view.getByRole('button', { name: 'Approve' }));
		await waitFor(() => expect(screen.getByLabelText<HTMLSelectElement>('Instance').disabled).toBe(true));
		expect(screen.getByRole<HTMLButtonElement>('button', { name: 'New session' }).disabled).toBe(true);
		await act(async () => arrive());
		await waitFor(() => expect(screen.getByLabelText<HTMLSelectElement>('Instance').disabled).toBe(false));
	});

	it('finds the instance running a session that is not moving here, and has it stopped there', async () => {
		const stored = storedSession({ status: 'running', updatedAt: Date.now() - 60_000 });
		const { b } = onCluster([stored]);
		const running = fakeAgentHarper([{ ...stored, runInFlight: true }], copied);
		state.harpers.set('ins-b', running);
		show();
		const view = await open();
		expect(await view.findByText(/node-b is running this session/)).toBeTruthy();
		expect(view.queryByRole('button', { name: 'Stop' })).toBeNull();
		expect(view.getByRole('button', { name: 'Open on node-b' })).toBeTruthy();
		expect(running.sentFor('get_agent_session')).toHaveLength(1);
		expect(b.sent).toEqual([]);
	});

	it('asks the other instances about a session that is not moving once, not on every poll', async () => {
		const stored = storedSession({ status: 'running', updatedAt: Date.now() - 60_000 });
		const { a, b } = onCluster([stored]);
		show();
		await open();
		await waitFor(() => expect(b.sentFor('get_agent_session')).toHaveLength(1));
		vi.useFakeTimers();
		fireEvent.click(screen.getByRole('button', { name: /Refresh/ }));
		await act(() => vi.advanceTimersByTimeAsync(10));
		const [readsHere, readsThere] = [a, b].map((harper) => harper.sentFor('get_agent_session').length);
		await act(() => vi.advanceTimersByTimeAsync(20_000));
		expect(a.sentFor('get_agent_session').length).toBeGreaterThan(readsHere);
		expect(b.sentFor('get_agent_session')).toHaveLength(readsThere);
	});

	it('never says it stopped a run it did not reach', async () => {
		const { a } = onCluster([storedSession({ status: 'running', runInFlight: undefined })], {
			cancel_agent_run: () => {
				Object.assign(a.sessions[0], { status: 'aborted' });
				return { cancelled: true, signalledLiveRun: false };
			},
		});
		show();
		const view = await open();
		expect(view.getByText(/doesn't record which instance of the cluster is running it/)).toBeTruthy();
		fireEvent.click(view.getByRole('button', { name: 'Stop' }));
		expect(await view.findByText(/marked stopped, but node-a wasn't running it/)).toBeTruthy();
	});

	it.each([[60_000, 1], [3_600_000, 0]])(
		'before 5.4, offers to stop a run that may have outlived a stop %i ms ago: %i',
		async (ago, offered) => {
			onCluster([storedSession({ status: 'aborted', runInFlight: undefined, updatedAt: Date.now() - ago })]);
			show();
			expect((await open()).queryAllByRole('button', { name: 'Stop it here too' })).toHaveLength(offered);
		},
	);

	it("doesn't warn of a run elsewhere after stopping a session that was only waiting", async () => {
		const { a } = onCluster([waiting({ runInFlight: undefined })], {
			cancel_agent_run: () => {
				Object.assign(a.sessions[0], { status: 'aborted' });
				return { cancelled: true, signalledLiveRun: false };
			},
		});
		show();
		const view = await open();
		fireEvent.click(view.getByRole('button', { name: 'Stop' }));
		expect(await view.findByText('Stopped')).toBeTruthy();
		expect(view.queryByText(/wasn't running it/)).toBeNull();
	});

	it.each([
		['STOPPED', undefined, /isn't running/],
		['RUNNING', '5.1.9', /runs Harper 5\.1\.9/],
	])('says why an instance that is %s on %s has no agent', async (status, version, reason) => {
		const { b } = onCluster();
		state.cluster = { id: 'clu-1', instances: [member('ins-a'), member('ins-b', { status, version })] };
		show();
		await pick('node-b');
		expect(await screen.findByText(reason)).toBeTruthy();
		expect(b.sent).toEqual([]);
	});

	it('sends whoever may not update the cluster to an admin instead of the shared address', async () => {
		const { a, b, balancer } = onCluster();
		state.canUpdateCluster = false;
		show();
		expect(await screen.findByText(/needs permission to update this cluster/)).toBeTruthy();
		expect([...a.sent, ...b.sent, ...balancer.sent]).toEqual([]);
	});
});

describe('what leaves the page', () => {
	it('names every click for Datadog itself, and keeps nothing in storage or the log', async () => {
		const logged = [vi.spyOn(console, 'error'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'info')];
		const stored = vi.spyOn(Storage.prototype, 'setItem');
		alone([waiting()], {
			approve_agent_action: (sent) => {
				throw refusal(500, 'No pending approval', sent);
			},
		});
		const { container } = show();
		const view = await open();
		fireEvent.click(view.getByRole('button', { name: 'Approve' }));
		expect(await view.findByText('No pending approval')).toBeTruthy();
		for (const control of container.querySelectorAll('button, select, a, input, textarea')) {
			expect(control.closest('[data-dd-action-name]')?.getAttribute('data-dd-action-name')).toBe('Agent page');
		}
		expect(stored).not.toHaveBeenCalled();
		logged.forEach((log) => expect(log).not.toHaveBeenCalled());
	});
});

describe('polling', () => {
	const reads = (harper: Harper) => harper.sentFor('get_agent_session', 'list_agent_sessions').length;

	it.each([
		['completed', false, false],
		['running', true, true],
		['awaiting_approval', false, true],
	])('of a session that is %s: %s', async (status, runInFlight, polls) => {
		const harper = alone([waiting({ status, runInFlight })]);
		show();
		await open();
		await act(async () => {});
		vi.useFakeTimers();
		// The interval already set runs on the real clock, so a refresh starts it again on this one.
		fireEvent.click(screen.getByRole('button', { name: /Refresh/ }));
		await act(() => vi.advanceTimersByTimeAsync(10));
		const before = reads(harper);
		await act(() => vi.advanceTimersByTimeAsync(20_000));
		expect(reads(harper) > before).toBe(polls);
	});

	it('waits while the page is hidden', async () => {
		const harper = alone([waiting({ status: 'running', runInFlight: true })]);
		show();
		await open();
		vi.useFakeTimers();
		fireEvent.click(screen.getByRole('button', { name: /Refresh/ }));
		await act(() => vi.advanceTimersByTimeAsync(10));
		vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
		document.dispatchEvent(new Event('visibilitychange'));
		const before = reads(harper);
		await act(() => vi.advanceTimersByTimeAsync(20_000));
		expect(reads(harper)).toBe(before);
	});
});
