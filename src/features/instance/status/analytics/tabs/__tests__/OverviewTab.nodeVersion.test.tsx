// @vitest-environment jsdom
import type { LocalRolePermission } from '@/integrations/api/api.patch';
import { invalidateEntityQueries } from '@/react-query/invalidateEntityQueries';
import { queryErrorHandler } from '@/react-query/queryClient';
import { focusManager, onlineManager, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { AxiosError, AxiosHeaders, type InternalAxiosRequestConfig } from 'axios';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AnalyticsProvider } from '../../context/AnalyticsContext';
import { OverviewTab } from '../OverviewTab';
import { makeContextValue } from './testHelpers';

const permission = vi.hoisted(() => ({ current: undefined as LocalRolePermission | undefined }));

vi.mock('@/hooks/useAuth', () => ({
	useInstanceAuth: () => ({ user: permission.current ? { role: { permission: permission.current } } : null }),
}));

const SUPER_USER = { super_user: true } as unknown as LocalRolePermission;
const HOST = {
	platform: 'linux',
	distro: 'Debian GNU/Linux',
	kernel: '6.1.0-fixture',
	hostname: 'host-fixture',
	fqdn: 'host-fixture.internal',
	npm_version: '11.20.0',
};
const TRIMMED = { operation: 'system_information', attributes: ['system'] };

type Request = { operation: string; attributes?: string[] };
let sent: Request[];
let answers: Record<string, () => unknown>;
let client: QueryClient;

function refusal(status: number) {
	const config = { headers: new AxiosHeaders(), method: 'post' } as InternalAxiosRequestConfig;
	return new AxiosError(`Request failed with status code ${status}`, AxiosError.ERR_BAD_RESPONSE, config, undefined, {
		status,
		statusText: '',
		headers: {},
		config,
		data: { error: 'refused' },
	});
}

const post = vi.fn(async (_url: string, body: Request) => {
	sent.push(body);
	return { data: answers[body.operation]() };
});

const sentFor = (operation: string) => sent.filter((request) => request.operation === operation);

function renderOverview(entityType: 'instance' | 'cluster' = 'instance', isLocalStudio = false) {
	const instanceParams = { entityId: 'ent-1' as never, entityType, instanceClient: { post } as never };
	return render(
		<QueryClientProvider client={client}>
			<AnalyticsProvider value={makeContextValue({ instanceParams })}>
				<OverviewTab instanceParams={instanceParams} isLocalStudio={isLocalStudio} />
			</AnalyticsProvider>
		</QueryClientProvider>,
	);
}

async function settled() {
	await screen.findByText('View raw JSON');
	await waitFor(() => expect(client.isFetching()).toBe(0));
}

async function refocusAndReconnect() {
	await client.invalidateQueries({ queryKey: ['get_status', 'ent-1'], exact: true, refetchType: 'none' });
	const before = sentFor('get_status').length;
	act(() => focusManager.setFocused(false));
	act(() => focusManager.setFocused(true));
	act(() => onlineManager.setOnline(false));
	act(() => onlineManager.setOnline(true));
	// Without this, nothing sent could also mean the events never reached the queries.
	await waitFor(() => expect(sentFor('get_status').length).toBeGreaterThan(before));
}

beforeEach(() => {
	permission.current = SUPER_USER;
	sent = [];
	post.mockClear();
	answers = {
		get_status: () => ({ systemStatus: [], componentStatus: [], restartRequired: false }),
		system_information: () => ({ system: { ...HOST, node_version: '26.13.0' } }),
		cluster_status: () => ({ node_name: 'node-a.example.test', connections: [] }),
	};
	// Handles failures the way the app does, so a toast or a report that shouldn't happen would.
	client = new QueryClient({ queryCache: new QueryCache({ onError: queryErrorHandler }) });
	// Old enough to be stale, so an observer that could send would.
	client.setQueryData(['registration_info', 'ent-1'], { version: '5.4.6' }, { updatedAt: 1 });
});

afterEach(() => {
	cleanup();
	client?.clear();
	focusManager.setFocused(undefined);
	onlineManager.setOnline(true);
	vi.restoreAllMocks();
});

