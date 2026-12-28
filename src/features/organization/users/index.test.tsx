/**
 * @vitest-environment jsdom
 */
import { getCurrentUserQueryOptions } from '@/features/auth/queries/getCurrentUser';
import { authStore, OverallAppSignIn } from '@/features/auth/store/authStore';
import type { User } from '@/integrations/api/api.patch';
import { queryClient } from '@/react-query/queryClient';
import { onlineManager, type QueryClient, QueryClientProvider, useSuspenseQuery } from '@tanstack/react-query';
import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	Outlet,
	RouterProvider,
} from '@tanstack/react-router';
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError, AxiosHeaders } from 'axios';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { get, post, del, toast } = vi.hoisted(() => ({
	get: vi.fn(),
	post: vi.fn(),
	del: vi.fn(),
	toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), dismiss: vi.fn() },
}));
vi.mock('@/config/apiClient', () => ({ apiClient: { get, post, delete: del } }));
vi.mock('sonner', () => ({ toast }));
vi.mock('@/components/SubNavMenu', () => ({ SubNavMenu: () => null }));
vi.mock('@/features/organization/components/OrgPageLayout', () => ({
	OrgPageLayout: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

import { OrgConfigUsersIndex } from './index';

// Each test renders the whole page, which a loaded machine can stretch past the defaults.
vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 5_000 });

const people = ['me', 'morgan', 'robin'].map((name) => ({
	id: `usr-${name}`,
	email: `${name}@example.com`,
}));

let held: Record<string, string[]>;
let stillInvited: string[];
let slowGate: Promise<void>;

const inOtherOrg = { admin: ['usr-me'], developer: ['usr-morgan'], support: [] };

const rolesPath = '/OrganizationRole/org-1';
const listReads = () => get.mock.calls.filter(([url]) => url === rolesPath).length;
const signedIn = () => authStore.getHeldAppUser()!.replace('usr-', '');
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
	if (membership === held && holds(signedIn()).length === 0) { throw httpError(403); }
	return {
		data: Object.entries(membership).map(([roleName, userIds]) => ({
			id: `rol-${roleName}`,
			roleName,
			userIds: [...userIds],
			users: people
				.filter(({ id }) => userIds.includes(id))
				.map((person) => ({ ...person, status: stillInvited.includes(person.id) ? 'PENDING' : 'ACTIVE' })),
		})),
	};
}

function currentUserAnswer(name = signedIn()) {
	const membership = (organizationName: string, can = true) => ({
		organizationName,
		organization: { roles: { create: can, delete: can, update: can, view: true } },
	});
	const roles = {
		...(holds(name).length > 0 && { 'org-1': membership('Acme', holds(name).includes('admin')) }),
		'org-2': membership('Other'),
	};
	return { data: { ...people.find(({ id }) => id === `usr-${name}`)!, roles } };
}

const signIn = (name: string) =>
	authStore.setUserForEntity(OverallAppSignIn, currentUserAnswer(name).data as unknown as User);

const switchTo = (name: string) =>
	act(async () => {
		authStore.signOutAllLocally();
		queryClient.clear();
		signIn(name);
		await pause();
	});

async function addRole({ email, roleId }: { email: string; roleId: string }) {
	held[roleId.replace('rol-', '')].push(people.find((person) => person.email === email)!.id);
	return { data: {} };
}

async function dropRole(url: string, sender = signedIn()) {
	if (holds(sender).length === 0) { throw httpError(403); }
	const [, roleName, userId] = /^\/OrganizationRole\/role\/rol-(\w+)\/user\/(.+)$/.exec(url)!;
	held[roleName] = held[roleName].filter((id) => id !== userId);
	return { data: { deleted: true } };
}

beforeEach(() => {
	vi.spyOn(console, 'error').mockImplementation(() => undefined);
	onlineManager.setOnline(true);
	held = { admin: ['usr-me', 'usr-robin'], developer: ['usr-morgan'], support: [] };
	stillInvited = [];
	slowGate = Promise.resolve();
	get.mockImplementation(async (url: string) =>
		url === '/User/current' ? currentUserAnswer() : listAnswer(url === rolesPath ? held : inOtherOrg)
	);
	post.mockImplementation((_url: string, body: { email: string; roleId: string }) => addRole(body));
	del.mockImplementation(dropRole);
	signIn('me');
});

