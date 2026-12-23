// @vitest-environment jsdom
import type { LocalRolePermission } from '@/integrations/api/api.patch';
import { mutationErrorHandler, queryErrorHandler } from '@/react-query/queryClient';
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError, AxiosHeaders, type InternalAxiosRequestConfig } from 'axios';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ShardOwnershipCard } from './ShardOwnershipCard';

const permission = vi.hoisted(() => ({ current: undefined as LocalRolePermission | undefined }));

vi.mock('@/hooks/useAuth', () => ({
	useInstanceAuth: () => ({ user: permission.current ? { role: { permission: permission.current } } : null }),
}));

const superUser = { super_user: true } as unknown as LocalRolePermission;

let version = '5.4.0';
let clusterStatus: () => unknown;
let requests: string[];

function refusal(status: number, error: string) {
	const config = { headers: new AxiosHeaders(), method: 'post' } as InternalAxiosRequestConfig;
	return new AxiosError(`Request failed with status code ${status}`, AxiosError.ERR_BAD_RESPONSE, config, undefined, {
		status,
		statusText: '',
		headers: {},
		config,
		data: { error },
	});
}

async function post(_url: string, body: { operation: string }) {
	requests.push(body.operation);
	if (body.operation === 'registration_info') {
		return { data: { version } };
	}
	if (body.operation === 'cluster_status') {
		return { data: clusterStatus() };
	}
	throw new Error(`unexpected ${body.operation}`);
}

function renderCard() {
	// Routes failures the way the app does, so a toast that shouldn't happen would.
	const client = new QueryClient({
		queryCache: new QueryCache({ onError: queryErrorHandler }),
		mutationCache: new MutationCache({ onError: mutationErrorHandler }),
	});
	const card = () => (
		<QueryClientProvider client={client}>
			<ShardOwnershipCard instanceParams={{ entityId: 'clu-1' as never, instanceClient: { post } as never }} />
		</QueryClientProvider>
	);
	const view = render(card());
	return { ...view, rerender: () => view.rerender(card()) };
}

/** Lets every pending request settle, for asserting that something never appears. */
async function settled() {
	await waitFor(() => expect(requests).toContain('registration_info'));
	await new Promise((resolve) => setTimeout(resolve, 0));
	await new Promise((resolve) => setTimeout(resolve, 0));
}

const MAPPED = {
	node_name: 'node-a.example.com',
	sharding: {
		orders: {
			version: 3,
			digest: 'abc',
			state: 'available',
			errors: [],
			shards: [
				{ shard: 0, slots: 512, owners: ['node-a.example.com', 'node-b.example.com'] },
				{ shard: 1, slots: 1024, owners: [] },
			],
			nodesOwningNoSlots: ['node-c.example.com'],
		},
	},
};