describe('Node.js version on Overview', () => {
	it('shows the version, and nothing else from the answer', async () => {
		renderOverview();
		expect(await screen.findByText('Node.js version')).toBeTruthy();
		expect(screen.getByText('26.13.0')).toBeTruthy();
		await settled();
		expect(sentFor('system_information')).toEqual([TRIMMED]);
		for (const detail of Object.values(HOST)) {
			expect(document.body.innerHTML).not.toContain(detail);
			expect(JSON.stringify(client.getQueryCache().getAll().map((query) => query.state.data))).not.toContain(detail);
		}
	});

	it('names no node for an instance, whose page is about one', async () => {
		renderOverview('instance');
		await screen.findByText('26.13.0');
		expect(screen.queryByText(/Reported by/)).toBeNull();
		expect(sentFor('cluster_status')).toHaveLength(0);
	});

	it('says which node of a cluster reported it', async () => {
		renderOverview('cluster');
		await screen.findByText('26.13.0');
		expect(screen.getByText(/^Reported by/).textContent).toBe(
			"Reported by the node this connection reaches, usually node-a.example.test. Nodes in a cluster can run different versions; open an instance's Status page to see its own.",
		);
		expect(post).toHaveBeenCalledWith('/', { operation: 'cluster_status' }, { skipGatewayRetry: true, timeout: 5_000 });
	});

	it('still shows the version when the cluster cannot name the node', async () => {
		const report = vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.spyOn(console, 'debug').mockImplementation(() => {});
		answers.cluster_status = () => {
			throw refusal(400);
		};
		renderOverview('cluster');
		await screen.findByText('26.13.0');
		expect(screen.getByText(/^Reported by the node this connection reaches\./)).toBeTruthy();
		expect(report).not.toHaveBeenCalled();
	});

	it.each([
		['a role that is not a super user', { super_user: false } as unknown as LocalRolePermission],
		['a role whose allowlist names the operation', {
			super_user: false,
			operations: ['system_information'],
		} as unknown as LocalRolePermission],
		['a role that is still loading', undefined],
	])('asks for nothing and shows no row for %s', async (_role, current) => {
		permission.current = current;
		renderOverview('cluster');
		await settled();
		expect(sent.map((request) => request.operation)).toEqual(['get_status']);
		expect(screen.queryByText('Node.js version')).toBeNull();
	});

	it('hides a version a super user cached from the next role', async () => {
		const first = renderOverview();
		await screen.findByText('26.13.0');
		first.unmount();
		permission.current = { super_user: false } as unknown as LocalRolePermission;
		renderOverview();
		await settled();
		expect(screen.queryByText('Node.js version')).toBeNull();
	});

	it.each([400, 403, 500, 503])(
		'leaves the row out after a %i, with one request a visit and no toast or report',
		async (status) => {
			const report = vi.spyOn(console, 'error').mockImplementation(() => {});
			vi.spyOn(console, 'debug').mockImplementation(() => {});
			const toasted = vi.spyOn(toast, 'error');
			answers.system_information = () => {
				throw refusal(status);
			};
			const first = renderOverview();
			await settled();
			await refocusAndReconnect();
			expect(screen.queryByText('Node.js version')).toBeNull();
			expect(sentFor('system_information')).toHaveLength(1);
			first.unmount();
			renderOverview();
			await settled();
			expect(sentFor('system_information')).toHaveLength(2);
			expect(screen.queryByText('Node.js version')).toBeNull();
			expect(post.mock.calls.find(([, body]) => body.operation === 'system_information')).toEqual([
				'/',
				TRIMMED,
				{ skipGatewayRetry: true },
			]);
			expect(toasted).not.toHaveBeenCalled();
			expect(report).not.toHaveBeenCalled();
		},
	);

	it.each([
		['found no Node.js on its PATH', { system: { ...HOST, node_version: '' } }],
		['could not read the system', { system: {} }],
		['answered without the attribute', {}],
		['answered with nothing', null],
		['answered with something other than text', { system: { node_version: { major: 26 } } }],
	])('leaves the row out, and asks no more, when Harper %s', async (_reason, answer) => {
		answers.system_information = () => answer;
		const first = renderOverview();
		await settled();
		expect(screen.queryByText('Node.js version')).toBeNull();
		first.unmount();
		renderOverview();
		await settled();
		expect(sentFor('system_information')).toHaveLength(1);
	});

	it('asks once: not on focus, on reconnect or when the tab opens again', async () => {
		const first = renderOverview();
		await screen.findByText('26.13.0');
		await settled();
		await refocusAndReconnect();
		first.unmount();
		renderOverview();
		await screen.findByText('26.13.0');
		await settled();
		expect(sentFor('system_information')).toHaveLength(1);
	});

	it.each([
		['has not been read yet', async () => {}],
		['could not be read', () =>
			client.prefetchQuery({
				queryKey: ['registration_info', 'ent-1'],
				queryFn: () => Promise.reject(refusal(503)),
				meta: { quietErrors: true },
			})],
	])("asks once, when Harper's version is known, if that version %s", async (_state, read) => {
		vi.spyOn(console, 'debug').mockImplementation(() => {});
		client.removeQueries({ queryKey: ['registration_info', 'ent-1'] });
		await read();
		renderOverview();
		await settled();
		expect(sentFor('system_information')).toHaveLength(0);
		act(() => client.setQueryData(['registration_info', 'ent-1'], { version: '5.4.6' }));
		await screen.findByText('26.13.0');
		expect(sentFor('system_information')).toHaveLength(1);
	});

	it('asks again once Harper reports another version', async () => {
		renderOverview();
		await screen.findByText('26.13.0');
		answers.system_information = () => ({ system: { ...HOST, node_version: '28.0.0' } });
		act(() => client.setQueryData(['registration_info', 'ent-1'], { version: '5.5.0' }));
		expect(await screen.findByText('28.0.0')).toBeTruthy();
		expect(screen.queryByText('26.13.0')).toBeNull();
		expect(sentFor('system_information')).toHaveLength(2);
		expect(sentFor('registration_info')).toHaveLength(0);
	});

	it('drops the row when the read that follows a restart fails', async () => {
		vi.spyOn(console, 'debug').mockImplementation(() => {});
		renderOverview();
		await screen.findByText('26.13.0');
		answers.system_information = () => {
			throw refusal(500);
		};
		await act(() => invalidateEntityQueries(client, 'ent-1', undefined, { cancelRefetch: false }));
		await waitFor(() => expect(screen.queryByText('Node.js version')).toBeNull());
		expect(sentFor('system_information')).toHaveLength(2);
	});

	it('leaves Local Studio on its own full request', async () => {
		renderOverview('instance', true);
		await settled();
		expect(sent).toEqual([
			{ operation: 'system_information', attributes: ['network', 'disk', 'cpu', 'memory', 'system'] },
		]);
		expect(screen.queryByText('Node.js version')).toBeNull();
		expect(screen.getByText('node_version')).toBeTruthy();
	});
});