afterEach(() => {
	cleanup();
	queryClient.clear();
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
	render(
		<QueryClientProvider client={queryClient}>
			<RouterProvider router={router as never} />
		</QueryClientProvider>,
	);
	await screen.findByRole('cell', { name: 'robin@example.com' });
	const go = (to: string) => act(async () => void router.navigate({ to: to as never }));
	return { router, client: queryClient, go, at: () => router.state.location.pathname };
}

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

function holdUnlink(answer: (url: string, sender: string) => unknown = dropRole) {
	const { promise, resolve } = deferred();
	let refusal: number | undefined;
	del.mockImplementationOnce(async (url: string) => {
		const sender = signedIn();
		await promise;
		if (refusal) { throw httpError(refusal); }
		return answer(url, sender);
	});
	return (refuseWith?: number) =>
		act(async () => {
			refusal = refuseWith;
			resolve();
		});
}

function holdSave() {
	const { promise, resolve } = deferred();
	post.mockImplementationOnce(async (_url, body) => {
		await promise;
		return addRole(body);
	});
	return () => act(async () => resolve());
}

function holdAccountReads() {
	const { promise, resolve } = deferred();
	const answerNow = get.getMockImplementation()!;
	get.mockImplementation(async (url: string) => {
		if (url === '/User/current') { await promise; }
		return answerNow(url);
	});
	return () => act(async () => resolve());
}

function holdListRead() {
	const { promise, resolve } = deferred();
	const early = listAnswer();
	get.mockImplementationOnce(async () => {
		await promise;
		return early;
	});
	return () => act(async () => resolve());
}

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

function inviteRobin() {
	held = { admin: ['usr-me', 'usr-morgan'], developer: ['usr-robin'], support: [] };
	stillInvited = ['usr-robin'];
}

async function startCancellingRobinsInvitation() {
	const answer = holdUnlink(() => ({ data: { deleted: true } }));
	await openMember('robin');
	await confirm('Cancel invite', 'Confirm cancellation');
	return answer;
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
		const save = holdSave();
		const reads = listReads();

		await click(box('support'));
		expect(box('support').checked).toBe(true);
		await waitFor(() => expect(box('support').disabled).toBe(true));

		await save();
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

	it('ignores a list read before the save, without closing the dialog of someone between two roles', async () => {
		const { client } = await renderAt();
		await openMember('morgan');
		const answerEarlyRead = holdListRead();
		void client.refetchQueries({ queryKey: ['org-1', 'roles'] });

		await click(box('developer'));
		await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Role removed successfully'));
		await act(pause);
		await answerEarlyRead();
		await act(pause);

		expect(box('developer').checked).toBe(false);
	});

	it('says so and updates the list when it saves after you have closed the dialog', async () => {
		const { router } = await renderAt();
		await openMember('morgan');
		const save = holdSave();
		await click(box('support'));
		await goBack(router);
		await save();

		await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Role added successfully'));
		await waitFor(() => expect(screen.getByRole('row', { name: /morgan/ }).textContent).toContain('support'));
	});

	it('has its change in the list when you come back, even if an older list is still on its way', async () => {
		const { client, router, go } = await renderAt();
		await openMember('morgan');
		const save = holdSave();
		await click(box('support'));
		const answerEarlyRead = holdListRead();
		void client.refetchQueries({ queryKey: ['org-1', 'roles'] });
		await goBack(router);
		await go('/org-1/roles');
		await save();
		await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Role added successfully'));
		await go('/org-1/users');
		await answerEarlyRead();

		await waitFor(() => expect(screen.getByRole('row', { name: /morgan/ }).textContent).toContain('support'));
	});

	it('leaves alone someone who has just accepted, when it saves while their invitation is being cancelled', async () => {
		inviteRobin();
		const { router } = await renderAt();
		const answerCancellation = await startCancellingRobinsInvitation();
		await goBack(router);
		await openMember('morgan');
		stillInvited = [];
		const reads = listReads();
		const answerRead = holdListRead();
		await answerCancellation(403);
		await waitFor(() => expect(listReads()).toBe(reads + 1));

		await click(box('support'));
		await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Role added successfully'));
		await answerRead();

		await waitFor(() => expect(toast.info).toHaveBeenCalledWith(expect.stringMatching(/^The invitation to robin/)));
		expect(holds('robin')).toEqual(['developer']);
	});

	it('keeps the change when cancelling an invitation gets a list read before it', async () => {
		inviteRobin();
		const { router } = await renderAt();
		const answerCancellation = await startCancellingRobinsInvitation();
		await goBack(router);
		await openMember('morgan');
		const answerRead = holdListRead();
		await answerCancellation(403);
		await click(box('support'));
		await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Role added successfully'));
		// Or the next list would put the box right again.
		holdListRead();
		await answerRead();

		await waitFor(() => expect(holds('robin')).toEqual([]));
		await act(pause);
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

	const elsewhere = [
		{ whose: 'another member’s dialog', path: '/org-1/users/usr-robin', name: 'robin' },
		{ whose: 'their dialog in another organization', path: '/org-2/users/usr-morgan', name: 'morgan' },
	];

	it.each(elsewhere)('leaves $whose open', async ({ path, name }) => {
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

	it.each(elsewhere)('does not hold $whose when the address moves straight to it', async ({ path, name }) => {
		const { go, at } = await renderAt();
		const finish = await startRemoval();
		await go(path);
		await waitFor(() => expect(within(dialog()).queryByRole('button', { name: 'Removing…' })).toBeNull());
		await finish();

		await act(pause);
		expect(at()).toBe(path);
		expect(dialogFor(name)).toBeTruthy();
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

	it('is not undone by a list read before it, after you have left the page', async () => {
		inviteRobin();
		const { client, router, go } = await renderAt();
		const answerCancellation = await startCancellingRobinsInvitation();
		const answerEarlyRead = holdListRead();
		void client.refetchQueries({ queryKey: ['org-1', 'roles'] });
		await goBack(router);
		await go('/org-1/roles');
		await answerCancellation();
		await answerEarlyRead();
		holdListRead();
		await go('/org-1/users');

		expect(await screen.findByRole('cell', { name: 'morgan@example.com' })).toBeTruthy();
		expect(screen.queryByRole('cell', { name: 'robin@example.com' })).toBeNull();
	});

	it.each([
		{ who: 'someone else', name: 'robin' },
		{ who: 'you', name: 'me' },
	])('neither holds nor closes the dialog when $who signed in before it fails', async ({ name }) => {
		const { at } = await renderAt();
		const finish = holdUnlink();
		await openMember('morgan');
		await confirm('Remove from organization', 'Confirm removal');
		await switchTo(name);
		await waitFor(() =>
			expect(within(dialog()).getByRole('button', { name: 'Remove from organization' })).toBeTruthy()
		);
		await finish(500);

		await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/^Couldn’t remove morgan/)));
		await act(pause);
		expect(at()).toBe('/org-1/users/usr-morgan');
		expect(dialogFor('morgan')).toBeTruthy();
	});

	it('removes nobody who accepts while you are offline', async () => {
		inviteRobin();
		await renderAt();
		const answerCancellation = await startCancellingRobinsInvitation();
		const answerRead = holdListRead();
		await answerCancellation(403);
		await act(async () => onlineManager.setOnline(false));
		await answerRead();
		await act(pause);
		stillInvited = [];
		await act(async () => onlineManager.setOnline(true));

		await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/^Couldn’t cancel/)));
		expect(holds('robin')).toEqual(['developer']);
	});

	it('removes nothing in the name of someone else who has signed in', async () => {
		inviteRobin();
		await renderAt();
		const answerCancellation = await startCancellingRobinsInvitation();
		const answerRead = holdListRead();
		await answerCancellation(403);
		await switchTo('morgan');
		await answerRead();

		await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/^Couldn’t cancel/)));
		expect(holds('robin')).toEqual(['developer']);
	});

	it('leaves the list of someone else who has signed in alone until it is read again', async () => {
		inviteRobin();
		await renderAt();
		const answerCancellation = await startCancellingRobinsInvitation();
		await switchTo('morgan');
		await waitFor(() => expect(dialogFor('robin')).toBeTruthy());
		const answerRead = holdListRead();
		await answerCancellation();

		await waitFor(() => expect(toast.success).toHaveBeenCalledWith(expect.stringMatching(/was cancelled/)));
		await act(pause);
		expect(dialogFor('robin')).toBeTruthy();
		await answerRead();
	});

	it('looks nothing up in the name of someone else who has signed in', async () => {
		inviteRobin();
		await renderAt();
		const answerCancellation = await startCancellingRobinsInvitation();
		await switchTo('morgan');
		await waitFor(() => expect(dialogFor('robin')).toBeTruthy());
		const reads = listReads();
		await answerCancellation(403);

		await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/^Couldn’t cancel/)));
		await act(pause);
		// The page's own refresh.
		expect(listReads()).toBe(reads + 1);
	});
});

