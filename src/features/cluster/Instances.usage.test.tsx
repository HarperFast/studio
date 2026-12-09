/** @vitest-environment jsdom */
import type { Cluster, Instance } from '@/integrations/api/api.patch';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { type ReactNode, StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
	clusterId: 'clu-1',
	cluster: undefined as unknown,
	canManage: true,
	requests: [] as Array<{ entityId: string; body: { operation: string; metric?: string } }>,
	statusCellMounts: [] as string[],
	analytics: {} as Record<string, unknown[]>,
	failures: {} as Record<string, number>,
	hang: false,
	signals: [] as AbortSignal[],
}));
vi.mock('@tanstack/react-router', () => ({
	useParams: () => ({ organizationId: 'org-1', clusterId: state.clusterId }),
}));
vi.mock('@/components/SubNavMenu', () => ({ SubNavMenu: () => null }));
vi.mock('@/features/cluster/components/ClusterPageLayout', () => ({
	ClusterPageLayout: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
// Per-instance status polling is covered by InstanceStatusCell's own tests; here only the cluster-wide read may post.
// The stand-in shows which instance it was first mounted for, so a row handed to another instance shows.
vi.mock('./InstanceStatusCell', async () => {
	const { useEffect, useState } = await import('react');
	return {
		InstanceStatusCell: ({ instance }: { instance: { id: string } }) => {
			const [mountedFor] = useState(instance.id);
			useEffect(() => {
				state.statusCellMounts.push(mountedFor);
			}, [mountedFor]);
			return <span data-testid="status-cell" data-mounted-for={mountedFor} />;
		},
	};
});
vi.mock('./InstanceLogInCell', () => ({ InstanceLogInCell: () => null }));
vi.mock('./InstanceActionsMenu', () => ({ InstanceActionsMenu: () => null }));
vi.mock('./InstanceRowContextMenu', () => ({
	InstanceRowContextMenu: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock('@/hooks/usePermissions', () => ({
	useOrganizationClusterPermissions: () => ({ update: state.canManage }),
}));
vi.mock('@/config/useInstanceClient', () => ({
	useInstanceClientIdParams: ({ clusterId }: { clusterId: string }) => ({
		entityId: clusterId,
		entityType: 'cluster',
		instanceClient: {
			post: async (_url: string, body: { operation: string; metric: string }, config: { signal: AbortSignal }) => {
				state.requests.push({ entityId: clusterId, body });
				state.signals.push(config.signal);
				if (state.hang) {
					return new Promise(() => {});
				}
				const status = state.failures[body.metric];
				if (status) {
					throw Object.assign(new Error(`${body.metric} failed`), { response: { status } });
				}
				return { data: state.analytics[body.metric] ?? [] };
			},
		},
	}),
}));
vi.mock('@/lib/restart/restartTracker', async (importOriginal) => importOriginal());
vi.mock('./queries/getClusterInfoQuery', () => ({
	getClusterInfoQueryOptions: (clusterId: string) => ({
		queryKey: ['cluster', clusterId],
		queryFn: async () => state.cluster,
		retry: false,
	}),
}));

import { USAGE_WINDOW_MS } from '@/integrations/api/instance/status/getClusterInstanceUsage';
import { markRestarting } from '@/lib/restart/restartTracker';
import { Instances } from './Instances';

const MiB = 1024 * 1024;

function instance(overrides: Partial<Instance> & { id: string; name: string }): Instance {
	return {
		instanceFqdn: `${overrides.name}.example.com`,
		replicationFqdn: `${overrides.id.slice(4, 7)}-${overrides.name}.example.com`,
		status: 'RUNNING',
		version: '5.4.3',
		reportedVersion: '5.4.3',
		cpuCores: 2,
		threads: 2,
		memoryMb: 1024,
		storageGb: 10,
		...overrides,
	} as Instance;
}

const busy = instance({ id: 'ins-bus1', name: 'busy' });
const idle = instance({ id: 'ins-idl1', name: 'idle' });
const stopped = instance({ id: 'ins-sto1', name: 'stopped', status: 'STOPPED' });

beforeEach(() => {
	state.clusterId = 'clu-1';
	state.canManage = true;
	state.requests = [];
	state.failures = {};
	state.hang = false;
	state.signals = [];
	state.statusCellMounts = [];
	state.analytics = {
		'resource-usage': [
			{ id: 1, node: busy.replicationFqdn, cpuUtilization: 1.5, period: 60_000 },
			{ id: 1, node: idle.replicationFqdn, cpuUtilization: 0.1, period: 60_000 },
		],
		'main-thread-utilization': [
			{ id: 1, node: busy.replicationFqdn, rss: 1000 * MiB },
			{ id: 1, node: idle.replicationFqdn, rss: 256 * MiB },
		],
	};
});
afterEach(() => {
	onlineManager.setOnline(true);
	cleanup();
});

function page(queryClient: QueryClient) {
	return (
		<QueryClientProvider client={queryClient}>
			<Instances />
		</QueryClientProvider>
	);
}

async function renderInstances(cluster: Partial<Cluster>) {
	state.cluster = { id: state.clusterId, organizationId: 'org-1', ...cluster };
	const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: 0 } } });
	const { rerender } = render(page(queryClient));
	await screen.findByRole('list', { name: 'Cluster instances' });
	return Object.assign(queryClient, { rerender: () => rerender(page(queryClient)) });
}

function sortControl() {
	return screen.getByRole('combobox', { name: 'Sort instances' }) as HTMLSelectElement;
}

function sortBy(option: string) {
	const select = sortControl();
	fireEvent.change(select, {
		target: { value: (within(select).getByRole('option', { name: `Sort: ${option}` }) as HTMLOptionElement).value },
	});
}

function row(name: string) {
	return screen.getByRole('heading', { level: 2, name }).closest('li')!;
}

function metrics() {
	return state.requests.map(({ body }) => body.metric);
}

function names() {
	return within(screen.getByRole('list', { name: 'Cluster instances' }))
		.getAllByRole('heading', { level: 2 })
		.map((heading) => heading.textContent);
}

describe('Instances usage meters', () => {
	it('reads every instance’s usage in one cluster-wide request per metric', async () => {
		const queryClient = await renderInstances({ instances: [busy, idle, stopped] });

		await waitFor(() => expect(within(row('busy')).getByRole('meter', { name: 'CPU' })).toBeTruthy());
		expect(state.requests.map(({ entityId, body }) => [entityId, body.metric])).toEqual([
			['clu-1', 'resource-usage'],
			['clu-1', 'main-thread-utilization'],
		]);

		const busyCpu = within(row('busy')).getByRole('meter', { name: 'CPU' });
		expect(busyCpu.textContent).toBe('75%');
		expect(busyCpu.getAttribute('aria-valuetext')).toBe('75%, 1.5 cores of 2 cores, averaged over the last 5 minutes');
		const busyMemory = within(row('busy')).getByRole('meter', { name: 'Memory used' });
		expect(busyMemory.textContent).toBe('98%');
		expect(busyMemory.querySelector('.bg-destructive')).toBeTruthy();
		expect(within(row('idle')).getByRole('meter', { name: 'CPU' }).textContent).toBe('5.0%');
		expect(within(row('idle')).getByRole('meter', { name: 'Memory used' }).textContent).toBe('25%');

		expect(within(row('busy')).getByText('2 cores · 2 threads')).toBeTruthy();
		expect(within(row('busy')).getByText('1000 MB of 1 GB')).toBeTruthy();

		expect(within(row('stopped')).queryByRole('meter', { name: /CPU|Memory/ })).toBeNull();
		expect(within(row('stopped')).getAllByText('Not running')).toHaveLength(2);
		expect(busyCpu.tabIndex).toBe(0);
		expect(within(row('stopped')).getAllByText('Not running')[0].parentElement!.tabIndex).toBe(0);
		expect(within(row('stopped')).getByText('1 GB')).toBeTruthy();
		queryClient.clear();
	});

	it('refreshes usage without remounting the rows, so each status poll keeps its schedule', async () => {
		const queryClient = await renderInstances({ instances: [busy, idle] });
		await waitFor(() => expect(within(row('busy')).getByRole('meter', { name: 'CPU' }).textContent).toBe('75%'));

		state.analytics['resource-usage'] = [{ id: 2, node: busy.replicationFqdn, cpuUtilization: 0.5, period: 60_000 }];
		await act(() => queryClient.refetchQueries({ queryKey: ['cluster_instance_usage', 'clu-1'] }));
		await waitFor(() => expect(within(row('busy')).getByRole('meter', { name: 'CPU' }).textContent).toBe('25%'));

		expect(state.statusCellMounts).toEqual([busy.id, idle.id]);
		queryClient.clear();
	});

	it('drops an instance’s last reading as soon as it stops', async () => {
		const queryClient = await renderInstances({ instances: [busy, idle] });
		await waitFor(() => expect(within(row('busy')).getByRole('meter', { name: 'CPU' })).toBeTruthy());

		state.cluster = { ...state.cluster as Cluster, instances: [{ ...busy, status: 'STOPPED' }, idle] };
		await act(() => queryClient.refetchQueries({ queryKey: ['cluster', 'clu-1'] }));

		await waitFor(() => expect(within(row('busy')).getAllByText('Not running')).toHaveLength(2));
		expect(within(row('busy')).queryByRole('meter', { name: /CPU|Memory/ })).toBeNull();
		queryClient.clear();
	});

	it('keeps memory up and asks for it once when only the CPU read fails', async () => {
		state.failures['resource-usage'] = 500;
		const queryClient = await renderInstances({ instances: [busy] });

		await waitFor(() => expect(metrics().filter((metric) => metric === 'resource-usage')).toHaveLength(2), {
			timeout: 4000,
		});
		await waitFor(() => expect(within(row('busy')).getByText('Couldn’t load usage')).toBeTruthy());
		expect(within(row('busy')).getByRole('meter', { name: 'Memory used' }).textContent).toBe('98%');
		expect(metrics().filter((metric) => metric === 'main-thread-utilization')).toHaveLength(1);
		queryClient.clear();
	});

	it('shows loading rather than readings older than the window while they refresh', async () => {
		state.hang = true;
		const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
		const old = { updatedAt: Date.now() - USAGE_WINDOW_MS - 1 };
		queryClient.setQueryData(['cluster_instance_usage', 'clu-1', 'cpu'], { [busy.replicationFqdn!]: 1.5 }, old);
		queryClient.setQueryData(
			['cluster_instance_usage', 'clu-1', 'memory'],
			{ [busy.replicationFqdn!]: 1000 * MiB },
			old,
		);
		state.cluster = { id: 'clu-1', organizationId: 'org-1', instances: [busy] };
		render(page(queryClient));
		await screen.findByRole('list', { name: 'Cluster instances' });

		await waitFor(() => expect(within(row('busy')).getAllByText('Loading usage')).toHaveLength(2));
		expect(within(row('busy')).queryByRole('meter', { name: /CPU|Memory/ })).toBeNull();
		queryClient.clear();
	});

	it('shows loading, not an empty answer, while offline with readings older than the window', async () => {
		onlineManager.setOnline(false);
		const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
		const old = { updatedAt: Date.now() - USAGE_WINDOW_MS - 1 };
		queryClient.setQueryData(['cluster_instance_usage', 'clu-1', 'cpu'], { [busy.replicationFqdn!]: 1.5 }, old);
		queryClient.setQueryData(
			['cluster_instance_usage', 'clu-1', 'memory'],
			{ [busy.replicationFqdn!]: 1000 * MiB },
			old,
		);
		queryClient.setQueryData(['cluster', 'clu-1'], { id: 'clu-1', organizationId: 'org-1', instances: [busy] });
		render(page(queryClient));
		await screen.findByRole('list', { name: 'Cluster instances' });

		await waitFor(() => expect(within(row('busy')).getAllByText('Loading usage')).toHaveLength(2));
		expect(state.requests).toEqual([]);
		queryClient.clear();
	});

	it('reads usage for an instance central manager still marks UPDATED', async () => {
		const queryClient = await renderInstances({ instances: [{ ...busy, status: 'UPDATED' }, idle] });

		await waitFor(() => expect(within(row('busy')).getByRole('meter', { name: 'CPU' }).textContent).toBe('75%'));
		expect(within(row('busy')).getByRole('meter', { name: 'Memory used' }).textContent).toBe('98%');
		queryClient.clear();
	});

	it('asks nothing while no member is one central manager’s proxy can route through', async () => {
		const queryClient = await renderInstances({ instances: [{ ...busy, status: 'UPDATED' }] });
		await act(() => new Promise((resolve) => setTimeout(resolve, 20)));

		expect(state.requests).toEqual([]);
		expect(within(row('busy')).getAllByText('Loading usage')).toHaveLength(2);
		queryClient.clear();
	});

	it('shows loading, not an empty answer, for readings that aged past the window with no fetch running', async () => {
		const queryClient = await renderInstances({ instances: [{ ...busy, status: 'UPDATED' }] });
		queryClient.setQueryData(['cluster_instance_usage', 'clu-1', 'cpu'], { [busy.replicationFqdn!]: 1.5 }, {
			updatedAt: Date.now() - USAGE_WINDOW_MS - 1,
		});
		queryClient.rerender();

		await waitFor(() => expect(within(row('busy')).getAllByText('Loading usage')).toHaveLength(2));
		expect(within(row('busy')).queryByText(/No samples/)).toBeNull();
		queryClient.clear();
	});

	it('still loads usage under StrictMode, whose remount cancels the first read', async () => {
		state.cluster = { id: 'clu-1', organizationId: 'org-1', instances: [busy] };
		const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: 0 } } });
		queryClient.setQueryData(['cluster', 'clu-1'], state.cluster);
		render(<StrictMode>{page(queryClient)}</StrictMode>);

		await waitFor(() => expect(within(row('busy')).getByRole('meter', { name: 'CPU' }).textContent).toBe('75%'));
		expect(within(row('busy')).getByRole('meter', { name: 'Memory used' }).textContent).toBe('98%');
		expect(state.signals.slice(0, 2).map((signal) => signal.aborted)).toEqual([true, true]);
		queryClient.clear();
	});

	it('cancels a read still in flight when the page closes', async () => {
		state.hang = true;
		const queryClient = await renderInstances({ instances: [busy] });
		await waitFor(() => expect(state.signals).toHaveLength(2));

		cleanup();

		await waitFor(() => expect(state.signals.map((signal) => signal.aborted)).toEqual([true, true]));
		queryClient.clear();
	});

	it('cancels a read still in flight once an instance on an old Harper joins', async () => {
		state.hang = true;
		const queryClient = await renderInstances({ instances: [busy] });
		await waitFor(() => expect(state.signals).toHaveLength(2));

		const old = instance({ id: 'ins-old1', name: 'legacy', version: '5.1.19', reportedVersion: '5.1.19' });
		state.cluster = { ...state.cluster as Cluster, instances: [busy, old] };
		await act(() => queryClient.refetchQueries({ queryKey: ['cluster', 'clu-1'] }));

		await waitFor(() => expect(state.signals.map((signal) => signal.aborted)).toEqual([true, true]));
		queryClient.clear();
	});

	it.each([
		['every running instance shares a process', [{ ...busy, useSharedProcess: true }]],
		['the only instance is restarting from Studio', [busy]],
	])('asks nothing when %s', async (scenario, instances) => {
		const release = scenario.includes('restarting')
			? markRestarting([busy.id], { reach: 'down', ttlMs: 60_000 })
			: () => {};
		const queryClient = await renderInstances({ instances });
		await act(() => new Promise((resolve) => setTimeout(resolve, 20)));

		expect(state.requests).toEqual([]);
		release();
		queryClient.clear();
	});

	const tooOld = 'Needs Harper 5.1.20 or later on every instance';
	const updating = 'Usage returns when the version update finishes';
	const unreported = 'Usage shows once every instance reports its Harper version, after its next start or restart';

	it.each([
		['an instance on a Harper without the bounded analytics read', {
			version: '5.1.19',
			reportedVersion: '5.1.19',
		}, tooOld],
		['an instance still running its old version mid-upgrade', { reportedVersion: '5.0.9' }, tooOld],
		['an instance whose running version is unknown during an upgrade', { reportedVersion: null }, updating],
		['an instance whose running version central manager hasn’t reported', { reportedVersion: undefined }, unreported],
		['an instance with no version on record', { version: undefined }, unreported],
		['a stopped instance on an old Harper', {
			status: 'STOPPED',
			version: '5.1.19',
			reportedVersion: '5.1.19',
		}, tooOld],
		['a terminating instance on an old Harper', {
			status: 'TERMINATING',
			version: '5.1.19',
			reportedVersion: '5.1.19',
		}, tooOld],
		['a terminated instance on an old Harper, not yet torn down', {
			status: 'TERMINATED',
			version: '5.1.19',
			reportedVersion: '5.1.19',
		}, tooOld],
	])('asks nothing while %s is in the cluster, even filtered out of view', async (_, override, reason) => {
		const old = instance({ id: 'ins-old1', name: 'legacy', ...override });
		const queryClient = await renderInstances({ instances: [busy, idle, old] });

		fireEvent.change(screen.getByRole('searchbox', { name: 'Filter instances by name' }), { target: { value: 'bus' } });
		expect(names()).toEqual(['busy']);
		await act(() => new Promise((resolve) => setTimeout(resolve, 20)));

		expect(state.requests).toEqual([]);
		expect(within(row('busy')).getAllByText(reason)).toHaveLength(2);
		queryClient.clear();
	});

	it.each([
		['an old Harper over an unreported version', { version: '5.1.19', reportedVersion: '5.1.19' }, tooOld],
		['an update in progress over an unreported version', { reportedVersion: null }, updating],
	])('names %s', async (_, override, reason) => {
		const blocking = instance({ id: 'ins-blk1', name: 'blocking', ...override });
		const quiet = instance({ id: 'ins-qui1', name: 'quiet', reportedVersion: undefined });
		const queryClient = await renderInstances({ instances: [busy, quiet, blocking] });

		expect(within(row('busy')).getAllByText(reason)).toHaveLength(2);
		queryClient.clear();
	});

	it.each([
		['a removed', { status: 'REMOVED' }],
		['a torn-down terminated', { status: 'TERMINATED', terminationConfirmedAt: '2026-12-01T00:00:00.000Z' }],
	])('ignores %s instance on an old Harper, which can’t answer', async (_, override) => {
		const gone = instance({ id: 'ins-gon1', name: 'gone', version: '5.1.19', reportedVersion: '5.1.19', ...override });
		const queryClient = await renderInstances({ instances: [busy, gone] });

		await waitFor(() => expect(within(row('busy')).getByRole('meter', { name: 'CPU' })).toBeTruthy());
		queryClient.clear();
	});

	it.each([
		['a removed member', { status: 'REMOVED', version: '5.1.19', reportedVersion: '5.1.19' }],
		['a member without a status', { status: undefined }],
	])('leaves %s out while a Studio restart still marks it down', async (_, override) => {
		const gone = instance({ id: 'ins-gon1', name: 'gone', ...override });
		const release = markRestarting([gone.id], { reach: 'down', ttlMs: 60_000 });
		const queryClient = await renderInstances({ instances: [busy, gone] });

		await waitFor(() => expect(within(row('busy')).getByRole('meter', { name: 'CPU' })).toBeTruthy());
		expect(names()).toEqual(['busy']);
		release();
		queryClient.clear();
	});

	it('shows a dash for an allotment the plan doesn’t give, when usage is hidden', async () => {
		state.canManage = false;
		const unsized = instance({
			id: 'ins-uns1',
			name: 'unsized',
			cpuCores: undefined,
			threads: undefined,
			memoryMb: undefined,
		});
		const queryClient = await renderInstances({ instances: [unsized] });

		expect(within(row('unsized')).getAllByRole('definition').slice(0, 2).map((dd) => dd.textContent)).toEqual([
			'—',
			'—',
		]);
		queryClient.clear();
	});

	it('shows only the allotment and asks nothing for a member who can’t operate the cluster', async () => {
		state.canManage = false;
		const queryClient = await renderInstances({ instances: [busy, idle] });
		await act(() => new Promise((resolve) => setTimeout(resolve, 20)));

		expect(within(row('busy')).queryByRole('meter')).toBeNull();
		expect(within(row('busy')).getByText('2 cores · 2 threads')).toBeTruthy();
		expect(within(row('busy')).getByText('1 GB')).toBeTruthy();
		expect(state.requests).toEqual([]);
		queryClient.clear();
	});

	it('hides the meters and asks nothing on a self-hosted cluster', async () => {
		const queryClient = await renderInstances({
			plans: [{ planId: 'self-hosted-basic' }] as Cluster['plans'],
			instances: [busy, idle],
		});
		await act(() => new Promise((resolve) => setTimeout(resolve, 20)));

		expect(screen.queryByText('CPU')).toBeNull();
		expect(screen.queryByText('Memory')).toBeNull();
		expect(screen.queryByText('Storage')).toBeNull();
		expect(screen.queryByRole('meter')).toBeNull();
		expect(state.requests).toEqual([]);
		queryClient.clear();
	});
});

