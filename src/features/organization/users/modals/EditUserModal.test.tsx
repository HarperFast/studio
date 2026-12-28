/**
 * @vitest-environment jsdom
 */
import { authStore } from '@/features/auth/store/authStore';
import { ResendInviteButton } from '@/features/organization/users/components/ResendInviteButton';
import type { SchemaOrganizationRole, SchemaUser } from '@/integrations/api/api.gen';
import { mutationErrorHandler } from '@/react-query/queryClient';
import { MutationCache, onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError, AxiosHeaders } from 'axios';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const { get, post, del, toast } = vi.hoisted(() => ({
	get: vi.fn(),
	post: vi.fn(),
	del: vi.fn(),
	toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock('@/config/apiClient', () => ({ apiClient: { get, post, delete: del } }));
vi.mock('@tanstack/react-router', () => ({ useParams: () => ({ organizationId: 'org-1' }) }));
vi.mock('sonner', () => ({ toast }));
// Stable identities: both land in hook dependency arrays.
const { auth, permissions } = vi.hoisted(() => ({
	auth: { user: { email: 'admin@example.com' } },
	permissions: { create: true, remove: true, update: true, view: true },
}));
vi.mock('@/hooks/useAuth', () => ({ useCloudAuth: () => auth }));
vi.mock('@/hooks/usePermissions', () => ({ useOrganizationRolePermissions: () => permissions }));

import { EditUserModal } from './EditUserModal';

// The shared error toast logs with console.error first; keep it out of the test output.
const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

beforeAll(() => {
	Element.prototype.hasPointerCapture ??= () => false;
	Element.prototype.setPointerCapture ??= () => undefined;
	Element.prototype.releasePointerCapture ??= () => undefined;
	Element.prototype.scrollIntoView ??= () => undefined;
});

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
	onlineManager.setOnline(true);
});

function httpError(status: number) {
	return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', undefined, undefined, {
		status,
		statusText: '',
		headers: {},
		config: { headers: new AxiosHeaders() },
		data: '',
	});
}

const orgRoles = [
	{ id: 'role-admin', roleName: 'admin', userIds: [] },
	{ id: 'role-dev', roleName: 'developer', userIds: [] },
] as unknown as SchemaOrganizationRole[];

function user(overrides: Partial<SchemaUser>): SchemaUser {
	return {
		id: 'usr-1',
		email: 'invitee@example.com',
		status: 'PENDING',
		roles: [orgRoles[1]],
		...overrides,
	} as SchemaUser;
}

function membersWith(
	status: SchemaUser['status'] | null,
	roleIds = ['role-dev'],
	colleagueRoleIds = ['role-admin'],
) {
	return orgRoles.map((role) => {
		const users = [
			...(status && roleIds.includes(role.id) ? [{ id: 'usr-1', email: 'invitee@example.com', status }] : []),
			...(colleagueRoleIds.includes(role.id)
				? [{ id: 'usr-2', email: 'colleague@example.com', status: 'ACTIVE' }]
				: []),
		];
		return { ...role, userIds: users.map(({ id }) => id), users };
	});
}

function listedIds(client: QueryClient) {
	return (client.getQueryData<SchemaOrganizationRole[]>(['org-1', 'roles']) ?? []).flatMap((role) => [
		...role.userIds,
		...(role.users ?? []).map((member) => member.id),
	]);
}

function deferred<T>() {
	let resolve: (value: T) => void = () => undefined;
	const promise = new Promise<T>((settle) => (resolve = settle));
	return { promise, resolve };
}

async function renderModal(data: SchemaUser) {
	get.mockResolvedValue({ data: membersWith(data.status ?? null, data.roles?.map((role) => role.id)) });
	const onUserUpdated = vi.fn();
	const closeModal = vi.fn();
	// The app's own mutation cache, so a test sees the shared error toast exactly when production would.
	const client = new QueryClient({
		mutationCache: new MutationCache({ onError: mutationErrorHandler }),
		defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
	});
	const page = (withDialog: boolean, shown = data) => (
		<QueryClientProvider client={client}>
			<div data-testid="row">
				<ResendInviteButton user={data} />
			</div>
			{withDialog && (
				<EditUserModal
					closeModal={closeModal}
					data={shown}
					isModalOpen
					onUserUpdated={onUserUpdated}
					orgUserCount={3}
					orgAdminCount={2}
				/>
			)}
		</QueryClientProvider>
	);
	const { rerender } = render(page(true));
	await screen.findByText('developer');
	return {
		onUserUpdated,
		closeModal,
		client,
		closeDialog: () => rerender(page(false)),
		openDialog: (shown?: SchemaUser) => rerender(page(true, shown)),
	};
}