describe('leaving the organization', () => {
	const leave = () => confirm('Leave organization', 'Confirm leave');
	const left = () => expect(toast.success).toHaveBeenCalledWith('You’ve left the organization.');
	const inSearchAndMenu = () => Object.keys((authStore.getConnectionById(OverallAppSignIn).user as User).roles);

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
		await waitFor(() => expect(client.getQueryState(['org-1', 'roles'])).toBeUndefined());
	});

	it('lists the organization nowhere, even while your organizations are read again', async () => {
		const { client } = await renderAt();
		await client.fetchQuery(getCurrentUserQueryOptions());
		expect(inSearchAndMenu()).toEqual(['org-1', 'org-2']);
		await openMember('me');
		const release = holdAccountReads();
		await leave();

		expect(await screen.findByText(/^Your organizations/)).toHaveProperty('textContent', 'Your organizations: Other');
		await waitFor(() => expect(client.isFetching({ queryKey: ['current-user'] })).toBe(1));
		expect(inSearchAndMenu()).toEqual(['org-2']);
		await release();
		await waitFor(() => expect(client.isFetching()).toBe(0));
		expect(screen.getByText('Your organizations: Other')).toBeTruthy();
		expect(inSearchAndMenu()).toEqual(['org-2']);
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
		expect(inSearchAndMenu()).toEqual(['org-2']);
		await waitFor(() => expect(get).toHaveBeenLastCalledWith('/User/current', undefined));
		expect(toast.error).not.toHaveBeenCalled();
	});

	it('keeps the list of a page that is still on screen while the next one loads, and no longer', async () => {
		const { client, router, go } = await renderAt();
		const gate = deferred();
		slowGate = gate.promise;
		const release = holdUnlink();
		await openMember('me');
		await leave();
		await goBack(router);
		await go('/org-2/slow');
		await release();
		await waitFor(left);

		// Renders the page again, which would read a list that has gone.
		await click(screen.getByRole('button', { name: 'Add' }));
		await act(pause);
		expect(toast.error).not.toHaveBeenCalled();
		await act(async () => gate.resolve());
		expect(await screen.findByText('Slow page')).toBeTruthy();
		await waitFor(() => expect(client.getQueryState(['org-1', 'roles'])).toBeUndefined());
	});

	it('does not read the list for something else that finishes after you have left', async () => {
		inviteRobin();
		const { router } = await renderAt();
		const answerCancellation = await startCancellingRobinsInvitation();
		await goBack(router);
		await openMember('me');
		await leave();
		expect(await screen.findByText('Your organizations: Other')).toBeTruthy();
		const reads = listReads();
		await answerCancellation();

		await waitFor(() =>
			expect(toast.success).toHaveBeenCalledWith('The invitation to robin@example.com was cancelled.')
		);
		await act(pause);
		expect(listReads()).toBe(reads);
		expect(toast.error).not.toHaveBeenCalled();
	});

	it('only refreshes the list for someone else who has signed in before it finishes', async () => {
		const { at } = await renderAt();
		const release = holdUnlink();
		await openMember('me');
		await leave();
		await switchTo('robin');
		await waitFor(() => expect(dialogFor('me')).toBeTruthy());
		await release();
		await waitFor(left);

		expect(await screen.findByRole('cell', { name: 'robin@example.com' })).toBeTruthy();
		expect(screen.queryByRole('cell', { name: 'me@example.com' })).toBeNull();
		expect(at()).toBe('/org-1/users/usr-me');
		expect(inSearchAndMenu()).toEqual(['org-1', 'org-2']);
	});

	it('leaves you where you are when you were added back and signed in again before it finishes', async () => {
		const { at } = await renderAt();
		const release = holdUnlink(() => ({ data: { deleted: true } }));
		await openMember('me');
		await leave();
		await switchTo('me');
		await release();
		await waitFor(left);

		await act(pause);
		expect(at()).toBe('/org-1/users/usr-me');
		expect(inSearchAndMenu()).toEqual(['org-1', 'org-2']);
	});

	it.each(['robin', 'me'])('changes nothing for whoever signs in while home loads: %s', async (name) => {
		await renderAt();
		const gate = deferred();
		slowGate = gate.promise;
		await openMember('me');
		await leave();
		await waitFor(left);
		held.admin = ['usr-me', 'usr-robin'];
		await switchTo(name);
		const release = holdAccountReads();
		await act(async () => gate.resolve());

		await waitFor(() => expect(get).toHaveBeenLastCalledWith('/User/current', undefined));
		await act(pause);
		expect(inSearchAndMenu()).toEqual(['org-1', 'org-2']);
		await release();
		expect(await screen.findByText(/^Your organizations/)).toBeTruthy();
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
