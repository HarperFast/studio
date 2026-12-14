/**
 * @vitest-environment jsdom
 */
import { MAX_NOTICE_ORGANIZATIONS } from '@/features/notifications/hooks';
import { OrganizationNoticesSubscriptions } from '@/features/notifications/OrganizationNoticesSubscriptions';
import { queryClient } from '@/react-query/queryClient';
import { centralManager, refuse } from '@/test/fakeCentralManager';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { auth, route } = vi.hoisted(() => ({
	auth: { value: { user: null as unknown, isLoading: false } },
	route: { params: {} as Record<string, string> },
}));

vi.mock(
	'@/config/apiClient',
	async () => ({ apiClient: (await import('@/test/fakeCentralManager')).centralManager.apiClient }),
);
vi.mock('@tanstack/react-router', () => ({ useParams: () => route.params }));
vi.mock('@/hooks/useAuth', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/hooks/useAuth')>()),
	useCloudAuth: () => auth.value,
}));

class StubWebSocket {
	static instances: StubWebSocket[] = [];
	onopen: (() => void) | null = null;
	onmessage: ((event: unknown) => void) | null = null;
	onerror: (() => void) | null = null;
	onclose: (() => void) | null = null;
	closed = false;
	url: string;
	constructor(url: string) {
		this.url = url;
		StubWebSocket.instances.push(this);
	}
	close() {
		this.closed = true;
	}
	send(data: string) {
		this.onmessage?.({ data });
	}
}

const memberOf = (...organizationIds: string[]) => ({
	user: {
		id: 'usr-1',
		fabricRole: 'least_privileged',
		roles: Object.fromEntries(organizationIds.map((id) => [id, { organizationName: id, role: 'member' }])),
	},
	isLoading: false,
});

async function renderSubscriptions() {
	const view = render(
		<QueryClientProvider client={queryClient}>
			<OrganizationNoticesSubscriptions />
		</QueryClientProvider>,
	);
	await act(async () => {
		await vi.waitFor(() => expect(centralManager.requests.length).toBeGreaterThan(0));
		await Promise.resolve();
	});
	return view;
}

const noticeReads = (organizationId: string) =>
	centralManager.requests.filter((request) =>
		request.path === '/OrganizationNotification/' && request.params.organizationId === organizationId
	).length;

beforeEach(() => {
	StubWebSocket.instances = [];
	vi.stubEnv('VITE_CENTRAL_MANAGER_API_URL', 'https://cm.test.invalid');
	vi.stubGlobal('WebSocket', StubWebSocket);
	queryClient.clear();
	centralManager.reset();
	centralManager.on(
		'get',
		'/OrganizationNotification/',
		({ params }) => (params.organizationId === 'org-old' ? refuse(404) : []),
	);
});
afterEach(() => {
	cleanup();
	queryClient.clear();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	auth.value = { user: null, isLoading: false };
	route.params = {};
});

describe('OrganizationNoticesSubscriptions', () => {
	it('opens nothing for a signed-out visitor', () => {
		render(
			<QueryClientProvider client={queryClient}>
				<OrganizationNoticesSubscriptions />
			</QueryClientProvider>,
		);
		expect(StubWebSocket.instances).toHaveLength(0);
		expect(centralManager.requests).toHaveLength(0);
	});

	it('subscribes to each organization whose notices answered, and not to one whose route is missing', async () => {
		auth.value = memberOf('org-a', 'org-old');
		await renderSubscriptions();

		await vi.waitFor(() => expect(StubWebSocket.instances).toHaveLength(1));
		expect(StubWebSocket.instances[0].url).toBe('wss://cm.test.invalid/OrganizationNotification/?organizationId=org-a');
	});

	it('reads the list once for a burst of messages', async () => {
		auth.value = memberOf('org-a');
		await renderSubscriptions();
		await vi.waitFor(() => expect(StubWebSocket.instances).toHaveLength(1));
		const before = noticeReads('org-a');

		vi.useFakeTimers();
		for (let index = 0; index < 50; index++) {
			StubWebSocket.instances[0].send(JSON.stringify({ type: 'put', id: `onot-${index}`, value: {} }));
		}
		await act(async () => {
			await vi.advanceTimersByTimeAsync(300);
		});
		vi.useRealTimers();

		await vi.waitFor(() => expect(noticeReads('org-a')).toBe(before + 1));
	});

	it('gives the organization in the URL one of those places, whatever its name', async () => {
		route.params = { organizationId: 'org-22' };
		auth.value = memberOf(...Array.from({ length: MAX_NOTICE_ORGANIZATIONS + 3 }, (_, index) => `org-${index + 10}`));
		await renderSubscriptions();

		await vi.waitFor(() => expect(StubWebSocket.instances).toHaveLength(MAX_NOTICE_ORGANIZATIONS));
		expect(noticeReads('org-22')).toBe(1);
		expect(noticeReads('org-18')).toBe(1);
		expect(noticeReads('org-19')).toBe(0);
	});

	it(`reads and subscribes to the first ${MAX_NOTICE_ORGANIZATIONS} organizations by name only`, async () => {
		auth.value = memberOf(...Array.from({ length: MAX_NOTICE_ORGANIZATIONS + 3 }, (_, index) => `org-${index + 10}`));
		await renderSubscriptions();

		await vi.waitFor(() => expect(StubWebSocket.instances).toHaveLength(MAX_NOTICE_ORGANIZATIONS));
		expect(noticeReads('org-19')).toBe(1);
		expect(noticeReads('org-20')).toBe(0);
	});

	it('closes the sockets when the user signs out', async () => {
		auth.value = memberOf('org-a');
		const view = await renderSubscriptions();
		await vi.waitFor(() => expect(StubWebSocket.instances).toHaveLength(1));

		auth.value = { user: null, isLoading: false };
		view.rerender(
			<QueryClientProvider client={queryClient}>
				<OrganizationNoticesSubscriptions />
			</QueryClientProvider>,
		);

		expect(StubWebSocket.instances[0].closed).toBe(true);
	});
});
