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
import { MutationCache, onlineManager, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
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
		versionReads: 0,
		unreachable: false,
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
		queryFn: async () => {
			state.versionReads++;
			if (state.unreachable) {
				throw new Error('no answer');
			}
			return { version: state.version };
		},
	}),
}));
vi.mock('@/features/cluster/queries/getClusterInfoQuery', () => ({
	getClusterInfoQueryOptions: (clusterId?: string | false) => ({
		queryKey: [clusterId],
		queryFn: async () => {
			if (state.unreachable) {
				throw new Error('no answer');
			}
			return state.cluster;
		},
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
const followUp = (fireAt: number) => [
	{ role: 'user', content: 'count the orders' },
	{ role: 'assistant', toolCalls: [{ id: 't-1', name: 'schedule_followup', arguments: { delayMs: 600_000 } }] },
	{ role: 'tool', toolCallId: 't-1', content: JSON.stringify({ ok: true, result: { id: 'f-1', fireAt } }) },
];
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
		versionReads: 0,
		unreachable: false,
		cluster: undefined,
	});
	vi.spyOn(console, 'debug').mockImplementation(() => undefined);
});

afterEach(() => {
	cleanup();
	onlineManager.setOnline(true);
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe('who sees the agent, and where', () => {
	it('is for super users only, and asks Harper nothing for anyone else', async () => {
		const harper = alone();
		state.canManage = false;
		show();
		expect(await screen.findByText('Studio shows the agent to super users only.')).toBeTruthy();
		expect([harper.sent, state.versionReads]).toEqual([[], 0]);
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
		expect(screen.getByText(/The agent was switched off on this instance after Harper started/)).toBeTruthy();
		expect(screen.getAllByRole('link', { name: 'Config > AI Models' })[0].getAttribute('href')).toBe(
			'/config/ai-models',
		);
	});

	it('takes no request while it is switched off', async () => {
		alone([storedSession()], { get_agent_config: () => ({ enabled: false }) });
		show();
		await screen.findByText(/The agent was switched off/);
		fireEvent.change(screen.getByLabelText('What should the agent do?'), { target: { value: 'count' } });
		expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Start session' }).disabled).toBe(true);
		const view = await open();
		fireEvent.change(view.getByLabelText('Continue this session'), { target: { value: 'go on' } });
		expect(view.getByRole<HTMLButtonElement>('button', { name: 'Send' }).disabled).toBe(true);
	});

	it.each([
		["a cluster's page", {}, {}, 0],
		["an instance's page", { instanceId: 'ins-a' }, {}, 0],
		["an instance's page, self-hosted", { instanceId: 'ins-a' }, { plans: [{ planId: 'self-hosted-1' }] }, 1],
	])("sends nobody on Fabric to a setting they can't change: %s", async (_, params, cluster, links) => {
		onCluster([], {
			list_agent_sessions: (sent) => {
				throw refusal(400, "Operation 'list_agent_sessions' not found", sent);
			},
		});
		Object.assign(state.params, params);
		Object.assign(state.cluster as object, cluster);
		show();
		expect(await screen.findByText('The agent is off on node-a.')).toBeTruthy();
		expect(screen.queryAllByText(/doesn't change this setting on Fabric\. Contact Harper support/)).toHaveLength(
			1 - links,
		);
		expect(screen.queryAllByRole('link', { name: 'Config > Overview' })).toHaveLength(links);
	});

	it("doesn't send anyone on Fabric to a config file for a model", async () => {
		onCluster([storedSession({ status: 'error', lastError: 'No model' })], { get_configuration: () => ({}) });
		state.cluster = { id: 'clu-1', instances: ['ins-a', 'ins-b'].map((id) => member(id, { version: '5.3.7' })) };
		show();
		const view = await open();
		await screen.findByText(/has no generative model named/);
		expect(screen.getAllByText(/Setting up a model in Studio needs Harper 5\.4 or later/)).toHaveLength(2);
		expect(view.getByText(/Setting up a model in Studio needs/)).toBeTruthy();
		expect(screen.queryByText(/section of the config file/)).toBeNull();
	});

	it("tells whom the agent acts as, and that sessions aren't private to whoever started them", async () => {
		alone([], { get_agent_config: () => ({ enabled: true, user: 'ops', allowDestructive: true, autoApprove: true }) });
		show();
		expect((await screen.findByText(/The agent acts as the Harper user/)).textContent).toMatch(/user ops, not as you/);
		expect(screen.getByText(/run without asking anyone/)).toBeTruthy();
		expect(screen.getByRole('link', { name: 'MCP server' }).getAttribute('href')).toBe('/config/mcp');
		expect(screen.getByText(/Every super user can read, .* any session here, .* So can anyone whose role allows/))
			.toBeTruthy();
	});

	it.each<[string, () => void, () => void, RegExp]>([
		[
			'the version of an instance that was upgraded',
			() => {
				alone();
				state.version = '5.1.9';
			},
			() => {
				state.version = '5.4.6';
			},
			/This instance runs 5\.1\.9/,
		],
		[
			'the version it could not read',
			() => {
				alone();
				state.unreachable = true;
			},
			() => {
				state.unreachable = false;
			},
			/version could not be read/,
		],
		[
			'the instances of a cluster it could not list',
			() => {
				onCluster();
				state.unreachable = true;
			},
			() => {
				state.unreachable = false;
			},
			/instances could not be listed/,
		],
		[
			'the instances of a cluster once one has started',
			() => {
				onCluster();
				state.cluster = { id: 'clu-1', instances: [member('ins-a', { status: 'STOPPED' })] };
			},
			() => {
				state.cluster = { id: 'clu-1', instances: [member('ins-a')] };
			},
			/isn't running/,
		],
	])('reads %s again on Refresh', async (_what, before, change, notice) => {
		before();
		show();
		expect(await screen.findByText(notice)).toBeTruthy();
		change();
		fireEvent.click(screen.getByRole('button', { name: /Refresh/ }));
		expect(await screen.findByLabelText('What should the agent do?')).toBeTruthy();
	});

	it.each([['5.3.7', 1], ['5.4.6', 0]])(
		'on %s, says how far its settings can be trusted: %i',
		async (version, said) => {
			alone();
			state.version = version;
			show();
			await screen.findByText(/The agent acts as the Harper user/);
			expect(screen.queryAllByText(/This is what the config file says/)).toHaveLength(said);
		},
	);

	it("says that it doesn't know whom the agent acts as when it can't read that", async () => {
		alone([storedSession()], {
			get_configuration: (sent) => {
				throw refusal(500, 'The config file is unreadable', sent);
			},
		});
		show();
		expect(await screen.findByText(/can't say which user the agent acts as.*The config file is unreadable/))
			.toBeTruthy();
		expect(screen.queryByText(/The agent acts as/)).toBeNull();
		expect(await sessionList()).toBeTruthy();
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

	it('keeps the request and the reason on screen when the session turns out to be running', async () => {
		const stored = storedSession();
		alone([stored], {
			agent_prompt: (sent) => {
				Object.assign(stored, { status: 'running', runInFlight: true });
				throw refusal(409, 'Session s-1 is running', sent, { code: 'AGENT_SESSION_BUSY', retryable: true });
			},
		});
		show();
		const view = await open();
		fireEvent.change(view.getByLabelText('Continue this session'), { target: { value: 'go on' } });
		fireEvent.click(view.getByRole('button', { name: 'Send' }));
		expect(await view.findByText('Working…')).toBeTruthy();
		expect(view.getByLabelText<HTMLTextAreaElement>('Continue this session').value).toBe('go on');
		expect(view.getByText('Session s-1 is running')).toBeTruthy();
		expect(view.getByRole<HTMLButtonElement>('button', { name: 'Send' }).disabled).toBe(true);
	});

	it('says that a finished one starts again by itself, and cancels that', async () => {
		const harper = alone([storedSession({ messages: followUp(Date.now() + 600_000) })], {
			cancel_agent_run: () => ({ cancelled: false, signalledLiveRun: false }),
		});
		show();
		const view = await open();
		// The time, since how long until then stops being true while the page is open.
		expect(view.getByText(/asked Harper to start this session again/).textContent).toMatch(/Next run: .*\d:\d\d:\d\d/);
		fireEvent.click(view.getByRole('button', { name: 'Cancel it' }));
		expect(await view.findByText(/No follow-up for this session is waiting on this instance any more/)).toBeTruthy();
		expect(harper.sentFor('cancel_agent_run')).toEqual([{ operation: 'cancel_agent_run', session_id: 's-1' }]);
		expect(view.queryByRole('button', { name: 'Cancel it' })).toBeNull();
	});

	it("remembers a cancelled follow-up, which stays in Harper's record, after another session was open", async () => {
		alone([
			storedSession({ messages: followUp(Date.now() + 600_000) }),
			storedSession({ session_id: 's-2', messages: [{ role: 'user', content: 'something else' }] }),
		], { cancel_agent_run: () => ({ cancelled: false, signalledLiveRun: false }) });
		show();
		fireEvent.click((await open()).getByRole('button', { name: 'Cancel it' }));
		await screen.findByText(/No follow-up for this session is waiting/);
		await open('something else');
		expect(screen.queryByText(/No follow-up for this session is waiting/)).toBeNull();
		const again = await open();
		expect(again.getByText(/No follow-up for this session is waiting/)).toBeTruthy();
		expect(again.queryByText(/asked Harper to start this session again/)).toBeNull();
	});

	it('that was stopped has no follow-up left, where the stop can only have reached the process that keeps it', async () => {
		alone([storedSession({ status: 'aborted', messages: followUp(Date.now() + 600_000) })]);
		show();
		const view = await open();
		expect(view.getByText('Stopped')).toBeTruthy();
		expect(view.queryByText(/start this session again/)).toBeNull();
	});

	it("can't have its follow-up cancelled while a request is on its way, whose run that would stop", async () => {
		alone([storedSession({ messages: followUp(Date.now() + 600_000) })], { agent_prompt: () => new Promise(() => {}) });
		show();
		const view = await open();
		fireEvent.change(view.getByLabelText('Continue this session'), { target: { value: 'go on' } });
		fireEvent.click(view.getByRole('button', { name: 'Send' }));
		await waitFor(() => expect(view.getByRole<HTMLButtonElement>('button', { name: 'Cancel it' }).disabled).toBe(true));
	});

	it('takes no request while a cancel is on its way', async () => {
		alone([storedSession({ messages: followUp(Date.now() + 600_000) })], {
			cancel_agent_run: () => new Promise(() => {}),
		});
		show();
		const view = await open();
		fireEvent.change(view.getByLabelText('Continue this session'), { target: { value: 'go on' } });
		fireEvent.click(view.getByRole('button', { name: 'Cancel it' }));
		await waitFor(() => expect(view.getByRole<HTMLButtonElement>('button', { name: 'Send' }).disabled).toBe(true));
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
		expect(view.getByText(/This session isn't running on this instance/)).toBeTruthy();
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

	it("leaves out none of the agent's words that Markdown can't show", async () => {
		const table = `| a | b |\n| - | - |\n${'| cell | cell |\n'.repeat(2_600)}`;
		alone([storedSession({
			messages: [
				{ role: 'user', content: 'count the orders' },
				{ role: 'assistant', content: 'Set the port to <port> and use it.' },
				{ role: 'assistant', content: table },
			],
		})]);
		show();
		const view = await open();
		expect(await view.findByText('Set the port to <port> and use it.')).toBeTruthy();
		expect(await view.findByText(/Studio doesn't draw this Markdown/)).toBeTruthy();
		expect(view.getAllByRole('article').at(-1)!.textContent).toContain(table);
	});

	it('takes the focus when it is opened', async () => {
		alone([storedSession()]);
		show();
		await open();
		await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Session' })));
	});

	it('keeps an unanswered request, and the warning about it, while a session is looked at', async () => {
		alone([storedSession()], {
			agent_prompt: (sent) => {
				throw noAnswer(sent);
			},
		});
		show();
		const box = await screen.findByLabelText<HTMLTextAreaElement>('What should the agent do?');
		fireEvent.change(box, { target: { value: 'drop the old orders' } });
		fireEvent.click(screen.getByRole('button', { name: 'Start session' }));
		await screen.findByText(/before you send it again, or it may run twice/);
		await open();
		expect(screen.queryByRole('button', { name: 'Start session' })).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'New session' }));
		expect(screen.getByRole('button', { name: 'Start session' })).toBeTruthy();
		expect(screen.getByText(/before you send it again, or it may run twice/)).toBeTruthy();
		expect(screen.getByLabelText<HTMLTextAreaElement>('What should the agent do?').value).toBe('drop the old orders');
	});

	it('before 5.4, says that a stopped session may still be carrying out what was approved', async () => {
		alone([waiting({
			status: 'aborted',
			runInFlight: undefined,
			messages: [
				{ role: 'user', content: 'count the orders' },
				{ role: 'assistant', toolCalls: [{ id: 't-1', name: approval.toolName, arguments: approval.arguments }] },
			],
			pendingApprovals: [{ ...approval, toolCallId: 't-1', resolved: true, approved: true }],
		})]);
		show();
		expect((await open()).getByText(/it may still be running, or it runs when this session is continued/)).toBeTruthy();
	});
});

it('draws a long tool result in steps', async () => {
	const content = `${'a'.repeat(50_000)}END OF THE FIRST STEP`;
	alone([storedSession({ messages: [{ role: 'user', content: 'count the orders' }, { role: 'tool', content }] })]);
	show();
	const view = await open();
	expect(view.getByText('This is the first 50,000 of 50,021 characters.')).toBeTruthy();
	expect(view.queryByText(/END OF THE FIRST STEP/)).toBeNull();
	fireEvent.click(view.getByRole('button', { name: 'Show more' }));
	expect(view.getByText(/END OF THE FIRST STEP/)).toBeTruthy();
	expect(view.queryByRole('button', { name: 'Show more' })).toBeNull();
});

it("doesn't split a character where a long tool result is cut", async () => {
	const content = `${'a'.repeat(49_999)}\u{1F600}`;
	alone([storedSession({ messages: [{ role: 'user', content: 'count the orders' }, { role: 'tool', content }] })]);
	show();
	const view = await open();
	expect(view.getByText('This is the first 49,999 of 50,001 characters.')).toBeTruthy();
	expect(view.queryByText(/U\+D83D/)).toBeNull();
});

describe('the end of the conversation', () => {
	// jsdom does no layout, so the tests say how tall the content is, and when the browser reports that it changed.
	let height = 0;
	const observers: (() => void)[] = [];
	const report = () => act(() => observers.forEach((observer) => observer()));

	beforeEach(() => {
		observers.length = 0;
		vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(() => height);
		vi.stubGlobal(
			'ResizeObserver',
			class {
				constructor(observer: () => void) {
					observers.push(observer);
				}
				observe() {}
				disconnect() {}
			},
		);
	});
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	async function openLog() {
		const toolCalls = [{ id: 't-1', name: 'describe_all', arguments: {} }];
		alone([
			storedSession({ messages: [{ role: 'user', content: 'count the orders' }, { role: 'assistant', toolCalls }] }),
		]);
		show();
		const view = await open();
		height = 900;
		report();
		const log = view.getByRole('log');
		expect(log.scrollTop).toBe(900);
		return { log, call: view.getByRole('button', { name: /describe_all/ }) };
	}

	it('is scrolled to when a reply is drawn, though its message arrived before', async () => {
		const { log } = await openLog();
		// The browser reports the last scroll only now, when there is more below it.
		height = 1500;
		fireEvent.scroll(log);
		report();
		expect(log.scrollTop).toBe(1500);
	});

	it('is left alone while someone reads further up, and followed again once they are back', async () => {
		const { log } = await openLog();
		fireEvent.scroll(log);
		log.scrollTop = 200;
		fireEvent.scroll(log);
		log.scrollTop = 300;
		fireEvent.scroll(log);
		height = 1500;
		report();
		expect(log.scrollTop).toBe(300);
		log.scrollTop = 1500;
		fireEvent.scroll(log);
		height = 2000;
		report();
		expect(log.scrollTop).toBe(2000);
	});

	it('is left alone while a tool call is open, and followed again once it is closed', async () => {
		const { log, call } = await openLog();
		fireEvent.click(call);
		height = 1500;
		report();
		expect(log.scrollTop).toBe(900);
		fireEvent.click(call);
		height = 900;
		await act(() => new Promise((resolve) => requestAnimationFrame(resolve)));
		height = 1200;
		report();
		expect(log.scrollTop).toBe(1200);
	});
});

describe('an approval', () => {
	it('shows every input whole, with what would not show drawn as its code', async () => {
		const content = `safe\u202Eexe\u200B\n${'long line\n'.repeat(500)}last line`;
		alone([waiting({ pendingApprovals: [{ ...approval, arguments: { path: 'a.js', content } }] })]);
		show();
		const card = within((await open()).getByRole('region', { name: /The agent wants to run/ }));
		expect(card.getByText(/A character that doesn't show is drawn as its code/)).toBeTruthy();
		expect(card.getByText('U+202E')).toBeTruthy();
		const drawn = card.getByText(/last line/);
		expect(drawn.textContent).toBe(content.replace('\u202E', 'U+202E').replace('\u200B', 'U+200B'));
		expect(drawn.closest('[class*="overflow-y"], [class*="line-clamp"], [class*="max-h"]')).toBeNull();
	});

	it.each([['path', 'path', 0], ['content ', '"content "', 1], ['\u0441ontent', '"\u0441ontent"', 1]])(
		'shows an input named %j as %s',
		async (name, drawn, warnings) => {
			alone([waiting({ pendingApprovals: [{ ...approval, arguments: { [name]: 'x' } }] })]);
			show();
			const card = within((await open()).getByRole('region', { name: /The agent wants to run/ }));
			expect(card.getByText(drawn, { normalizer: (text) => text })).toBeTruthy();
			expect(card.queryAllByText(/An input name in quotes/)).toHaveLength(warnings);
		},
	);

	it("isn't sent later when it was answered without a connection", async () => {
		const harper = alone([waiting()], { approve_agent_action: () => ({}) });
		show();
		const view = await open();
		const offline = vi.spyOn(harper.sessions, 'find').mockImplementation(() => {
			throw new Error('Network Error');
		});
		onlineManager.setOnline(false);
		fireEvent.click(view.getByRole('button', { name: 'Approve' }));
		expect(await view.findByText(/Your answer wasn't sent/)).toBeTruthy();
		offline.mockRestore();
		act(() => onlineManager.setOnline(true));
		await waitFor(() => expect(harper.sentFor('get_agent_session').length).toBeGreaterThan(2));
		expect(harper.sentFor('approve_agent_action')).toEqual([]);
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
		expect(view.getByText("This session has moved on, so your answer wasn't sent.")).toBeTruthy();
		expect(harper.sentFor('approve_agent_action')).toEqual([]);
	});

	it("still says why an answer wasn't sent once someone else's has taken its action off the screen", async () => {
		const harper = alone([waiting()], { approve_agent_action: () => ({}) });
		show();
		const view = await open();
		Object.assign(harper.sessions[0], {
			status: 'completed',
			pendingApprovals: [{ ...approval, resolved: true, approved: false, consumed: true }],
		});
		fireEvent.click(view.getByRole('button', { name: 'Approve' }));
		expect(await view.findByText('Finished')).toBeTruthy();
		expect(view.queryByRole('button', { name: 'Approve' })).toBeNull();
		expect(view.getByText("This session has moved on, so your answer wasn't sent.")).toBeTruthy();
		expect(harper.sentFor('approve_agent_action')).toEqual([]);
	});

	it("says that an answer may not have arrived, though its action isn't waiting any more", async () => {
		const harper = alone([waiting()], {
			approve_agent_action: (sent) => {
				throw noAnswer(sent);
			},
			get_agent_session: (sent) => {
				if (harper.sentFor('approve_agent_action').length === 1 && !read) {
					read = true;
					throw noAnswer(sent);
				}
				return harper.sessions[0];
			},
		});
		let read = false;
		show();
		const view = await open();
		fireEvent.click(view.getByRole('button', { name: 'Approve' }));
		expect(await view.findByText(/couldn't confirm whether your answer arrived\. If this action is still/))
			.toBeTruthy();
		Object.assign(harper.sessions[0], {
			status: 'completed',
			pendingApprovals: [{ ...approval, resolved: true, approved: false, consumed: true }],
		});
		fireEvent.click(screen.getByRole('button', { name: /Refresh/ }));
		expect(await view.findByText(/The conversation shows whether the action was approved or denied/)).toBeTruthy();
	});

	it('drops why an earlier answer failed once something else is asked', async () => {
		const harper = alone([waiting()], {
			approve_agent_action: () => ({}),
			cancel_agent_run: () => {
				Object.assign(harper.sessions[0], { status: 'aborted' });
				return { signalledLiveRun: false };
			},
		});
		show();
		const view = await open();
		harper.sessions[0].pendingApprovals = [{ ...approval, id: 'a-2' }];
		fireEvent.click(view.getByRole('button', { name: 'Approve' }));
		expect(await view.findByText(/This session has moved on/)).toBeTruthy();
		fireEvent.click(view.getByRole('button', { name: 'Stop' }));
		expect(await view.findByText('Stopped')).toBeTruthy();
		expect(view.queryByText(/This session has moved on/)).toBeNull();
	});

	it("can't be answered while a stop is on its way", async () => {
		alone([waiting()], { cancel_agent_run: () => new Promise(() => {}) });
		show();
		const view = await open();
		fireEvent.click(view.getByRole('button', { name: 'Stop' }));
		await waitFor(() =>
			expect(['Approve', 'Deny'].map((name) => view.getByRole<HTMLButtonElement>('button', { name }).disabled))
				.toEqual([true, true])
		);
	});

	it('can be followed by a stop, which waits for the answer and still says how it went', async () => {
		let arrive = () => {};
		const harper = alone([waiting()], {
			approve_agent_action: () => new Promise((resolve) => (arrive = () => resolve({}))),
			cancel_agent_run: (sent) => {
				throw refusal(500, 'Could not stop it', sent);
			},
		});
		show();
		const view = await open();
		fireEvent.click(view.getByRole('button', { name: 'Approve' }));
		await waitFor(() => expect(harper.sentFor('approve_agent_action')).toHaveLength(1));
		fireEvent.click(view.getByRole('button', { name: 'Stop' }));
		expect((await view.findByRole<HTMLButtonElement>('button', { name: 'Stopping…' })).disabled).toBe(true);
		expect(harper.sentFor('cancel_agent_run')).toEqual([]);
		await act(async () => arrive());
		expect(await view.findByText('Could not stop it')).toBeTruthy();
		expect(harper.sentFor('cancel_agent_run')).toHaveLength(1);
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
		expect([balancer.sent, state.versionReads]).toEqual([[], 0]);
		// The cluster record already says there are others.
		expect(a.sentFor('cluster_status')).toEqual([]);
	});

	it.each([
		['nothing can say whether one still runs it', { runInFlight: undefined }, true],
		['every other instance says it is not running it', { runInFlight: false }, false],
	])('asks before continuing a stopped session when %s', async (_, there, asks) => {
		const stored = storedSession({ status: 'aborted' });
		const { a } = onCluster([stored], { agent_prompt: () => ({ session_id: 's-1' }) });
		state.harpers.set('ins-b', fakeAgentHarper([{ ...stored, ...there }], copied));
		show();
		const view = await open();
		fireEvent.change(view.getByLabelText('Continue this session'), { target: { value: 'go on' } });
		const send = view.getByRole<HTMLButtonElement>('button', { name: 'Send' });
		await waitFor(() => expect(view.queryAllByRole('checkbox')).toHaveLength(asks ? 1 : 0));
		expect(send.disabled).toBe(asks);
		if (asks) {
			fireEvent.click(view.getByRole('checkbox', { name: 'Continue this session on node-a' }));
		}
		fireEvent.click(send);
		await waitFor(() => expect(a.sentFor('agent_prompt')).toHaveLength(1));
	});

	it("asks before continuing a stopped session while one instance can't be asked, whatever the others say", async () => {
		const stored = storedSession({ status: 'aborted' });
		onCluster([stored]);
		const b = fakeAgentHarper([{ ...stored, runInFlight: false }], copied);
		state.harpers.set('ins-b', b);
		const failed = fakeAgentHarper([stored], copied);
		state.harpers.set('ins-c', failed);
		state.cluster = {
			id: 'clu-1',
			instances: [...['ins-a', 'ins-b'].map((id) => member(id)), member('ins-c', { status: 'ERROR' })],
		};
		show();
		const view = await open();
		fireEvent.change(view.getByLabelText('Continue this session'), { target: { value: 'go on' } });
		await waitFor(() => expect(b.sentFor('get_agent_session')).toHaveLength(1));
		await act(async () => {});
		expect(view.getByRole('checkbox', { name: 'Continue this session on node-a' })).toBeTruthy();
		expect(failed.sent).toEqual([]);
	});

	it('takes no request for a stopped session that another instance is still running, and leads there', async () => {
		const stored = storedSession({ status: 'aborted' });
		onCluster([stored]);
		state.harpers.set('ins-b', fakeAgentHarper([{ ...stored, runInFlight: true }], copied));
		show();
		const view = await open();
		expect(await view.findByText(/node-b is still running this session/)).toBeTruthy();
		expect(view.queryByLabelText('Continue this session')).toBeNull();
		expect(view.getByRole('button', { name: 'Open on node-b' })).toBeTruthy();
	});

	it("follows another instance's run of a stopped session to its end, and then takes a request again", async () => {
		const stored = storedSession({ status: 'aborted' });
		const { a } = onCluster([stored]);
		const there = { ...stored, runInFlight: true };
		const other = fakeAgentHarper([there], {
			...copied,
			get_agent_session: () => new Promise((resolve) => setTimeout(() => resolve({ ...there }), 1_000)),
		});
		state.harpers.set('ins-b', other);
		vi.useFakeTimers({ shouldAdvanceTime: true });
		show();
		const view = await open();
		await act(() => vi.advanceTimersByTimeAsync(1_100));
		expect(view.getByText(/node-b is still running this session/)).toBeTruthy();
		await act(() => vi.advanceTimersByTimeAsync(5_000));
		// Still said while it is asked again, so the form doesn't come and go.
		expect(other.sentFor('get_agent_session')).toHaveLength(2);
		expect(view.getByText(/node-b is still running this session/)).toBeTruthy();
		await act(() => vi.advanceTimersByTimeAsync(1_000));
		there.runInFlight = false;
		stored.messages = [...stored.messages, { role: 'assistant', content: 'the last words' }];
		await act(() => vi.advanceTimersByTimeAsync(7_000));
		expect(await view.findByText('the last words')).toBeTruthy();
		expect(view.queryByText(/still running this session/)).toBeNull();
		expect(view.getByLabelText('Continue this session')).toBeTruthy();
		const reads = [a, other].map((harper) => harper.sentFor('get_agent_session').length);
		await act(() => vi.advanceTimersByTimeAsync(20_000));
		expect([a, other].map((harper) => harper.sentFor('get_agent_session').length)).toEqual(reads);
	});

	it.each([
		['stopped', [member('ins-a', { status: 'STOPPED' }), member('ins-b')]],
		['removed', [member('ins-b'), member('ins-c')]],
	])('can go on without the instance that ran it, once that one is %s', async (_, instances) => {
		const stored = storedSession({ status: 'running', runInFlight: true });
		onCluster([stored]);
		state.harpers.set('ins-c', fakeAgentHarper([stored], copied));
		show();
		await open();
		Object.assign(stored, waiting());
		await pick('node-b');
		const view = await open();
		expect(view.getByText(/node-a asked for this approval, so answer it there/)).toBeTruthy();
		state.cluster = { id: 'clu-1', instances };
		fireEvent.click(screen.getByRole('button', { name: /Refresh/ }));
		expect(await view.findByText("Last ran on node-a, which can't be reached now")).toBeTruthy();
		fireEvent.click(await view.findByRole('checkbox', { name: 'Continue this session on node-b' }));
		await waitFor(() => expect(view.getByRole<HTMLButtonElement>('button', { name: 'Approve' }).disabled).toBe(false));
	});

	it("can go on from an instance's own page too, once the one that ran it is stopped", async () => {
		const stored = storedSession({ status: 'running', updatedAt: Date.now() - 60_000 });
		onCluster([stored]);
		state.params = { ...state.params, instanceId: 'ins-b' };
		state.harpers.set('ins-a', fakeAgentHarper([{ ...stored, runInFlight: true }], copied));
		show();
		const view = await open();
		expect(await view.findByText(/node-a is running this session/)).toBeTruthy();
		expect(view.queryByRole('button', { name: 'Stop' })).toBeNull();
		state.cluster = { id: 'clu-1', instances: [member('ins-a', { status: 'STOPPED' }), member('ins-b')] };
		fireEvent.click(screen.getByRole('button', { name: /Refresh/ }));
		expect(await view.findByText("Last ran on node-a, which can't be reached now")).toBeTruthy();
		expect(view.getByRole('button', { name: 'Stop' })).toBeTruthy();
	});

	it('asks the other instances whether the run is still going before it takes an answer', async () => {
		const stored = waiting();
		onCluster([stored]);
		let tell = () => {};
		state.harpers.set(
			'ins-b',
			fakeAgentHarper([stored], {
				...copied,
				get_agent_session: () => new Promise((resolve) => (tell = () => resolve({ ...stored, runInFlight: true }))),
			}),
		);
		show();
		const view = await open();
		fireEvent.click(view.getByRole('checkbox'));
		expect(view.getByText(/Asking the other instances/)).toBeTruthy();
		expect(view.getByRole<HTMLButtonElement>('button', { name: 'Approve' }).disabled).toBe(true);
		await act(async () => tell());
		expect(await view.findByText(/node-b asked for this approval/)).toBeTruthy();
		expect(['Approve', 'Stop'].map((name) => view.queryByRole('button', { name }))).toEqual([null, null]);
	});

	it("doesn't hold an answer back for an instance that doesn't answer", async () => {
		const stored = waiting();
		let tries = 0;
		onCluster([stored]);
		state.harpers.set(
			'ins-b',
			fakeAgentHarper([stored], {
				...copied,
				get_agent_session: (sent) => {
					if (tries++ > 0) {
						return new Promise(() => {});
					}
					throw noAnswer(sent);
				},
			}),
		);
		show();
		const view = await open();
		fireEvent.click(view.getByRole('checkbox'));
		await waitFor(() => expect(view.getByRole<HTMLButtonElement>('button', { name: 'Approve' }).disabled).toBe(false));
	});

	it('offers neither a stop nor a request on another instance while an answer is becoming a run', async () => {
		const stored = storedSession({ status: 'running', runInFlight: true });
		onCluster([stored]);
		show();
		await open();
		Object.assign(stored, { status: 'idle', runInFlight: false });
		await pick('node-b');
		const view = await open();
		expect(view.getByText(/node-a is running this session/)).toBeTruthy();
		expect(view.queryByRole('button', { name: 'Stop' })).toBeNull();
		expect(view.queryByLabelText('Continue this session')).toBeNull();
	});

	it.each([
		['is asked again', () => new Promise(() => {})],
		['cannot be asked again', (sent: { operation: string }) => {
			throw refusal(403, 'Not allowed', sent);
		}],
	])("doesn't take an instance's earlier word that it isn't running a session while it %s", async (_, later) => {
		const stored = storedSession();
		let next: ((sent: { operation: string }) => unknown) | undefined;
		onCluster([stored]);
		state.harpers.set(
			'ins-b',
			fakeAgentHarper([stored], {
				...copied,
				get_agent_session: (sent) => next ? next(sent) : stored,
			}),
		);
		Object.assign(stored, { status: 'running', updatedAt: Date.now() - 60_000 });
		show();
		const before = await open();
		await waitFor(() => expect(before.queryByText(/Another instance of the cluster may be running it/)).toBeNull());
		next = later;
		await pick('node-b');
		await pick('node-a');
		const view = await open();
		await act(async () => {});
		expect(view.getByText(/Another instance of the cluster may be running it/)).toBeTruthy();
	});

	it('asks the others again once the session has changed, whatever they said about it before', async () => {
		const stored = storedSession({ status: 'aborted' });
		const { b } = onCluster([stored]);
		const there = { ...stored };
		state.harpers.set('ins-b', { ...fakeAgentHarper([there], copied), sentFor: b.sentFor });
		show();
		const view = await open();
		await waitFor(() => expect(view.queryByRole('checkbox')).toBeNull());
		const messages = [...stored.messages, { role: 'user', content: 'from elsewhere' }];
		Object.assign(stored, { status: 'running', updatedAt: Date.now() - 60_000, messages });
		Object.assign(there, stored, { runInFlight: true });
		document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
		expect(await view.findByText(/node-b is running this session/)).toBeTruthy();
	});

	it('asks the others again on Refresh', async () => {
		const stored = storedSession({ status: 'aborted' });
		const there = { ...stored };
		const { b } = onCluster([stored]);
		state.harpers.set('ins-b', { ...fakeAgentHarper([there], copied), sentFor: b.sentFor });
		show();
		const view = await open();
		await waitFor(() => expect(view.queryByRole('checkbox')).toBeNull());
		Object.assign(there, { runInFlight: true });
		fireEvent.click(screen.getByRole('button', { name: /Refresh/ }));
		expect(await view.findByText(/node-b is still running this session/)).toBeTruthy();
	});

	it("takes no word from an instance on a Harper that can't say whether it runs a session", async () => {
		const stored = storedSession({ status: 'running', updatedAt: Date.now() - 60_000 });
		onCluster([stored]);
		const older = fakeAgentHarper([{ ...stored, runInFlight: undefined }], copied);
		state.harpers.set('ins-b', older);
		show();
		const view = await open();
		await waitFor(() => expect(older.sentFor('get_agent_session')).toHaveLength(1));
		await act(async () => {});
		expect(view.getByText(/Another instance of the cluster may be running it/)).toBeTruthy();
	});

	it('warns that a session stopped from another instance still starts again, and asks before a request', async () => {
		const stored = storedSession({ status: 'aborted', messages: followUp(Date.now() + 600_000) });
		const { b } = onCluster([stored], { cancel_agent_run: () => ({ cancelled: false, signalledLiveRun: false }) });
		show();
		const view = await open();
		await waitFor(() => expect(b.sentFor('get_agent_session')).toHaveLength(1));
		await act(async () => {});
		expect(view.getByText(/Only a stop sent to the instance that ran this session cancels that/)).toBeTruthy();
		fireEvent.change(view.getByLabelText('Continue this session'), { target: { value: 'go on' } });
		expect(view.getByText(/If another one starts it again, as the agent asked/)).toBeTruthy();
		expect(view.getByRole<HTMLButtonElement>('button', { name: 'Send' }).disabled).toBe(true);
		fireEvent.click(view.getByRole('button', { name: 'Cancel it on node-a' }));
		expect(await view.findByText(/If another instance ran the session, cancel it there too/)).toBeTruthy();
		expect(view.getByRole('checkbox', { name: 'Continue this session on node-a' })).toBeTruthy();
	});

	it("doesn't rule out a run elsewhere when the cluster lists no other instance to ask", async () => {
		onCluster([storedSession({ status: 'running', updatedAt: Date.now() - 60_000 })]);
		state.cluster = { id: 'clu-1', instances: [member('ins-a'), member('ins-b', { status: 'TERMINATING' })] };
		show();
		expect((await open()).getByText(/Another instance of the cluster may be running it/)).toBeTruthy();
	});

	it("can't leave for another instance while a stop is on its way", async () => {
		const stored = storedSession({ status: 'running', runInFlight: true });
		onCluster([stored], { cancel_agent_run: () => new Promise(() => {}) });
		show();
		await open();
		Object.assign(stored, waiting());
		await pick('node-b');
		const view = await open();
		fireEvent.click(view.getByRole('button', { name: 'Stop' }));
		await waitFor(() =>
			expect(view.getByRole<HTMLButtonElement>('button', { name: 'Open on node-a' }).disabled).toBe(true)
		);
	});

	it("asks the cluster's other instances from an instance's own page too", async () => {
		const stored = storedSession({ status: 'running', updatedAt: Date.now() - 60_000 });
		const { balancer } = onCluster([stored]);
		state.params = { ...state.params, instanceId: 'ins-a' };
		state.harpers.set('ins-b', fakeAgentHarper([{ ...stored, runInFlight: true }], copied));
		show();
		const view = await open();
		expect(await view.findByText(/node-b is running this session/)).toBeTruthy();
		expect(view.queryByRole('button', { name: 'Stop' })).toBeNull();
		expect(view.getByText('Open the Agent page of node-b to do that.')).toBeTruthy();
		expect(balancer.sent).toEqual([]);
	});

	it("doesn't count its own instance among those it asked", async () => {
		onCluster([storedSession({ status: 'running', updatedAt: Date.now() - 60_000 })]);
		state.cluster = { id: 'clu-1', instances: [member('ins-a'), member('ins-b', { status: 'TERMINATING' })] };
		state.params = { ...state.params, instanceId: 'ins-a' };
		show();
		const view = await open();
		await act(async () => {});
		expect(view.getByText(/Another instance of the cluster may be running it/)).toBeTruthy();
	});

	it("names an instance by its id when the cluster's record doesn't have it", async () => {
		onCluster();
		state.cluster = { id: 'clu-1', instances: [] };
		state.params = { ...state.params, instanceId: 'ins-a' };
		show();
		expect(await screen.findByText('Runs on ins-a')).toBeTruthy();
	});

	it.each([
		['may not update the cluster', () => (state.canUpdateCluster = false)],
		[
			'has a self-hosted cluster',
			() => (state.cluster = { ...state.cluster as object, plans: [{ planId: 'self-hosted-free' }] }),
		],
	])("asks no other instance from an instance's own page for someone who %s", async (_, change) => {
		const { b } = onCluster([storedSession({ status: 'running', updatedAt: Date.now() - 60_000 })]);
		state.params = { ...state.params, instanceId: 'ins-a' };
		change();
		show();
		expect((await open()).getByText(/Another instance of the cluster may be running it/)).toBeTruthy();
		expect(b.sent).toEqual([]);
	});

	it('asks before a request runs beside a follow-up that another instance may start', async () => {
		const { a } = onCluster([storedSession({ messages: followUp(Date.now() + 600_000) })], {
			agent_prompt: () => ({ session_id: 's-1' }),
		});
		show();
		const view = await open();
		fireEvent.change(view.getByLabelText('Continue this session'), { target: { value: 'go on' } });
		const send = view.getByRole<HTMLButtonElement>('button', { name: 'Send' });
		expect(send.disabled).toBe(true);
		expect(view.getByText(/If another one starts it again, as the agent asked/)).toBeTruthy();
		fireEvent.click(view.getByRole('checkbox', { name: 'Continue this session on node-a' }));
		fireEvent.click(send);
		await waitFor(() => expect(a.sentFor('agent_prompt')).toHaveLength(1));
	});

	it.each([['completed', 0], ['aborted', 1]])(
		'says which instance can cancel a follow-up: %s',
		async (status, says) => {
			const stored = storedSession({ status: 'running', runInFlight: true, messages: followUp(Date.now() + 600_000) });
			onCluster([stored]);
			show();
			await open();
			Object.assign(stored, { status, runInFlight: false });
			await pick('node-b');
			const view = await open();
			expect(view.getByText(/node-a ran this session, so only it can cancel that/)).toBeTruthy();
			expect(view.queryAllByText(/only if it was sent to the instance that ran this session/)).toHaveLength(says);
			expect(view.queryByRole('button', { name: /Cancel it/ })).toBeNull();
			expect(view.getByRole('button', { name: 'Open on node-a' })).toBeTruthy();
		},
	);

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

	it('before 5.4, still offers to stop its own run after someone else marked the session stopped', async () => {
		const stored = storedSession({ status: 'awaiting_approval', runInFlight: undefined, pendingApprovals: [approval] });
		const { a } = onCluster([stored], {
			approve_agent_action: () => {
				Object.assign(stored, {
					status: 'aborted',
					pendingApprovals: [{ ...approval, resolved: true, approved: true, consumed: true }],
				});
				return {};
			},
			cancel_agent_run: () => ({ cancelled: false, signalledLiveRun: true }),
		});
		show();
		const view = await open();
		fireEvent.click(view.getByRole('checkbox'));
		fireEvent.click(view.getByRole('button', { name: 'Approve' }));
		expect(await view.findByText('Last ran on node-a')).toBeTruthy();
		fireEvent.click(await view.findByRole('button', { name: 'Stop it here too' }));
		await waitFor(() => expect(a.sentFor('cancel_agent_run')).toHaveLength(1));
		await waitFor(() => expect(view.queryByRole('button', { name: /Stop/ })).toBeNull());
	});

	it('before 5.4, offers no stop here for a session that another instance ran', async () => {
		const stored = storedSession({ status: 'running', runInFlight: true });
		onCluster([stored]);
		show();
		await open();
		Object.assign(stored, { status: 'aborted', runInFlight: undefined });
		await pick('node-b');
		const view = await open();
		expect(view.getByText('Last ran on node-a')).toBeTruthy();
		expect(view.queryByRole('button', { name: /Stop/ })).toBeNull();
		fireEvent.change(view.getByLabelText('Continue this session'), { target: { value: 'go on' } });
		expect(view.getByText(/node-a ran this session last\. If it is still running it/)).toBeTruthy();
		expect(view.getByRole<HTMLButtonElement>('button', { name: 'Send' }).disabled).toBe(true);
	});

	it('still says why an answer failed when its card gives way to another instance that runs the session', async () => {
		const stored = storedSession({ status: 'running', updatedAt: Date.now() - 60_000 });
		onCluster([stored], {
			approve_agent_action: (sent) => {
				throw refusal(500, 'No pending approval', sent);
			},
		});
		const there = { runInFlight: false };
		state.harpers.set(
			'ins-b',
			fakeAgentHarper([stored], { ...copied, get_agent_session: () => ({ ...stored, ...there }) }),
		);
		show();
		const view = await open();
		Object.assign(stored, waiting());
		fireEvent.click(screen.getByRole('button', { name: /Refresh/ }));
		fireEvent.click(await view.findByRole('checkbox'));
		await waitFor(() => expect(view.getByRole<HTMLButtonElement>('button', { name: 'Approve' }).disabled).toBe(false));
		fireEvent.click(view.getByRole('button', { name: 'Approve' }));
		expect(await view.findByText('No pending approval')).toBeTruthy();
		there.runInFlight = true;
		fireEvent.click(screen.getByRole('button', { name: /Refresh/ }));
		expect(await view.findByText(/node-b asked for this approval/)).toBeTruthy();
		expect(view.getByText('No pending approval')).toBeTruthy();
	});

	it('takes no word of a run elsewhere from its own answer, after a stop that found nothing running', async () => {
		const { a } = onCluster([waiting({ runInFlight: undefined })], {
			approve_agent_action: () => {
				a.sessions[0].pendingApprovals = [{ ...approval, resolved: true, approved: true, consumed: true }];
				return {};
			},
			cancel_agent_run: () => {
				Object.assign(a.sessions[0], { status: 'aborted' });
				return { cancelled: true, signalledLiveRun: false };
			},
		});
		show();
		const view = await open();
		fireEvent.click(view.getByRole('checkbox'));
		fireEvent.click(view.getByRole('button', { name: 'Approve' }));
		fireEvent.click(view.getByRole('button', { name: 'Stop' }));
		expect(await view.findByText('Stopped')).toBeTruthy();
		await act(async () => {});
		expect(view.queryByText(/marked stopped, but node-a wasn't running it/)).toBeNull();
	});

	it('warns of a run elsewhere when the action was answered just before the stop', async () => {
		const { a } = onCluster([waiting({ runInFlight: undefined })], {
			cancel_agent_run: () => {
				Object.assign(a.sessions[0], {
					status: 'aborted',
					pendingApprovals: [{ ...approval, resolved: true, approved: true, consumed: true }],
				});
				return { cancelled: true, signalledLiveRun: false };
			},
		});
		show();
		const view = await open();
		fireEvent.click(view.getByRole('button', { name: 'Stop' }));
		expect(await view.findByText(/marked stopped, but node-a wasn't running it/)).toBeTruthy();
	});

	it('still knows where a session ran after stopping it there, though the stop closed what was waiting', async () => {
		const asked = [{ id: 't-1', name: approval.toolName, arguments: approval.arguments }];
		const stored = storedSession({
			status: 'running',
			runInFlight: true,
			messages: [{ role: 'user', content: 'count the orders' }, { role: 'assistant', toolCalls: asked }],
		});
		onCluster([stored]);
		state.cluster = { id: 'clu-1', instances: [member('ins-a'), member('ins-b', { status: 'STOPPED' })] };
		show();
		const view = await open();
		await view.findByText('Running on node-a');
		Object.assign(
			stored,
			waiting({ messages: stored.messages, pendingApprovals: [{ ...approval, toolCallId: 't-1' }] }),
		);
		fireEvent.click(screen.getByRole('button', { name: /Refresh/ }));
		await view.findByRole('button', { name: 'Approve' });
		fireEvent.click(view.getByRole('button', { name: 'Stop' }));
		expect(await view.findByText('Stopped')).toBeTruthy();
		await act(async () => {});
		expect(view.getByText('Last ran on node-a')).toBeTruthy();
		expect(view.queryByText(/wasn't running it/)).toBeNull();
		expect(view.queryByRole('checkbox')).toBeNull();
		expect(view.getByText(/Never answered: the session was stopped/)).toBeTruthy();
	});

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

	it.each<[string, boolean | undefined, boolean]>([
		['completed', false, false],
		['running', true, true],
		['awaiting_approval', false, true],
		['aborted', false, false],
		// Before 5.4 the run may still be on the step it was stopped in.
		['aborted', undefined, true],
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

	it("doesn't let a list that was slow to arrive take back what a session has said since", async () => {
		const stored = storedSession({ status: 'running', runInFlight: true });
		const other = storedSession({ session_id: 's-2', messages: [{ role: 'user', content: 'something else' }] });
		let arrive: (() => void) | undefined;
		const old = structuredClone([stored, other]);
		alone([stored], {
			list_agent_sessions: () =>
				arrive ? new Promise((resolve) => (arrive = () => resolve({ sessions: old }))) : { sessions: [stored] },
		});
		show();
		await open();
		arrive = () => {};
		Object.assign(stored, { status: 'completed', runInFlight: false, updatedAt: Date.now() + 1_000 });
		fireEvent.click(screen.getByRole('button', { name: /Refresh/ }));
		const list = within(screen.getByRole('list', { name: 'Sessions' }));
		expect(await list.findByText('Finished')).toBeTruthy();
		arrive();
		expect(await list.findByText('something else')).toBeTruthy();
		expect(list.queryByText('Running')).toBeNull();
	});

	it('leaves the list, which carries every transcript, alone while only the open session moves', async () => {
		const harper = alone([waiting({ status: 'running', runInFlight: true })]);
		show();
		await open();
		vi.useFakeTimers();
		fireEvent.click(screen.getByRole('button', { name: /Refresh/ }));
		await act(() => vi.advanceTimersByTimeAsync(10));
		const [list, session] = ['list_agent_sessions', 'get_agent_session'].map((name) => harper.sentFor(name).length);
		await act(() => vi.advanceTimersByTimeAsync(40_000));
		expect(harper.sentFor('list_agent_sessions')).toHaveLength(list);
		expect(harper.sentFor('get_agent_session').length).toBeGreaterThan(session);
	});

	it('follows another session that moves by itself, not with the whole list', async () => {
		const harper = alone([
			storedSession({ status: 'running', runInFlight: true }),
			storedSession({
				session_id: 's-2',
				status: 'running',
				runInFlight: true,
				messages: [{ role: 'user', content: 'something else' }],
			}),
		]);
		vi.useFakeTimers({ shouldAdvanceTime: true });
		show();
		await open();
		await act(() => vi.advanceTimersByTimeAsync(10));
		const lists = harper.sentFor('list_agent_sessions').length;
		const others = () => harper.sentFor('get_agent_session').filter(({ session_id }) => session_id === 's-2').length;
		const before = others();
		await act(() => vi.advanceTimersByTimeAsync(46_000));
		expect(others()).toBe(before + 3);
		expect(harper.sentFor('list_agent_sessions')).toHaveLength(lists);
		Object.assign(harper.sessions[1], { status: 'completed', runInFlight: false, updatedAt: Date.now() });
		await act(() => vi.advanceTimersByTimeAsync(16_000));
		expect(within(screen.getByRole('list', { name: 'Sessions' })).getByText('Finished')).toBeTruthy();
		const finished = others();
		await act(() => vi.advanceTimersByTimeAsync(40_000));
		expect(others()).toBe(finished);
	});

	it('follows only a few of the sessions that move, since each read brings a whole transcript', async () => {
		const harper = alone(Array.from({ length: 12 }, (_, index) =>
			storedSession({
				session_id: `s-${index}`,
				status: 'running',
				runInFlight: true,
				messages: [{ role: 'user', content: `request ${index}` }],
			})));
		vi.useFakeTimers({ shouldAdvanceTime: true });
		show();
		await sessionList();
		await act(() => vi.advanceTimersByTimeAsync(1_000));
		// The list has just brought them all.
		expect(harper.sentFor('get_agent_session')).toHaveLength(0);
		await act(() => vi.advanceTimersByTimeAsync(16_000));
		expect(harper.sentFor('get_agent_session')).toHaveLength(5);
	});

	it('looks for the run of a new request at once, though the record still shows an earlier follow-up', async () => {
		const harper = alone([storedSession({ messages: followUp(Date.now() + 3_000_000) })], {
			agent_prompt: () => ({ session_id: 's-1', status: 'running' }),
		});
		show();
		const view = await open();
		vi.useFakeTimers();
		fireEvent.change(view.getByLabelText('Continue this session'), { target: { value: 'go on' } });
		fireEvent.click(view.getByRole('button', { name: 'Send' }));
		await act(() => vi.advanceTimersByTimeAsync(100));
		const before = harper.sentFor('get_agent_session').length;
		await act(() => vi.advanceTimersByTimeAsync(4_500));
		expect(harper.sentFor('get_agent_session').length).toBeGreaterThan(before);
	});

	it('reads a finished session again when its follow-up is due, and not before', async () => {
		const harper = alone([storedSession({ messages: followUp(Date.now() + 120_000) })]);
		show();
		await open();
		vi.useFakeTimers();
		fireEvent.click(screen.getByRole('button', { name: /Refresh/ }));
		await act(() => vi.advanceTimersByTimeAsync(10));
		const before = reads(harper);
		await act(() => vi.advanceTimersByTimeAsync(110_000));
		expect(reads(harper)).toBe(before);
		await act(() => vi.advanceTimersByTimeAsync(60_000));
		const afterwards = reads(harper);
		expect(afterwards).toBeGreaterThan(before);
		await act(() => vi.advanceTimersByTimeAsync(60_000));
		expect(reads(harper)).toBe(afterwards);
	});

	it('waits while the page is hidden', async () => {
		const harper = alone([waiting({ status: 'running', runInFlight: true })]);
		show();
		await open();
		vi.useFakeTimers();
		fireEvent.click(screen.getByRole('button', { name: /Refresh/ }));
		await act(() => vi.advanceTimersByTimeAsync(10));
		vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
		document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
		const before = reads(harper);
		await act(() => vi.advanceTimersByTimeAsync(20_000));
		expect(reads(harper)).toBe(before);
	});
});
