/** @vitest-environment jsdom */
import { Dialog } from '@/components/ui/dialog';
import { authStore } from '@/features/auth/store/authStore';
import type { LocalUser } from '@/integrations/api/api.patch';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import axios, { type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const CLUSTER_ID = 'clu-one';
const CLUSTER_URL = 'https://one.example.com:9925/';
const FIRST = { username: 'bob', password: 'First-password-1' };
const SECOND_PASSWORD = 'Second-password-2';
const NOTE = /You're signed in with this password/;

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
vi.mock('@/features/instance/config/roles/operations/useRoleBlocksAssignment', () => ({
	useRoleBlocksAssignment: () => false,
}));
vi.mock('@/features/instance/config/roles/operations/RoleOperationsSummary', () => ({
	RoleOperationsSummary: () => null,
}));

import { AlterUserForm } from './AlterUserForm';

const axiosAdapter = axios.defaults.adapter;
let answerChange: (() => void) | undefined;

function renderForm(username: string) {
	const data = {
		username,
		active: true,
		role: { id: 'super', role: 'super', permission: { super_user: true } },
	} as LocalUser;
	return render(
		<QueryClientProvider client={new QueryClient()}>
			<Dialog open>
				<AlterUserForm data={data} activeToggle="hidden" onlyActiveSuperUser={false} onUserUpdated={() => undefined} />
			</Dialog>
		</QueryClientProvider>,
	);
}

beforeEach(() => {
	localStorage.clear();
	answerChange = undefined;
	axios.defaults.adapter = (config: InternalAxiosRequestConfig) =>
		new Promise((resolve) => {
			answerChange = () => resolve({ status: 200, statusText: 'OK', data: {}, headers: {}, config });
		});
	vi.spyOn(authStore, 'getOperationsUrl').mockReturnValue(CLUSTER_URL);
	authStore.flagForBasicAuth(CLUSTER_ID, { ...FIRST, url: CLUSTER_URL });
});

afterEach(() => {
	cleanup();
	axios.defaults.adapter = axiosAdapter;
	vi.restoreAllMocks();
});

describe('AlterUserForm, on the user whose password this sign-in sends (#2117)', () => {
	it('says what changing it does, and stays signed in with the new one though closed before the answer', async () => {
		const { unmount } = renderForm('bob');
		expect(screen.getByText(NOTE)).toBeTruthy();

		for (const label of ['Change Password', 'Confirm Password']) {
			fireEvent.change(screen.getByLabelText(label), { target: { value: SECOND_PASSWORD } });
		}
		fireEvent.click(screen.getByRole('button', { name: /Save Changes/ }));
		await waitFor(() => expect(answerChange).toBeDefined());
		unmount();
		answerChange!();

		await waitFor(() =>
			expect(authStore.checkForBasicAuth(CLUSTER_ID)).toEqual({ username: 'bob', password: SECOND_PASSWORD })
		);
	});

	it.each(['pässword1', 'пароль-123'])('warns that %s ends the sign-in, which Harper would refuse', (chosen) => {
		renderForm('bob');
		const field = screen.getByLabelText('Change Password');

		fireEvent.change(field, { target: { value: chosen } });
		expect(screen.getByText(NOTE).textContent).toContain("you'll be signed out");

		fireEvent.change(field, { target: { value: SECOND_PASSWORD } });
		expect(screen.getByText(NOTE).textContent).toContain('you stay signed in here');
	});

	it.each([
		['another user', 'alice', () => undefined],
		['a cookie session', 'bob', () => authStore.flagForBasicAuth(CLUSTER_ID, null)],
		['Fabric Connect', 'bob', () => authStore.flagForFabricConnect(CLUSTER_ID, true)],
		[
			'a credential entered for another URL',
			'bob',
			() => authStore.flagForBasicAuth(CLUSTER_ID, { ...FIRST, url: 'https://moved.example.com:9925/' }),
		],
	])('says nothing on %s', (_name, username, signIn) => {
		signIn();
		renderForm(username);

		expect(screen.queryByText(NOTE)).toBeNull();
	});
});
