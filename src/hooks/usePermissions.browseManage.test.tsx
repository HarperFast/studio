/** @vitest-environment jsdom */
import type { Instance, LocalRolePermission } from '@/integrations/api/api.patch';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import { AxiosError, AxiosHeaders } from 'axios';
import type { PropsWithChildren } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Only the signed-in user, the route and the two servers are stubbed, so the real role, version and React Query
// path decides.
const page = vi.hoisted(() => ({
	params: {} as { clusterId?: string; instanceId?: string },
	permission: undefined as Record<string, unknown> | undefined,
	registrationInfo: vi.fn<() => Promise<{ data: { version: string } }>>(),
	cluster: vi.fn<(url: string) => Promise<{ data: { id: string; instances: unknown[] } }>>(),
}));

vi.mock('@tanstack/react-router', () => ({ useParams: () => page.params }));
vi.mock('@/hooks/useAuth', async (importOriginal) => ({
	...await importOriginal<typeof import('@/hooks/useAuth')>(),
	useInstanceAuth: () => ({
		user: page.permission && { role: { permission: page.permission as unknown as LocalRolePermission } },
	}),
}));
vi.mock('@/config/useInstanceClient', () => ({
	useInstanceClientIdParams: () => ({
		entityId: page.params.instanceId ?? page.params.clusterId ?? 'local',
		entityType: page.params.clusterId && !page.params.instanceId ? 'cluster' : 'instance',
		instanceClient: { post: page.registrationInfo },
	}),
}));
vi.mock('@/config/apiClient', () => ({ apiClient: { get: page.cluster } }));

const { useInstanceBrowseManagePermission } = await import('./usePermissions');

const CLUSTER_PAGE = { clusterId: 'clu-1' };
const INSTANCE_PAGE = { clusterId: 'clu-1', instanceId: 'ins-1' };
const LOCAL_STUDIO = {};

const withoutDropTable = { super_user: false, structure_user: true, operations: ['read_only', 'create_table'] };

const member = (id: string, version: string | undefined, rest: Partial<Instance> = {}) =>
	({ id, status: 'RUNNING', version, reportedVersion: version, ...rest }) as Instance;

const refusal = () =>
	new AxiosError('Request failed with status code 403', AxiosError.ERR_BAD_REQUEST, undefined, undefined, {
		status: 403,
		statusText: 'Forbidden',
		data: {},
		headers: {},
		config: { headers: new AxiosHeaders() },
	});

const never = () => new Promise<never>(() => undefined);

type Operation = Parameters<typeof useInstanceBrowseManagePermission>[0];

/** Every answer the hook gave, in order and without repeats, so a test sees an action that showed and then went. */
function ask(operation: Operation = 'drop_table', client = new QueryClient()) {
	const answers: boolean[] = [];
	const { rerender } = renderHook(() => {
		const answer = useInstanceBrowseManagePermission(operation);
		if (answers.at(-1) !== answer) {
			answers.push(answer);
		}
	}, {
		wrapper: ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
	});
	return { answers, rerender };
}

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 5)));

async function answersFor(operation?: Operation) {
	const { answers } = ask(operation);
	await settle();
	return answers;
}

const clusterOf = (...instances: Instance[]) => page.cluster.mockResolvedValue({ data: { id: 'clu-1', instances } });

beforeEach(() => {
	page.params = CLUSTER_PAGE;
	page.permission = withoutDropTable;
	page.registrationInfo.mockReset().mockImplementation(never);
	page.cluster.mockReset().mockImplementation(never);
});

afterEach(cleanup);