const rowResend = () => within(screen.getByTestId('row')).getByRole('button', { name: /resend invite/i, hidden: true });

async function confirm(idle: RegExp, confirmation: RegExp) {
	fireEvent.click(screen.getByRole('button', { name: idle }));
	await act(async () => {
		fireEvent.click(screen.getByRole('button', { name: confirmation }));
	});
}

const cancelInvite = () => confirm(/^cancel invite$/i, /confirm cancellation/i);
const inviteDeletes = () => del.mock.calls.filter(([url]) => String(url).startsWith('/UserInvite/'));
const roleUnlinks = () => del.mock.calls.filter(([url]) => String(url).startsWith('/OrganizationRole/'));
const ownFailureToast = 'Couldn’t cancel the invitation to invitee@example.com. Please try again.';
const sharedErrorToast = (status: number) =>
	['Error', expect.objectContaining({ description: `Request failed with status code ${status}` })] as const;

describe('EditUserModal — a pending invitation', () => {
	it('cancels it through DELETE /UserInvite/{id}, not by unlinking its roles', async () => {
		del.mockResolvedValue({ data: { deleted: true } });
		const { onUserUpdated, client } = await renderModal(user({}));
		// Still listed when the dialog closes: dropping it first would unmount the dialog under its URL.
		onUserUpdated.mockImplementation(() => expect(listedIds(client)).toContain('usr-1'));

		await cancelInvite();

		expect(del).toHaveBeenCalledTimes(1);
		expect(del).toHaveBeenCalledWith('/UserInvite/usr-1');
		expect(toast.success).toHaveBeenCalledWith('The invitation to invitee@example.com was cancelled.');
		expect(toast.error).not.toHaveBeenCalled();
		expect(onUserUpdated).toHaveBeenCalledTimes(1);
		expect(onUserUpdated).toHaveReturned();
		expect(listedIds(client)).not.toContain('usr-1');
	});

	it('holds Cancel invite back while a resend for the same user is in flight', async () => {
		let settle: (value: unknown) => void = () => undefined;
		post.mockReturnValue(new Promise((resolve) => (settle = resolve)));
		await renderModal(user({}));
		const cancel = screen.getByRole('button', { name: /^cancel invite$/i });
		expect(cancel.hasAttribute('disabled')).toBe(false);

		await act(async () => {
			fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /resend invite/i }));
		});
		expect(post).toHaveBeenCalledWith('/UserInvite/', { email: 'invitee@example.com', roleId: 'role-dev' });
		// useIsMutating hears of it through React Query's batched notify, a timer later.
		await waitFor(() => expect(cancel.hasAttribute('disabled')).toBe(true));
		expect(cancel.textContent).toMatch(/^\s*cancel invite$/i);

		await act(async () => settle({ data: {} }));
		await waitFor(() => expect(cancel.hasAttribute('disabled')).toBe(false));
	});

	it('keeps Resend disabled from the moment a cancellation starts', async () => {
		let settle: (value: unknown) => void = () => undefined;
		del.mockReturnValue(new Promise((resolve) => (settle = resolve)));
		await renderModal(user({}));
		const resend = within(screen.getByRole('dialog')).getByRole('button', { name: /resend invite/i });
		expect(resend.hasAttribute('disabled')).toBe(false);

		await cancelInvite();
		expect(resend.hasAttribute('disabled')).toBe(true);

		await act(async () => settle({ data: { deleted: true } }));
		expect(toast.success).toHaveBeenCalledWith('The invitation to invitee@example.com was cancelled.');
		expect(resend.hasAttribute('disabled')).toBe(true);
		fireEvent.click(resend);
		expect(post).not.toHaveBeenCalled();
	});

	it('says so and refetches when the invitation is no longer pending (404)', async () => {
		del.mockRejectedValue(httpError(404));
		const { onUserUpdated } = await renderModal(user({}));

		await cancelInvite();

		expect(inviteDeletes()).toHaveLength(1);
		expect(roleUnlinks()).toHaveLength(0);
		expect(toast.info).toHaveBeenCalledWith(
			'The invitation to invitee@example.com is no longer pending. It was accepted or already cancelled.',
		);
		expect(toast.success).not.toHaveBeenCalled();
		expect(toast.error).not.toHaveBeenCalled();
		expect(consoleError).not.toHaveBeenCalled();
		expect(onUserUpdated).toHaveBeenCalledTimes(1);
	});

	it('falls back to unlinking only this organization’s roles when the cancellation is refused (403)', async () => {
		del.mockImplementation((url: string) =>
			url.startsWith('/UserInvite/') ? Promise.reject(httpError(403)) : Promise.resolve({ data: { deleted: true } })
		);
		const { onUserUpdated, client } = await renderModal(user({}));

		await cancelInvite();

		expect(inviteDeletes()).toHaveLength(1);
		expect(get).toHaveBeenCalledTimes(2);
		expect(roleUnlinks()).toEqual([['/OrganizationRole/role/role-dev/user/usr-1']]);
		expect(toast.success).toHaveBeenCalledWith(
			'The invitation to invitee@example.com was removed from this organization.',
			expect.objectContaining({ description: expect.stringMatching(/organization you don’t manage/) }),
		);
		expect(toast.error).not.toHaveBeenCalled();
		expect(consoleError).not.toHaveBeenCalled();
		expect(listedIds(client)).not.toContain('usr-1');
		expect(onUserUpdated).toHaveBeenCalledTimes(1);
	});

	it.each([
		['accepted it in the meantime', 'ACTIVE' as const],
		['has left this organization', null],
	])('unlinks nothing on a 403 when a fresh read shows the user %s', async (_case, status) => {
		del.mockRejectedValue(httpError(403));
		const { onUserUpdated, client } = await renderModal(user({}));
		get.mockResolvedValue({ data: membersWith(status) });

		await cancelInvite();

		expect(get).toHaveBeenLastCalledWith('/OrganizationRole/org-1');
		expect(roleUnlinks()).toHaveLength(0);
		expect(toast.info).toHaveBeenCalledWith(
			'The invitation to invitee@example.com is no longer pending. It was accepted or already cancelled.',
		);
		expect(toast.success).not.toHaveBeenCalled();
		expect(toast.error).not.toHaveBeenCalled();
		expect(client.getQueryData<SchemaOrganizationRole[]>(['org-1', 'roles'])).toEqual(membersWith(status));
		expect(onUserUpdated).toHaveBeenCalledTimes(1);
	});

	it('does not let the 403 re-read join a member-list poll sent before it', async () => {
		del.mockRejectedValue(httpError(403));
		const { client } = await renderModal(user({}));
		const poll = deferred<{ data: unknown }>();
		get.mockReturnValueOnce(poll.promise);
		void client.refetchQueries({ queryKey: ['org-1', 'roles'] });
		await waitFor(() => expect(client.getQueryState(['org-1', 'roles'])?.fetchStatus).toBe('fetching'));
		get.mockResolvedValue({ data: membersWith('ACTIVE') });

		await cancelInvite();
		await act(async () => poll.resolve({ data: membersWith('PENDING') }));

		await waitFor(() => expect(toast.info).toHaveBeenCalled());
		expect(roleUnlinks()).toHaveLength(0);
		expect(toast.success).not.toHaveBeenCalled();
	});

	it('cannot be dismissed while the cancellation is in flight', async () => {
		const response = deferred<unknown>();
		del.mockReturnValue(response.promise);
		const { closeModal } = await renderModal(user({}));
		fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
		expect(closeModal).toHaveBeenCalledTimes(1);

		await cancelInvite();
		fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
		expect(closeModal).toHaveBeenCalledTimes(1);

		await act(async () => response.resolve({ data: { deleted: true } }));
	});

	it('holds the row’s Resend back until the cancellation has a verdict, even if the dialog is gone', async () => {
		const response = deferred<unknown>();
		del.mockReturnValue(response.promise);
		const { closeDialog } = await renderModal(user({}));
		expect(rowResend().hasAttribute('disabled')).toBe(false);

		await cancelInvite();
		closeDialog();
		await waitFor(() => expect(rowResend().hasAttribute('disabled')).toBe(true));
		fireEvent.click(rowResend());
		expect(post).not.toHaveBeenCalled();

		await act(async () => response.resolve({ data: { deleted: true } }));
		await waitFor(() => expect(rowResend().hasAttribute('disabled')).toBe(false));
	});

	it('unlinks nothing when the fresh read itself fails', async () => {
		del.mockRejectedValue(httpError(403));
		const { onUserUpdated } = await renderModal(user({}));
		get.mockRejectedValue(httpError(500));

		await cancelInvite();

		expect(roleUnlinks()).toHaveLength(0);
		expect(toast.error).toHaveBeenCalledWith(ownFailureToast);
		expect(toast.success).not.toHaveBeenCalled();
		expect(onUserUpdated).toHaveBeenCalledTimes(1);
	});

	it('reports a failed fallback and still refetches', async () => {
		del.mockImplementation((url: string) => Promise.reject(httpError(url.startsWith('/UserInvite/') ? 403 : 500)));
		const { onUserUpdated } = await renderModal(user({}));

		await cancelInvite();

		expect(roleUnlinks()).toHaveLength(1);
		expect(toast.error.mock.calls).toEqual([[...sharedErrorToast(500)], [ownFailureToast]]);
		expect(toast.success).not.toHaveBeenCalled();
		expect(onUserUpdated).toHaveBeenCalledTimes(1);
	});

	it('does not fall back on any other failure', async () => {
		del.mockRejectedValue(httpError(500));
		const { onUserUpdated } = await renderModal(user({}));

		await cancelInvite();

		expect(inviteDeletes()).toHaveLength(1);
		expect(roleUnlinks()).toHaveLength(0);
		expect(toast.error.mock.calls).toEqual([[...sharedErrorToast(500)], [ownFailureToast]]);
		expect(onUserUpdated).toHaveBeenCalledTimes(1);
	});

	it('keeps its role read-only and offers no "remove from organization"', async () => {
		await renderModal(user({}));

		for (const checkbox of screen.getAllByRole('checkbox')) {
			expect(checkbox.hasAttribute('disabled')).toBe(true);
		}
		expect(screen.queryByRole('button', { name: /remove from organization/i })).toBeNull();
		expect(screen.getByText(/hasn’t been accepted yet, so its role can’t be changed/)).toBeTruthy();
	});
});

