/** @vitest-environment jsdom */
import { Dialog } from '@/components/ui/dialog';
import { authStore } from '@/features/auth/store/authStore';
import type { LocalUser } from '@/integrations/api/api.patch';
import type { AlterUserRequestBody } from '@/integrations/api/instance/auth/alterUser';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const CLUSTER_ID = 'clu-one';
const CLUSTER_URL = 'https://one.example.com:9925/';
const FIRST = { username: 'bob', password: 'First-password-1' };
const SECOND_PASSWORD = 'Second-password-2';
const NOTE = /You're signed in with this password/;

const { alterUser } = vi.hoisted(() => ({ alterUser: vi.fn() }));

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@tanstack/react-router', async (importOriginal) => ({
	...(await importOriginal<typeof import('@tanstack/react-router')>()),
	useParams: () => ({ clusterId: CLUSTER_ID }),
}));
vi.mock('@/integrations/api/instance/auth/getListRoles', () => ({
	getListRolesQueryOptions: () => ({
		queryKey: ['roles'],
		queryFn: async () => [{ id: 'super', role: 'super', permission: { super_user: true } }],
	}),
}));
vi.mock('@/integrations/api/instance/auth/alterUser', () => ({
	useAlterUser: () => ({ mutate: alterUser, isPending: false }),
}));
vi.mock('@/features/instance/config/roles/operations/useRoleBlocksAssignment', () => ({
	useRoleBlocksAssignment: () => false,
}));
vi.mock('@/features/instance/config/roles/operations/RoleOperationsSummary', () => ({
	RoleOperationsSummary: () => null,
}));

import { AlterUserForm } from './AlterUserForm';

function renderForm(username: string) {
	const data = {
		username,
		active: true,
		role: { id: 'super', role: 'super', permission: { super_user: true } },
	} as LocalUser;
	render(
		<QueryClientProvider client={new QueryClient()}>
			<Dialog open>
				<AlterUserForm data={data} activeToggle="hidden" onlyActiveSuperUser={false} onUserUpdated={() => undefined} />
			</Dialog>
		</QueryClientProvider>,
	);
}

/** Saves, answering the change once `beforeAnswer` has run. */
async function save({ newPassword = '', beforeAnswer = () => undefined as void } = {}) {
	alterUser.mockImplementation((_body: AlterUserRequestBody, { onSuccess }: { onSuccess: () => void }) => {
		beforeAnswer();
		onSuccess();
	});
	for (const label of ['Change Password', 'Confirm Password']) {
		fireEvent.change(screen.getByLabelText(label), { target: { value: newPassword } });
	}
	fireEvent.click(screen.getByRole('button', { name: /Save Changes/ }));
	await waitFor(() => expect(alterUser).toHaveBeenCalledTimes(1));
}

beforeEach(() => {
	localStorage.clear();
	alterUser.mockReset();
	vi.spyOn(authStore, 'getOperationsUrl').mockReturnValue(CLUSTER_URL);
	authStore.flagForBasicAuth(CLUSTER_ID, { ...FIRST, url: CLUSTER_URL });
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe('AlterUserForm, on the user whose password this sign-in sends (#2117)', () => {
	it('says what changing it does, and stays signed in with the new one', async () => {
		renderForm('bob');
		expect(screen.getByText(NOTE)).toBeTruthy();

		await save({ newPassword: SECOND_PASSWORD });

		expect(alterUser.mock.calls[0][0]).toMatchObject({ username: 'bob', password: SECOND_PASSWORD });
		expect(authStore.basicAuthFor(CLUSTER_ID, CLUSTER_URL, { unscoped: 'withhold' }))
			.toEqual({ username: 'bob', password: SECOND_PASSWORD });
	});

	it('leaves the stored password alone when only the role is saved', async () => {
		renderForm('bob');

		await save();

		expect(authStore.checkForBasicAuth(CLUSTER_ID)).toEqual(FIRST);
	});

	it('leaves a credential stored since the change was sent', async () => {
		const newer = { username: 'alice', password: 'Alice-password-3' };
		renderForm('bob');

		await save({
			newPassword: SECOND_PASSWORD,
			beforeAnswer: () => authStore.flagForBasicAuth(CLUSTER_ID, { ...newer, url: CLUSTER_URL }),
		});

		expect(authStore.checkForBasicAuth(CLUSTER_ID)).toEqual(newer);
	});
});

describe('AlterUserForm, on a user whose password this sign-in does not send', () => {
	it('says nothing for another user, and keeps the stored credential', async () => {
		renderForm('alice');
		expect(screen.queryByText(NOTE)).toBeNull();

		await save({ newPassword: SECOND_PASSWORD });

		expect(authStore.checkForBasicAuth(CLUSTER_ID)).toEqual(FIRST);
	});

	it.each([
		['a cookie session', () => authStore.flagForBasicAuth(CLUSTER_ID, null)],
		['Fabric Connect', () => authStore.flagForFabricConnect(CLUSTER_ID, true)],
		[
			'a credential entered for another URL',
			() => authStore.flagForBasicAuth(CLUSTER_ID, { ...FIRST, url: 'https://moved.example.com:9925/' }),
		],
	])('says nothing on %s', (_name, signIn) => {
		signIn();
		renderForm('bob');

		expect(screen.queryByText(NOTE)).toBeNull();
	});
});