beforeEach(() => {
	permission.current = superUser;
	version = '5.4.0';
	clusterStatus = () => MAPPED;
	requests = [];
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe('ShardOwnershipCard', () => {
	it('shows each shard’s slots and owners, the nodes owning no slots, and the node that reported them', async () => {
		renderCard();
		const database = await screen.findByRole('region', { name: 'Database orders' });
		expect(within(database).getByText('available')).toBeTruthy();
		const rows = within(database).getAllByRole('row');
		expect(rows).toHaveLength(3);
		expect(within(rows[1]).getByText('0')).toBeTruthy();
		expect(within(rows[1]).getByText('512')).toBeTruthy();
		expect(within(rows[1]).getByText('node-a.example.com, node-b.example.com')).toBeTruthy();
		expect(within(rows[2]).getByText((1024).toLocaleString())).toBeTruthy();
		expect(within(rows[2]).getByText('No node assigned')).toBeTruthy();
		expect(within(database).getByText('Own no slots:')).toBeTruthy();
		expect(within(database).getByText('node-c.example.com')).toBeTruthy();
		expect(screen.getByText('node-a.example.com', { selector: 'code' })).toBeTruthy();
	});

	it('with no map installed, shows the state and errors and no owners', async () => {
		clusterStatus = () => ({
			node_name: 'node-a.example.com',
			shard: 0,
			sharding: {
				orders: {
					state: 'held',
					blocked: true,
					errors: ['replication.shards is required before a map is installed', 'no shard map is installed'],
				},
			},
		});
		renderCard();
		const database = await screen.findByRole('region', { name: 'Database orders' });
		expect(within(database).getByText('held')).toBeTruthy();
		expect(within(database).getByText('replication.shards is required before a map is installed')).toBeTruthy();
		expect(within(database).getByText('no shard map is installed')).toBeTruthy();
		expect(within(database).queryByRole('table')).toBeNull();
		expect(within(database).queryByText(/readable shard owners/)).toBeNull();
		expect(within(database).queryByText(/Own no slots/)).toBeNull();
	});

	it('says so when an installed map’s report has no owners, rather than claiming there is no map', async () => {
		clusterStatus = () => ({ sharding: { orders: { version: 2, digest: 'abc', state: 'available', errors: [] } } });
		renderCard();
		const database = await screen.findByRole('region', { name: 'Database orders' });
		expect(within(database).getByText('A shard map is installed, but this report has no readable shard owners.'))
			.toBeTruthy();
		expect(within(database).getByText('map version 2')).toBeTruthy();
		expect(screen.getByText(/the node this connection reaches/)).toBeTruthy();
	});

	it('shows recovery and the origins waiting for a source beside the owners', async () => {
		clusterStatus = () => ({
			sharding: {
				orders: {
					...MAPPED.sharding.orders,
					state: 'waiting',
					recovery: { phase: 'waiting', reason: 'Waiting for sharding recovery evidence' },
					waitingOrigins: [{ origin: 'node-d.example.com', missingSource: 'a direct source' }],
				},
			},
		});
		renderCard();
		const database = await screen.findByRole('region', { name: 'Database orders' });
		expect(within(database).getByText('Waiting for sharding recovery evidence', { exact: false })).toBeTruthy();
		expect(within(database).getByText('node-d.example.com')).toBeTruthy();
		expect(within(database).getByRole('table')).toBeTruthy();
	});

	it.each([
		['that is ready', 'available', 'ready'],
		['whose phase the state already shows, with no reason', 'waiting', 'waiting'],
	])('doesn’t show a recovery %s', async (_label, state, phase) => {
		clusterStatus = () => ({
			sharding: { orders: { ...MAPPED.sharding.orders, state, recovery: { phase } } },
		});
		renderCard();
		await screen.findByRole('region', { name: 'Database orders' });
		expect(screen.queryByText(/Recovery/)).toBeNull();
	});

	it('renders nothing when no database is sharded', async () => {
		clusterStatus = () => ({ node_name: 'node-a.example.com', sharding: {} });
		const { container } = renderCard();
		await waitFor(() => expect(requests).toContain('cluster_status'));
		await settled();
		expect(container.innerHTML).toBe('');
	});

	it.each([
		['a role other than super user', () => {
			permission.current = { super_user: false } as unknown as LocalRolePermission;
		}],
		['a Harper before the owners report', () => {
			version = '5.4.0-beta.3';
		}],
		['Harper 5.3', () => {
			version = '5.3.4';
		}],
	])('for %s, renders nothing and never asks for cluster_status', async (_label, arrange) => {
		arrange();
		const { container } = renderCard();
		if (permission.current?.super_user) {
			await settled();
		} else {
			await new Promise((resolve) => setTimeout(resolve, 0));
		}
		expect(requests).not.toContain('cluster_status');
		expect(container.innerHTML).toBe('');
	});

	it('stops showing what it cached once the role is no longer a super user', async () => {
		const { container, rerender } = renderCard();
		await screen.findByRole('region', { name: 'Database orders' });
		permission.current = { super_user: false } as unknown as LocalRolePermission;
		rerender();
		expect(container.innerHTML).toBe('');
	});

	it('replaces what it showed with the failure when a refresh fails', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		renderCard();
		await screen.findByRole('region', { name: 'Database orders' });
		clusterStatus = () => {
			throw refusal(500, 'replication is restarting');
		};
		fireEvent.click(screen.getByRole('button', { name: 'Refresh shard ownership' }));
		expect((await screen.findByRole('alert')).textContent).toContain('replication is restarting');
		expect(screen.queryByRole('region', { name: 'Database orders' })).toBeNull();
	});

	it('renders nothing, without an error, where Harper has no cluster_status for this role', async () => {
		const toastError = vi.spyOn(toast, 'error');
		clusterStatus = () => {
			throw refusal(400, "Operation 'cluster_status' not found");
		};
		const { container } = renderCard();
		await waitFor(() => expect(requests).toContain('cluster_status'));
		await settled();
		expect(container.innerHTML).toBe('');
		expect(toastError).not.toHaveBeenCalled();
	});

	it('shows a failure in the card, without a toast, and retries on request', async () => {
		const toastError = vi.spyOn(toast, 'error');
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
		let fail = true;
		clusterStatus = () => {
			if (fail) {
				throw refusal(500, 'replication is restarting');
			}
			return MAPPED;
		};
		renderCard();
		expect((await screen.findByRole('alert')).textContent).toContain('replication is restarting');
		expect(toastError).not.toHaveBeenCalled();
		expect(consoleError).toHaveBeenCalled();
		fail = false;
		fireEvent.click(screen.getByRole('button', { name: 'Refresh shard ownership' }));
		expect(await screen.findByRole('region', { name: 'Database orders' })).toBeTruthy();
		expect(screen.queryByRole('alert')).toBeNull();
	});
});
