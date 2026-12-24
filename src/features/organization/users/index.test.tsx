/**
 * @vitest-environment jsdom
 */
import { getCurrentUserQueryOptions } from '@/features/auth/queries/getCurrentUser';
import { mutationErrorHandler, queryErrorHandler } from '@/react-query/queryClient';
import { MutationCache, QueryCache, QueryClient, QueryClientProvider, useSuspenseQuery } from '@tanstack/react-query';
import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	Outlet,
	RouterProvider,
} from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError, AxiosHeaders } from 'axios';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { get, post, del, toast, auth, permissions } = vi.hoisted(() => ({
	get: vi.fn(),
	post: vi.fn(),
	del: vi.fn(),
	toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), dismiss: vi.fn() },
	auth: { user: { email: 'me@example.com' } },
	permissions: { create: true, remove: true, update: true, view: true },
}));
vi.mock('@/config/apiClient', () => ({ apiClient: { get, post, delete: del } }));
vi.mock('sonner', () => ({ toast }));
vi.mock('@/hooks/useAuth', () => ({ useCloudAuth: () => auth }));
vi.mock('@/hooks/usePermissions', () => ({ useOrganizationRolePermissions: () => permissions }));
vi.mock('@/components/SubNavMenu', () => ({ SubNavMenu: () => null }));
vi.mock('@/features/organization/components/OrgPageLayout', () => ({
	OrgPageLayout: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

import { OrgConfigUsersIndex } from './index';

const people = ['me', 'morgan', 'robin'].map((name) => ({
	id: `usr-${name}`,
	email: `${name}@example.com`,
	status: 'ACTIVE',
}));

/** Who holds each role in org-1, as central manager has it. Its answers follow, refusals included. */
let held: Record<string, string[]>;
/** What home and the slow page wait for before they load. */
let slowGate: Promise<void>;

const inOtherOrg = { admin: ['usr-me'], developer: ['usr-morgan'], support: [] };

const rolesPath = '/OrganizationRole/org-1';
const listReads = () => get.mock.calls.filter(([url]) => url === rolesPath).length;
const holds = (name: string) => Object.keys(held).filter((role) => held[role].includes(`usr-${name}`));

function httpError(status: number) {
	return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', undefined, undefined, {
		status,
		statusText: '',
		headers: {},
		config: { headers: new AxiosHeaders() },
		data: '',
	});
}

function deferred() {
	let resolve: () => void = () => undefined;
	const promise = new Promise<void>((settle) => (resolve = settle));
	return { promise, resolve };
}

const pause = () => new Promise((done) => setTimeout(done, 5));

function listAnswer(membership = held) {
	if (membership === held && holds('me').length === 0) { throw httpError(403); }
	return {
		data: Object.entries(membership).map(([roleName, userIds]) => ({
			id: `rol-${roleName}`,
			roleName,
			userIds: [...userIds],
			users: people.filter(({ id }) => userIds.includes(id)),
		})),
	};
}

function currentUserAnswer() {
	const other = { 'org-2': { organizationName: 'Other', role: 'admin' } };
	const roles = holds('me').length > 0 ? { 'org-1': { organizationName: 'Acme', role: 'admin' }, ...other } : other;
	return { data: { ...people[0], roles } };
}

async function addRole({ email, roleId }: { email: string; roleId: string }) {
	held[roleId.replace('rol-', '')].push(people.find((person) => person.email === email)!.id);
	return { data: {} };
}

async function dropRole(url: string) {
	const [, roleName, userId] = /^\/OrganizationRole\/role\/rol-(\w+)\/user\/(.+)$/.exec(url)!;
	held[roleName] = held[roleName].filter((id) => id !== userId);
	return { data: { deleted: true } };
}

beforeEach(() => {
	vi.spyOn(console, 'error').mockImplementation(() => undefined);
	held = { admin: ['usr-me', 'usr-robin'], developer: ['usr-morgan'], support: [] };
	slowGate = Promise.resolve();
	get.mockImplementation(async (url: string) =>
		url === '/User/current' ? currentUserAnswer() : listAnswer(url === rolesPath ? held : inOtherOrg)
	);
	post.mockImplementation((_url: string, body: { email: string; roleId: string }) => addRole(body));
	del.mockImplementation(dropRole);
});

afterEach(() => {
	cleanup();
	vi.resetAllMocks();
	vi.restoreAllMocks();
});

function Home() {
	const { data } = useSuspenseQuery(getCurrentUserQueryOptions());
	return <p>Your organizations: {Object.values(data.roles).map((role) => role.organizationName).join(', ')}</p>;
}

async function renderAt(path = '/org-1/users') {
	const root = createRootRoute({ component: Outlet });
	const page = (to: string, component: () => ReactNode, beforeLoad?: () => Promise<void>) =>
		createRoute({ getParentRoute: () => root, path: to, component, beforeLoad });
	const router = createRouter({
		routeTree: root.addChildren([
			page('/', Home, () => slowGate),
			page('$organizationId', () => <p>Clusters</p>),
			page('$organizationId/roles', () => <p>Roles</p>),
			page('$organizationId/slow', () => <p>Slow page</p>, () => slowGate),
			page('$organizationId/users', OrgConfigUsersIndex),
			page('$organizationId/users/$orgUserId', OrgConfigUsersIndex),
		]),
		history: createMemoryHistory({ initialEntries: [path] }),
		defaultErrorComponent: ({ error }) => <p>Error page: {(error as Error).message}</p>,
	});
	const client = new QueryClient({
		queryCache: new QueryCache({ onError: queryErrorHandler }),
		mutationCache: new MutationCache({ onError: mutationErrorHandler }),
	});
	render(
		<QueryClientProvider client={client}>
			<RouterProvider router={router as never} />
		</QueryClientProvider>,
	);
	await screen.findByRole('cell', { name: 'robin@example.com' });
	const go = (to: string) => act(async () => void router.navigate({ to: to as never }));
	return { router, client, go, at: () => router.state.location.pathname };
}

/** Reads the list again, and lets the page render what came back. */
async function refresh(client: QueryClient) {
	await act(async () => {
		await client.refetchQueries({ queryKey: ['org-1', 'roles'] });
		await pause();
	});
}

const dialog = () => screen.getByRole('dialog');
const dialogFor = (name: string) => screen.queryByRole('dialog', { name: new RegExp(`${name}@example\\.com`) });
const box = (role: string) => within(dialog()).getByRole<HTMLInputElement>('checkbox', { name: role });

async function click(element: HTMLElement) {
	await act(async () => {
		fireEvent.click(element);
	});
}

async function openMember(name: string) {
	await click(screen.getByRole('cell', { name: `${name}@example.com` }));
	await waitFor(() => expect(dialogFor(name)).toBeTruthy());
	await within(dialog()).findByRole('checkbox', { name: 'support' });
}

async function confirm(idle: string, confirmation: string) {
	await click(within(dialog()).getByRole('button', { name: idle }));
	await click(within(dialog()).getByRole('button', { name: confirmation }));
}

/** Holds back the next removal of a role until the returned function is called. */
function holdUnlink() {
	const { promise, resolve } = deferred();
	del.mockImplementationOnce(async (url: string) => {
		await promise;
		return dropRole(url);
	});
	return () => act(async () => resolve());
}

/** Starts removing Morgan. The returned function lets it finish. */
async function startRemoval() {
	const release = holdUnlink();
	await openMember('morgan');
	await confirm('Remove from organization', 'Confirm removal');
	return async () => {
		await release();
		await waitFor(() =>
			expect(toast.success).toHaveBeenCalledWith('morgan@example.com was removed from the organization.')
		);
	};
}

async function goBack(router: Awaited<ReturnType<typeof renderAt>>['router']) {
	await act(async () => router.history.back());
	await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
}

describe('the Users page, when a refresh fails', () => {
	it('keeps the list on screen', async () => {
		const { client } = await renderAt();
		get.mockRejectedValueOnce(httpError(503));

		await refresh(client);

		expect(toast.error).toHaveBeenCalledTimes(1);
		expect(screen.queryByText(/Error page/)).toBeNull();
		expect(screen.getByRole('cell', { name: 'morgan@example.com' })).toBeTruthy();
	});

	it('gives way to the error page once you may no longer read it', async () => {
		const { client } = await renderAt();
		held.admin = [];

		await refresh(client);

		expect(await screen.findByText(/Error page: .*403/)).toBeTruthy();
		expect(screen.queryByRole('cell', { name: 'morgan@example.com' })).toBeNull();
	});
});

describe('a role’s checkbox', () => {
	it.each([
		{ change: 'tick', role: 'support', before: false },
		{ change: 'untick', role: 'developer', before: true },
	])('goes back when its $change fails to save, and a second try saves it', async ({ role, before }) => {
		await renderAt();
		await openMember('morgan');
		const request = before ? del : post;
		request.mockRejectedValueOnce(httpError(500));
		expect(box(role).checked).toBe(before);

		await click(box(role));

		await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
		expect(box(role).checked).toBe(before);
		expect(holds('morgan')).toEqual(['developer']);

		await click(box(role));

		await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
		expect(request).toHaveBeenCalledTimes(2);
		expect(box(role).checked).toBe(!before);
		expect(holds('morgan').includes(role)).toBe(!before);
	});

	it('shows the change while it is saving and after, before the list has it', async () => {
		await renderAt();
		await openMember('morgan');
		const saved = deferred();
		post.mockImplementationOnce(async (_url, body) => {
			await saved.promise;
			return addRole(body);
		});
		const reads = listReads();

		await click(box('support'));
		expect(box('support').checked).toBe(true);
		await waitFor(() => expect(box('support').disabled).toBe(true));

		await act(async () => saved.resolve());
		await waitFor(() => expect(box('support').disabled).toBe(false));
		expect(box('support').checked).toBe(true);
		expect(listReads()).toBe(reads);
	});

	it('goes back to what was last saved, not to a list from before that save', async () => {
		await renderAt();
		await openMember('morgan');
		await click(box('support'));
		await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Role added successfully'));
		del.mockRejectedValueOnce(httpError(500));

		await click(box('support'));

		await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
		expect(holds('morgan')).toEqual(['developer', 'support']);
		expect(box('support').checked).toBe(true);
	});

	it('follows the list when someone else changes the role, also one just changed here', async () => {
		const { client } = await renderAt();
		await openMember('morgan');
		await click(box('support'));
		await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Role added successfully'));
		held = { admin: ['usr-me', 'usr-morgan'], developer: [], support: [] };

		await act(pause);
		await refresh(client);

		expect(['admin', 'developer', 'support'].filter((role) => box(role).checked)).toEqual(['admin']);
	});

	it('ignores a list read before the save that arrives after it', async () => {
		const { client } = await renderAt();
		await openMember('morgan');
		const answer = deferred();
		const early = listAnswer();
		get.mockImplementationOnce(async () => {
			await answer.promise;
			return early;
		});
		void client.refetchQueries({ queryKey: ['org-1', 'roles'] });

		await click(box('support'));
		await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Role added successfully'));
		await act(async () => {
			await pause();
			answer.resolve();
			await pause();
		});

		expect(box('support').checked).toBe(true);
	});

	it('shows the member’s own roles when the address moves straight from one member to another', async () => {
		const { go } = await renderAt();
		await openMember('morgan');
		await click(box('support'));
		await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Role added successfully'));

		await go('/org-1/users/usr-robin');

		await waitFor(() => expect(dialogFor('robin')).toBeTruthy());
		expect(['admin', 'developer', 'support'].filter((role) => box(role).checked)).toEqual(['admin']);
	});
});

describe('a removal that finishes after you have moved on', () => {
	it('closes its dialog onto the Users page when you waited for it', async () => {
		const { at } = await renderAt();
		const finish = await startRemoval();
		await finish();

		await waitFor(() => expect(at()).toBe('/org-1/users'));
		expect(screen.queryByRole('dialog')).toBeNull();
		await waitFor(() => expect(screen.queryByRole('cell', { name: 'morgan@example.com' })).toBeNull());
	});

	it('leaves you on the Users page after Back, and refreshes the list', async () => {
		const { router, at } = await renderAt();
		const finish = await startRemoval();
		await goBack(router);
		await finish();

		await waitFor(() => expect(screen.queryByRole('cell', { name: 'morgan@example.com' })).toBeNull());
		expect(at()).toBe('/org-1/users');
	});

	it.each([
		{ whose: 'another member’s dialog', path: '/org-1/users/usr-robin', name: 'robin' },
		{ whose: 'their dialog in another organization', path: '/org-2/users/usr-morgan', name: 'morgan' },
	])('leaves $whose open', async ({ path, name }) => {
		const { router, go, at } = await renderAt();
		const finish = await startRemoval();
		await goBack(router);
		await go(path);
		await waitFor(() => expect(dialogFor(name)).toBeTruthy());
		await finish();

		await act(pause);
		expect(at()).toBe(path);
		expect(dialogFor(name)).toBeTruthy();
	});

	it('does not hold another member’s dialog when the address moves straight to it', async () => {
		const { go, at } = await renderAt();
		const finish = await startRemoval();
		await go('/org-1/users/usr-robin');
		await waitFor(() => expect(dialogFor('robin')).toBeTruthy());
		expect(within(dialog()).queryByRole('button', { name: 'Removing…' })).toBeNull();
		await finish();

		await act(pause);
		expect(at()).toBe('/org-1/users/usr-robin');
		expect(dialogFor('robin')).toBeTruthy();
	});

	it('does not call off a page that is still loading', async () => {
		const { go, at } = await renderAt();
		const gate = deferred();
		slowGate = gate.promise;
		const finish = await startRemoval();
		await go('/org-1/slow');
		expect(dialogFor('morgan')).toBeTruthy();
		await finish();
		await act(async () => gate.resolve());

		expect(await screen.findByText('Slow page')).toBeTruthy();
		expect(at()).toBe('/org-1/slow');
	});
});

describe('leaving the organization', () => {
	const leave = () => confirm('Leave organization', 'Confirm leave');
	const left = () => expect(toast.success).toHaveBeenCalledWith('You’ve left the organization.');

	it('takes you home, without reading a list you may no longer see', async () => {
		const { client, at } = await renderAt();
		await openMember('me');
		let reads = 0;
		del.mockImplementationOnce(async (url: string) => {
			reads = listReads();
			return dropRole(url);
		});
		await leave();

		await waitFor(left);
		expect(await screen.findByText('Your organizations: Other')).toBeTruthy();
		expect(at()).toBe('/');
		expect(listReads()).toBe(reads);
		expect(toast.error).not.toHaveBeenCalled();
		// Back would otherwise show the organization from memory.
		await waitFor(() => expect(client.getQueryState(['org-1', 'roles'])).toBeUndefined());
	});

	it('never lists the organization at home, even while your organizations are read again', async () => {
		const { client } = await renderAt();
		await client.fetchQuery(getCurrentUserQueryOptions());
		await openMember('me');
		const answer = deferred();
		const answerNow = get.getMockImplementation()!;
		get.mockImplementation(async (url: string) => {
			if (url === '/User/current') { await answer.promise; }
			return answerNow(url);
		});
		await leave();

		expect(await screen.findByText(/^Your organizations/)).toHaveProperty('textContent', 'Your organizations: Other');
		await waitFor(() => expect(client.isFetching({ queryKey: ['current-user'] })).toBe(1));
		await act(async () => answer.resolve());
		await waitFor(() => expect(client.isFetching()).toBe(0));
		expect(screen.getByText('Your organizations: Other')).toBeTruthy();
	});

	it('calls off a refresh that was already on its way, even if home is slow to load', async () => {
		const { client } = await renderAt();
		await openMember('me');
		const [answer, gate] = [deferred(), deferred()];
		slowGate = gate.promise;
		get.mockImplementationOnce(async () => {
			await answer.promise;
			throw httpError(403);
		});
		void client.refetchQueries({ queryKey: ['org-1', 'roles'] });
		await leave();
		await waitFor(left);
		await act(async () => {
			answer.resolve();
			await pause();
		});

		expect(toast.error).not.toHaveBeenCalled();
		await act(async () => gate.resolve());
		expect(await screen.findByText('Your organizations: Other')).toBeTruthy();
	});

	it('reads your organizations again when home had asked before you left', async () => {
		const { router, go } = await renderAt();
		const release = holdUnlink();
		await openMember('me');
		await leave();
		await goBack(router);
		const answer = deferred();
		const early = currentUserAnswer();
		get.mockImplementationOnce(async () => {
			await answer.promise;
			return early;
		});
		await go('/');
		await release();
		await waitFor(left);
		await act(async () => answer.resolve());

		expect(await screen.findByText(/^Your organizations/)).toHaveProperty('textContent', 'Your organizations: Other');
	});

	it.each([
		{ from: '/org-1/roles', to: '/' },
		{ from: '/org-2/roles', to: '/org-2/roles' },
	])('leaves you at $to when it finishes while you are at $from', async ({ from, to }) => {
		const { client, router, go, at } = await renderAt();
		const release = holdUnlink();
		await openMember('me');
		await leave();
		await goBack(router);
		await go(from);
		await screen.findByText('Roles');
		await release();

		await waitFor(left);
		await waitFor(() => expect(client.getQueryState(['org-1', 'roles'])).toBeUndefined());
		expect(at()).toBe(to);
		// Search, the account menu and the organization switcher all read this record.
		await waitFor(() => expect(get).toHaveBeenLastCalledWith('/User/current', undefined));
		expect(toast.error).not.toHaveBeenCalled();
	});

	it('stays on the Users page, with a fresh list, when it fails', async () => {
		const { at } = await renderAt();
		await openMember('me');
		let reads = 0;
		del.mockImplementationOnce(async () => {
			reads = listReads();
			throw httpError(500);
		});
		await leave();

		await waitFor(() =>
			expect(toast.error).toHaveBeenCalledWith('Something went wrong leaving the organization. Please try again.')
		);
		await waitFor(() => expect(at()).toBe('/org-1/users'));
		await waitFor(() => expect(listReads()).toBe(reads + 1));
		expect(screen.getByRole('cell', { name: 'me@example.com' })).toBeTruthy();
	});
});