describe("useInstanceBrowseManagePermission, for a structure user's unlisted operation", () => {
	it.each<[string, Instance[], boolean]>([
		['hides it when every member runs 5.3 or later', [member('a', '5.3.0'), member('b', '5.4.6')], false],
		['hides it from the first build that checks the list first', [member('a', '5.3.0-alpha.1')], false],
		['shows it on the last 5.2', [member('a', '5.2.15')], true],
		['shows it when one member still runs 5.2', [member('a', '5.4.6'), member('b', '5.2.15')], true],
		[
			'shows it while a member is being upgraded',
			[member('a', '5.4.6'), member('b', '5.4.6', { reportedVersion: null })],
			true,
		],
		['shows it when a member has no version', [member('a', '5.4.6'), member('b', undefined)], true],
		['shows it when the record lists no members', [], true],
	])('%s', async (_what, instances, offered) => {
		clusterOf(...instances);

		expect((await answersFor()).at(-1)).toBe(offered);
	});

	it("goes by the cluster record there, not by one member's answer the page's loader has cached", async () => {
		clusterOf(member('a', '5.4.6'), member('b', '5.2.15'));
		const client = new QueryClient();
		client.setQueryData(['registration_info', 'clu-1'], { version: '5.4.6' });
		const { answers } = ask('drop_table', client);
		await settle();

		expect(answers.at(-1)).toBe(true);
		expect(page.registrationInfo).not.toHaveBeenCalled();
	});

	it("goes by the instance itself on an instance's page", async () => {
		page.params = INSTANCE_PAGE;
		page.registrationInfo.mockRejectedValue(refusal());
		clusterOf(member('ins-1', '5.4.6'), member('ins-2', '5.2.15'));
		expect((await answersFor()).at(-1)).toBe(false);

		clusterOf(member('ins-1', '5.2.15'), member('ins-2', '5.4.6'));
		expect((await answersFor()).at(-1)).toBe(true);
	});

	it.each([['5.4.6', false], ['5.2.15', true]])(
		'takes %s from the instance where the record has no version',
		async (version, offered) => {
			page.params = INSTANCE_PAGE;
			clusterOf(member('ins-1', undefined));
			page.registrationInfo.mockResolvedValue({ data: { version } });

			expect((await answersFor()).at(-1)).toBe(offered);
		},
	);

	it.each([['5.4.6', false], ['5.2.15', true]])(
		'takes %s from the only Harper Local Studio has',
		async (version, offered) => {
			page.params = LOCAL_STUDIO;
			page.registrationInfo.mockResolvedValue({ data: { version } });

			expect((await answersFor()).at(-1)).toBe(offered);
			expect(page.cluster).not.toHaveBeenCalled();
		},
	);

	it('shows it when no version can be read', async () => {
		page.cluster.mockRejectedValue(refusal());
		expect((await answersFor()).at(-1)).toBe(true);

		page.params = INSTANCE_PAGE;
		page.registrationInfo.mockRejectedValue(refusal());
		expect((await answersFor()).at(-1)).toBe(true);
	});

	it('hides everything when the list is empty', async () => {
		page.permission = { ...withoutDropTable, operations: [] };
		clusterOf(member('a', '5.4.6'));

		expect((await answersFor('create_table')).at(-1)).toBe(false);
	});
});

describe('useInstanceBrowseManagePermission, while something is loading', () => {
	it('never shows an action it goes on to hide', async () => {
		page.permission = undefined;
		clusterOf(member('a', '5.4.6'));
		const { answers, rerender } = ask();
		await settle();
		page.permission = withoutDropTable;
		rerender();
		await settle();

		expect(page.cluster).toHaveBeenCalled();
		expect(answers).toEqual([false]);
	});

	it.each([
		['the cluster record', CLUSTER_PAGE],
		["the instance's version", INSTANCE_PAGE],
		['the version in Local Studio', LOCAL_STUDIO],
	])('waits for %s', async (_what, params) => {
		page.params = params;

		expect(await answersFor()).toEqual([false]);
	});

	it('waits for the cluster record when the instance refuses to say first', async () => {
		page.params = INSTANCE_PAGE;
		page.registrationInfo.mockRejectedValue(refusal());
		let answer: (response: { data: { id: string; instances: Instance[] } }) => void = () => undefined;
		page.cluster.mockReturnValue(new Promise((resolve) => (answer = resolve)));
		const { answers } = ask();
		await settle();
		answer({ data: { id: 'clu-1', instances: [member('ins-1', '5.4.6')] } });
		await settle();

		expect(answers).toEqual([false]);
	});

	it('shows an action once, when it turns out to work', async () => {
		clusterOf(member('a', '5.2.15'));

		expect(await answersFor()).toEqual([false, true]);
	});
});

describe('useInstanceBrowseManagePermission, where the version settles nothing', () => {
	it.each<[string, Record<string, unknown>, boolean]>([
		['a super user', { super_user: true }, true],
		['a structure user with no list', { super_user: false, structure_user: true }, true],
		['a structure user whose list names it', { ...withoutDropTable, operations: ['drop_table'] }, true],
		['a role that is neither', { super_user: false, operations: ['drop_table'] }, false],
	])('answers at once for %s, and asks no server', async (_who, permission, offered) => {
		page.permission = permission;

		expect(await answersFor()).toEqual([offered]);
		expect(page.cluster).not.toHaveBeenCalled();
		expect(page.registrationInfo).not.toHaveBeenCalled();
	});
});