describe('Instances filter and sort', () => {
	it('filters by name and says so when nothing matches', async () => {
		const queryClient = await renderInstances({ instances: [busy, idle, stopped] });
		const filter = screen.getByRole('searchbox', { name: 'Filter instances by name' });

		fireEvent.change(filter, { target: { value: '  IDL ' } });
		expect(names()).toEqual(['idle']);

		fireEvent.change(filter, { target: { value: 'nope' } });
		expect(screen.getByText('No instances match “nope”.')).toBeTruthy();

		fireEvent.change(filter, { target: { value: '' } });
		expect(names()).toEqual(['busy', 'idle', 'stopped']);
		queryClient.clear();
	});

	it('starts the filter and sort over on another cluster', async () => {
		const queryClient = await renderInstances({ instances: [busy, idle] });
		fireEvent.change(screen.getByRole('searchbox', { name: 'Filter instances by name' }), {
			target: { value: 'idle' },
		});
		sortBy('Name, Z to A');
		expect(names()).toEqual(['idle']);

		state.clusterId = 'clu-2';
		queryClient.rerender();

		await waitFor(() => expect(names()).toEqual(['busy', 'idle']));
		expect((screen.getByRole('searchbox', { name: 'Filter instances by name' }) as HTMLInputElement).value).toBe('');
		expect(sortControl().value).toBe('');
		queryClient.clear();
	});

	it('offers every order the instances table had, starting from the address order', async () => {
		const queryClient = await renderInstances({ instances: [idle, busy] });
		expect(within(sortControl()).getAllByRole('option').map((option) => option.textContent)).toEqual([
			'Sort: Default order',
			'Sort: Name, A to Z',
			'Sort: Name, Z to A',
			'Sort: Status, problems first',
			'Sort: Status, running first',
			'Sort: CPU, highest first',
			'Sort: CPU, lowest first',
			'Sort: Memory, highest first',
			'Sort: Memory, lowest first',
			'Sort: Storage, fullest first',
			'Sort: Storage, emptiest first',
			'Sort: Version, oldest first',
			'Sort: Version, newest first',
		]);
		expect(names()).toEqual(['busy', 'idle']);

		sortBy('Name, Z to A');
		expect(names()).toEqual(['idle', 'busy']);
		sortBy('Name, A to Z');
		expect(names()).toEqual(['busy', 'idle']);
		sortBy('Name, Z to A');
		sortBy('Default order');
		expect(names()).toEqual(['busy', 'idle']);
		queryClient.clear();
	});

	it('sorts only the cards the filter leaves', async () => {
		const busier = instance({ id: 'ins-bsr1', name: 'busier' });
		const queryClient = await renderInstances({ instances: [busy, idle, busier] });
		sortBy('Name, Z to A');
		fireEvent.change(screen.getByRole('searchbox', { name: 'Filter instances by name' }), { target: { value: 'bus' } });

		expect(names()).toEqual(['busy', 'busier']);
		queryClient.clear();
	});

	it('sorts and filters a self-hosted cluster by URL', async () => {
		const queryClient = await renderInstances({
			plans: [{ planId: 'self-hosted-basic' }] as Cluster['plans'],
			instances: [
				instance({ id: 'ins-a', name: 'alpha', instanceFqdn: 'b.example.com', operationsApiPort: 9925 }),
				instance({ id: 'ins-b', name: 'beta', instanceFqdn: 'a.example.com', operationsApiPort: 9925 }),
				instance({ id: 'ins-c', name: 'gamma', instanceFqdn: 'c.other.com', operationsApiPort: 9925 }),
			],
		});
		expect(within(sortControl()).getAllByRole('option').map((option) => option.textContent)).toEqual([
			'Sort: Default order',
			'Sort: URL, A to Z',
			'Sort: URL, Z to A',
		]);

		sortBy('URL, Z to A');
		expect(names()).toEqual(['gamma', 'alpha', 'beta']);
		fireEvent.change(screen.getByRole('searchbox', { name: 'Filter instances by URL' }), {
			target: { value: 'example.com:9925' },
		});
		expect(names()).toEqual(['alpha', 'beta']);
		queryClient.clear();
	});

	it('sorts by status with problems first', async () => {
		const updating = instance({ id: 'ins-upd1', name: 'updating', status: 'UPDATING' });
		const queryClient = await renderInstances({ instances: [busy, updating, stopped] });

		sortBy('Status, problems first');
		expect(names()).toEqual(['stopped', 'updating', 'busy']);
		sortBy('Status, running first');
		expect(names()).toEqual(['busy', 'updating', 'stopped']);
		queryClient.clear();
	});

	it('keeps each row’s status cell with its own instance as the filter removes rows above it', async () => {
		const queryClient = await renderInstances({ instances: [busy, idle] });
		fireEvent.change(screen.getByRole('searchbox', { name: 'Filter instances by name' }), {
			target: { value: 'idle' },
		});

		expect(within(row('idle')).getByTestId('status-cell').getAttribute('data-mounted-for')).toBe(idle.id);
		queryClient.clear();
	});

	it('sorts by a usage reading, busiest first, with unmeasured cards last', async () => {
		const queryClient = await renderInstances({ instances: [idle, stopped, busy] });
		await waitFor(() => expect(within(row('busy')).getByRole('meter', { name: 'CPU' })).toBeTruthy());
		expect(sortControl().value).toBe('');
		expect(names()).toEqual(['busy', 'idle', 'stopped']);

		sortBy('CPU, highest first');
		expect(names()).toEqual(['busy', 'idle', 'stopped']);

		sortBy('CPU, lowest first');
		expect(names()).toEqual(['idle', 'busy', 'stopped']);
		queryClient.clear();
	});

	it('sorts memory by how full each instance is, leaving one whose plan has no size last', async () => {
		const unsized = instance({ id: 'ins-uns1', name: 'unsized', memoryMb: undefined });
		state.analytics['main-thread-utilization'].push({ id: 1, node: unsized.replicationFqdn, rss: 4000 * MiB });
		const queryClient = await renderInstances({ instances: [idle, unsized, busy] });
		await waitFor(() => expect(within(row('busy')).getByRole('meter', { name: 'Memory used' })).toBeTruthy());

		sortBy('Memory, highest first');
		expect(names()).toEqual(['busy', 'idle', 'unsized']);
		sortBy('Memory, lowest first');
		expect(names()).toEqual(['idle', 'busy', 'unsized']);
		queryClient.clear();
	});

	it('sorts by plan size when usage is hidden, with an unsized instance last', async () => {
		state.canManage = false;
		const queryClient = await renderInstances({
			instances: [
				instance({ id: 'ins-a', name: 'large', cpuCores: 4, memoryMb: 4096 }),
				instance(
					{ id: 'ins-b', name: 'nulled', cpuCores: null, threads: null, memoryMb: null } as unknown as
						& Partial<Instance>
						& {
							id: string;
							name: string;
						},
				),
				instance({ id: 'ins-c', name: 'small', cpuCores: 1, memoryMb: 512 }),
			],
		});

		sortBy('CPU, lowest first');
		expect(names()).toEqual(['small', 'large', 'nulled']);
		sortBy('CPU, highest first');
		expect(names()).toEqual(['large', 'small', 'nulled']);
		sortBy('Memory, lowest first');
		expect(names()).toEqual(['small', 'large', 'nulled']);
		expect(within(row('nulled')).getAllByRole('definition').slice(0, 2).map((dd) => dd.textContent)).toEqual([
			'—',
			'—',
		]);
		queryClient.clear();
	});

	it('sorts by how full storage is, with an unreported instance last', async () => {
		const queryClient = await renderInstances({
			instances: [
				instance({ id: 'ins-a', name: 'roomy', usedStorageGb: 1 }),
				instance({ id: 'ins-b', name: 'unmeasured' }),
				instance({ id: 'ins-c', name: 'full', usedStorageGb: 9.6 }),
			],
		});
		const full = within(row('full')).getByRole('meter', { name: 'Storage used' });
		expect(full.textContent).toBe('96%');
		expect(full.querySelector('.bg-destructive')).toBeTruthy();
		expect(within(row('full')).getByText('9.6 of 10 GB')).toBeTruthy();
		expect(within(row('unmeasured')).queryByRole('meter', { name: 'Storage used' })).toBeNull();
		expect(within(row('unmeasured')).getByText('Storage use isn’t reported yet')).toBeTruthy();

		sortBy('Storage, fullest first');
		expect(names()).toEqual(['full', 'roomy', 'unmeasured']);
		sortBy('Storage, emptiest first');
		expect(names()).toEqual(['roomy', 'full', 'unmeasured']);
		queryClient.clear();
	});

	it('keeps the readings that change in the card’s resource strip, apart from the version beside its status', async () => {
		const queryClient = await renderInstances({ instances: [busy] });
		const card = row('busy');
		expect(within(card).getAllByRole('term').map((term) => term.textContent)).toEqual(['CPU', 'Memory', 'Storage']);
		const version = within(card).getByText('Harper 5.4.3');
		expect(version.closest('dl')).toBeNull();
		expect(version.parentElement!.contains(within(card).getByText('Running'))).toBe(true);
		queryClient.clear();
	});

	it('sorts versions by semver, not as text', async () => {
		const queryClient = await renderInstances({
			instances: [
				instance({ id: 'ins-a', name: 'nine', version: '5.9.0' }),
				instance({ id: 'ins-b', name: 'ten', version: '5.10.0' }),
				instance({ id: 'ins-c', name: 'busy', version: '5.4.3' }),
				instance({ id: 'ins-d', name: 'unknown', version: undefined }),
				instance({ id: 'ins-e', name: 'release', version: '5.2.0' }),
				instance({ id: 'ins-f', name: 'beta', version: '5.2.0-beta.1' }),
				instance({ id: 'ins-g', name: 'custom', version: 'custom-build' }),
			],
		});

		sortBy('Version, oldest first');
		expect(names()).toEqual(['beta', 'release', 'busy', 'nine', 'ten', 'custom', 'unknown']);
		sortBy('Version, newest first');
		expect(names()).toEqual(['ten', 'nine', 'busy', 'release', 'beta', 'custom', 'unknown']);
		queryClient.clear();
	});
});