const removalButton = () => screen.getByRole('button', { name: /^(remove from|leave) organization$/i });
const confirmButton = () => screen.getByRole('button', { name: /confirm (removal|leave)/i });
const roleBox = (name: string) => screen.getByRole('checkbox', { name });
const isDisabled = (element: HTMLElement) => element.hasAttribute('disabled');
const rolesLocked = () => screen.getAllByRole('checkbox').every(isDisabled);
const unlinkOf = (roleId: string) => [`/OrganizationRole/role/${roleId}/user/usr-1`];

async function removeFromOrg() {
	await waitFor(() => expect(isDisabled(removalButton())).toBe(false));
	fireEvent.click(removalButton());
	await act(async () => {
		fireEvent.click(confirmButton());
	});
}

function interruptAfter(request: typeof get, interrupt: () => void) {
	const answer = request.getMockImplementation()!;
	request.mockImplementationOnce(async (...args) => {
		const response = await answer(...args);
		interrupt();
		return response;
	});
}

async function toggleRole(name: string) {
	await act(async () => {
		fireEvent.click(roleBox(name));
	});
}

describe('EditUserModal — an active member', () => {
	const member = user({ status: 'ACTIVE' });
	const yourself = user({ status: 'ACTIVE', email: auth.user.email });
	const yourselfAsAdmin = { ...yourself, roles: orgRoles };

	it('still removes them by unlinking their roles, never through /UserInvite/', async () => {
		del.mockResolvedValue({ data: { deleted: true } });
		const { onUserUpdated } = await renderModal(member);

		expect(screen.queryByRole('button', { name: /^cancel invite$/i })).toBeNull();
		await removeFromOrg();

		expect(inviteDeletes()).toHaveLength(0);
		expect(roleUnlinks()).toEqual([unlinkOf('role-dev')]);
		expect(toast.success).toHaveBeenCalledWith('invitee@example.com was removed from the organization.');
		expect(onUserUpdated).toHaveBeenCalledTimes(1);
	});

	it('keeps its role checkboxes editable', async () => {
		await renderModal(member);

		expect(screen.getAllByRole('checkbox').some((checkbox) => !checkbox.hasAttribute('disabled'))).toBe(true);
	});

	it.each([
		['removing them', member, 'invitee@example.com was removed from the organization.'],
		['leaving yourself', yourself, 'You’ve left the organization.'],
	])('revokes a role ticked since the member list was last read, when %s', async (_case, data, success) => {
		del.mockResolvedValue({ data: { deleted: true } });
		post.mockResolvedValue({ data: {} });
		const { onUserUpdated } = await renderModal(data);

		await toggleRole('admin');
		expect(post).toHaveBeenCalledWith('/OrganizationRole/', { email: data.email, roleId: 'role-admin' });
		get.mockResolvedValue({ data: membersWith('ACTIVE', ['role-admin', 'role-dev']) });
		await removeFromOrg();

		await waitFor(() => expect(onUserUpdated).toHaveBeenCalledTimes(1));
		expect(roleUnlinks()).toHaveLength(2);
		expect(roleUnlinks()).toEqual(expect.arrayContaining([unlinkOf('role-admin'), unlinkOf('role-dev')]));
		expect(toast.success).toHaveBeenLastCalledWith(success);
		expect(toast.error).not.toHaveBeenCalled();
	});

	it('goes by the ids on each role, whether or not it also has the member’s details', async () => {
		del.mockResolvedValue({ data: { deleted: true } });
		await renderModal(member);
		get.mockResolvedValue({
			data: [
				...membersWith('ACTIVE'),
				{ id: 'role-ops', roleName: 'operator', userIds: ['usr-1'], users: [null] },
				{ id: 'role-empty', roleName: 'auditor' },
			],
		});

		await removeFromOrg();

		expect(roleUnlinks()).toEqual([unlinkOf('role-dev'), unlinkOf('role-ops')]);
		expect(toast.success).toHaveBeenCalledWith('invitee@example.com was removed from the organization.');
	});

	it('does not take the roles from a member-list poll sent before the tick was saved', async () => {
		del.mockResolvedValue({ data: { deleted: true } });
		post.mockResolvedValue({ data: {} });
		const { client, onUserUpdated } = await renderModal(member);
		const poll = deferred<{ data: unknown }>();
		get.mockReturnValueOnce(poll.promise);
		void client.refetchQueries({ queryKey: ['org-1', 'roles'] });
		await waitFor(() => expect(client.getQueryState(['org-1', 'roles'])?.fetchStatus).toBe('fetching'));

		await toggleRole('admin');
		get.mockResolvedValue({ data: membersWith('ACTIVE', ['role-admin', 'role-dev']) });
		await removeFromOrg();
		await act(async () => poll.resolve({ data: membersWith('ACTIVE') }));

		await waitFor(() => expect(onUserUpdated).toHaveBeenCalledTimes(1));
		expect(roleUnlinks()).toEqual(expect.arrayContaining([unlinkOf('role-admin'), unlinkOf('role-dev')]));
	});

	it('keeps to the roles it is reading when an invitation is cancelled in the meantime', async () => {
		const read = deferred<{ data: unknown }>();
		del.mockImplementation((url: string) =>
			url.startsWith('/UserInvite/') ? Promise.reject(httpError(403)) : Promise.resolve({ data: { deleted: true } })
		);
		const { closeDialog, openDialog } = await renderModal(member);
		get.mockReturnValueOnce(read.promise);
		await removeFromOrg();

		closeDialog();
		openDialog(user({ id: 'usr-3', email: 'pending@example.com' }));
		await cancelInvite();
		expect(inviteDeletes()).toHaveLength(1);
		await act(async () => read.resolve({ data: membersWith('ACTIVE', ['role-admin', 'role-dev']) }));

		expect(roleUnlinks()).toHaveLength(2);
		expect(roleUnlinks()).toEqual(expect.arrayContaining([unlinkOf('role-admin'), unlinkOf('role-dev')]));
	});

	it('does not settle for an older read of the same person that is still in flight', async () => {
		const older = deferred<{ data: unknown }>();
		del.mockImplementation((url: string) =>
			url.startsWith('/UserInvite/') ? Promise.reject(httpError(403)) : Promise.resolve({ data: { deleted: true } })
		);
		const { closeDialog, openDialog } = await renderModal(user({}));
		get.mockReturnValueOnce(older.promise);
		await cancelInvite();

		closeDialog();
		get.mockResolvedValue({ data: membersWith('ACTIVE', ['role-admin', 'role-dev']) });
		openDialog(member);
		await removeFromOrg();
		await act(async () => older.resolve({ data: membersWith('ACTIVE') }));

		expect(roleUnlinks()).toHaveLength(2);
		expect(roleUnlinks()).toEqual(expect.arrayContaining([unlinkOf('role-admin'), unlinkOf('role-dev')]));
	});

	it('does not put someone back on the list who was dropped from it during the read', async () => {
		const read = deferred<{ data: unknown }>();
		del.mockResolvedValue({ data: { deleted: true } });
		const { client, closeDialog, openDialog } = await renderModal(member);
		get.mockReturnValueOnce(read.promise);
		await removeFromOrg();

		closeDialog();
		openDialog(user({ id: 'usr-2', email: 'colleague@example.com' }));
		await cancelInvite();
		await act(async () => read.resolve({ data: membersWith('ACTIVE', ['role-admin', 'role-dev']) }));

		expect(roleUnlinks()).toHaveLength(2);
		expect(listedIds(client)).not.toContain('usr-2');
	});

	it.each([
		['they have', member, 'invitee@example.com was removed from the organization.'],
		['you have', yourself, 'You’ve left the organization.'],
	])('unlinks nothing when a fresh read shows %s already left', async (_case, data, success) => {
		const { onUserUpdated } = await renderModal(data);
		get.mockResolvedValue({ data: membersWith(null) });

		await removeFromOrg();

		expect(roleUnlinks()).toHaveLength(0);
		expect(toast.success).toHaveBeenCalledWith(success);
		expect(onUserUpdated).toHaveBeenCalledTimes(1);
	});

	it.each([
		[
			'remove them',
			member,
			'Couldn’t remove invitee@example.com from the organization. Please try again.',
			'Their current roles couldn’t be read, so none of them were removed.',
		],
		[
			'leave',
			yourself,
			'Something went wrong leaving the organization. Please try again.',
			'Your current roles couldn’t be read, so none of them were removed.',
		],
	])(
		'says it did not %s, and unlinks nothing, when the roles cannot be read',
		async (_case, data, title, description) => {
			del.mockResolvedValue({ data: { deleted: true } });
			const failure = httpError(500);
			const { onUserUpdated } = await renderModal(data);
			get.mockRejectedValue(failure);

			await removeFromOrg();

			expect(del).not.toHaveBeenCalled();
			expect(consoleError.mock.calls).toEqual([[failure]]);
			expect(toast.error.mock.calls).toEqual([[title, { description }]]);
			expect(toast.success).not.toHaveBeenCalled();
			expect(onUserUpdated).toHaveBeenCalledTimes(1);
		},
	);

	it('says so at once when you are offline, and removes nobody when you reconnect', async () => {
		del.mockResolvedValue({ data: { deleted: true } });
		const { onUserUpdated } = await renderModal(member);
		get.mockRejectedValue(new AxiosError('Network Error', AxiosError.ERR_NETWORK));
		onlineManager.setOnline(false);

		await removeFromOrg();
		expect(toast.error).toHaveBeenCalledTimes(1);
		expect(onUserUpdated).toHaveBeenCalledTimes(1);

		get.mockResolvedValue({ data: membersWith('ACTIVE') });
		await act(async () => onlineManager.setOnline(true));
		expect(del).not.toHaveBeenCalled();
	});

	describe.each([
		['the connection drops', () => onlineManager.setOnline(false)],
		['you sign out', () => authStore.signOutAllLocally()],
	])('when %s during a removal', (_event, interrupt) => {
		it.each([
			['reading someone’s roles', member, get, [], 'Couldn’t remove invitee@example.com from the organization.'],
			['reading your own roles', yourselfAsAdmin, get, [], 'Something went wrong leaving the organization.'],
			[
				'dropping one of your roles',
				yourselfAsAdmin,
				del,
				['role-dev'],
				'Something went wrong leaving the organization.',
			],
		])('stops for good after %s', async (_case, data, request, sent, failed) => {
			const { onUserUpdated } = await renderModal(data);
			del.mockResolvedValue({ data: { deleted: true } });
			interruptAfter(request, interrupt);

			await removeFromOrg();
			await waitFor(() => expect(onUserUpdated).toHaveBeenCalledTimes(1));
			await act(async () => onlineManager.setOnline(true));

			expect(roleUnlinks()).toEqual(sent.map(unlinkOf));
			expect(toast.error.mock.calls).toEqual([[`${failed} Please try again.`]]);
			expect(toast.success).not.toHaveBeenCalled();
		});

		it('still says you have left if your last role was already dropped', async () => {
			await renderModal(yourself);
			del.mockResolvedValue({ data: { deleted: true } });
			interruptAfter(del, interrupt);

			await removeFromOrg();

			expect(roleUnlinks()).toEqual([unlinkOf('role-dev')]);
			expect(toast.success).toHaveBeenCalledWith('You’ve left the organization.');
			expect(toast.error).not.toHaveBeenCalled();
		});
	});

	it.each([
		['admin', ['role-dev']],
		['member', []],
	])('keeps your roles and says why when a fresh read shows you are the only %s', async (last, colleagueRoleIds) => {
		const { onUserUpdated } = await renderModal(yourselfAsAdmin);
		get.mockResolvedValue({ data: membersWith('ACTIVE', ['role-admin', 'role-dev'], colleagueRoleIds) });

		await removeFromOrg();

		expect(del).not.toHaveBeenCalled();
		expect(toast.error.mock.calls).toEqual([[`You’re the only ${last} of this organization, so you can’t leave.`]]);
		expect(toast.success).not.toHaveBeenCalled();
		expect(onUserUpdated).toHaveBeenCalledTimes(1);
		await waitFor(() => expect(rolesLocked()).toBe(false));
	});

	it('says it did not remove them when a role could not be unlinked', async () => {
		del.mockImplementation((url: string) =>
			url.includes('role-dev') ? Promise.reject(httpError(500)) : Promise.resolve({ data: { deleted: true } })
		);
		const { onUserUpdated } = await renderModal(member);
		get.mockResolvedValue({ data: membersWith('ACTIVE', ['role-admin', 'role-dev']) });

		await removeFromOrg();

		expect(roleUnlinks()).toHaveLength(2);
		expect(toast.error.mock.calls).toEqual([
			[...sharedErrorToast(500)],
			['Couldn’t remove invitee@example.com from the organization. Please try again.'],
		]);
		expect(toast.success).not.toHaveBeenCalled();
		expect(onUserUpdated).toHaveBeenCalledTimes(1);
	});

	it.each([
		['added', 'admin', post],
		['removed', 'developer', del],
	])('waits for a role still being %s, even from before the dialog was reopened', async (_case, role, request) => {
		const save = deferred<unknown>();
		request.mockReturnValue(save.promise);
		const { closeDialog, openDialog } = await renderModal(member);
		expect(isDisabled(removalButton())).toBe(false);

		await toggleRole(role);
		await waitFor(() => expect(isDisabled(removalButton())).toBe(true));
		closeDialog();
		openDialog();
		expect(isDisabled(removalButton())).toBe(true);

		await act(async () => save.resolve({ data: {} }));
		await waitFor(() => expect(isDisabled(removalButton())).toBe(false));
	});

	it('ignores a confirmation that arrives before the button has heard of a role change', async () => {
		del.mockResolvedValue({ data: { deleted: true } });
		const save = deferred<unknown>();
		post.mockReturnValue(save.promise);
		const { onUserUpdated } = await renderModal(member);
		fireEvent.click(removalButton());
		const reads = get.mock.calls.length;

		fireEvent.click(roleBox('admin'));
		expect(isDisabled(confirmButton())).toBe(false);
		await act(async () => {
			fireEvent.click(confirmButton());
		});
		expect(post).toHaveBeenCalledTimes(1);
		expect(del).not.toHaveBeenCalled();
		expect(get).toHaveBeenCalledTimes(reads);

		get.mockResolvedValue({ data: membersWith('ACTIVE', ['role-admin', 'role-dev']) });
		await act(async () => save.resolve({ data: {} }));
		await waitFor(() => expect(isDisabled(confirmButton())).toBe(false));
		await act(async () => {
			fireEvent.click(confirmButton());
		});
		expect(roleUnlinks()).toHaveLength(2);
		expect(onUserUpdated).toHaveBeenCalledTimes(1);
	});

	it('runs one removal however often it is confirmed before the button re-renders', async () => {
		del.mockResolvedValue({ data: { deleted: true } });
		const { onUserUpdated } = await renderModal(member);
		fireEvent.click(removalButton());

		await act(async () => {
			fireEvent.click(confirmButton());
			fireEvent.click(confirmButton());
		});

		expect(roleUnlinks()).toEqual([unlinkOf('role-dev')]);
		expect(toast.success).toHaveBeenCalledTimes(1);
		expect(onUserUpdated).toHaveBeenCalledTimes(1);
	});

	it('takes no role changes while the removal is running, even after the dialog is reopened', async () => {
		const read = deferred<{ data: unknown }>();
		del.mockResolvedValue({ data: { deleted: true } });
		const { closeDialog, openDialog, closeModal } = await renderModal(member);
		get.mockReturnValue(read.promise);

		await removeFromOrg();
		expect(rolesLocked()).toBe(true);
		closeDialog();
		openDialog();
		expect(rolesLocked()).toBe(true);
		expect(isDisabled(removalButton())).toBe(true);
		fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
		expect(closeModal).not.toHaveBeenCalled();

		await act(async () => read.resolve({ data: membersWith('ACTIVE') }));
		expect(roleUnlinks()).toEqual([unlinkOf('role-dev')]);
	});

	it('takes no role changes for anyone else while you leave, so the only other admin stays one', async () => {
		const read = deferred<{ data: unknown }>();
		del.mockResolvedValue({ data: { deleted: true } });
		const { closeDialog, openDialog } = await renderModal(yourselfAsAdmin);
		get.mockReturnValue(read.promise);
		await removeFromOrg();

		closeDialog();
		openDialog(user({ id: 'usr-2', email: 'colleague@example.com', status: 'ACTIVE', roles: [orgRoles[0]] }));
		expect(rolesLocked()).toBe(true);

		await act(async () => read.resolve({ data: membersWith('ACTIVE', ['role-admin', 'role-dev']) }));
		await waitFor(() => expect(rolesLocked()).toBe(false));
	});

	it('gives up your own admin role only after your other roles, which it is needed to drop', async () => {
		const other = deferred<unknown>();
		del.mockImplementation((url: string) =>
			url.includes('role-dev') ? other.promise : Promise.resolve({ data: { deleted: true } })
		);
		const { onUserUpdated } = await renderModal(yourselfAsAdmin);

		await removeFromOrg();
		expect(roleUnlinks()).toEqual([unlinkOf('role-dev')]);

		await act(async () => other.resolve({ data: { deleted: true } }));
		expect(roleUnlinks()).toEqual([unlinkOf('role-dev'), unlinkOf('role-admin')]);
		expect(toast.success).toHaveBeenCalledWith('You’ve left the organization.');
		expect(onUserUpdated).toHaveBeenCalledTimes(1);
	});

	it('keeps your own admin role when another of your roles could not be dropped, so you can try again', async () => {
		del.mockRejectedValue(httpError(500));
		const { onUserUpdated } = await renderModal(yourselfAsAdmin);

		await removeFromOrg();

		expect(roleUnlinks()).toEqual([unlinkOf('role-dev')]);
		expect(toast.error).toHaveBeenLastCalledWith('Something went wrong leaving the organization. Please try again.');
		expect(toast.success).not.toHaveBeenCalled();
		expect(onUserUpdated).toHaveBeenCalledTimes(1);
	});
});
