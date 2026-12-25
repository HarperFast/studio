/** @vitest-environment jsdom */
import { Dialog } from '@/components/ui/dialog';
import type { LocalRole, LocalUser } from '@/integrations/api/api.patch';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Component, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { instanceParams, readRoles } = vi.hoisted(() => ({
	instanceParams: { instanceClient: {}, entityId: 'cluster-1', entityType: 'cluster' },
	readRoles: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/config/useInstanceClient', () => ({
	useInstanceClientIdParams: () => instanceParams,
	useInstanceClientParams: () => instanceParams,
}));
vi.mock('@/integrations/api/instance/auth/getListRoles', () => ({
	getListRolesQueryOptions: () => ({ queryKey: ['roles'], queryFn: readRoles, retry: false }),
}));
vi.mock('@/features/instance/config/roles/operations/useRoleBlocksAssignment', () => ({
	useRoleBlocksAssignment: () => false,
}));
vi.mock('@/features/instance/config/roles/operations/RoleOperationsSummary', () => ({
	RoleOperationsSummary: () => null,
}));

import { AlterUserForm } from './components/AlterUserForm';
import { AddUserModal } from './modals/AddUserModal';

const plainRole: LocalRole = {
	id: 'plain',
	role: 'plain',
	permission: { super_user: false },
	__createdtime__: 0,
	__updatedtime__: 0,
};
const alice: LocalUser = { username: 'alice', active: true, role: plainRole, __createdtime__: 0, __updatedtime__: 0 };
const timedOut = new Error('timeout of 15000ms exceeded');

class ErrorPage extends Component<{ children: ReactNode }> {
	state = { failed: false };
	static getDerivedStateFromError() {
		return { failed: true };
	}
	render() {
		return this.state.failed ? <p>Error page</p> : this.props.children;
	}
}

let client: QueryClient;

beforeEach(() => {
	client = new QueryClient();
	readRoles.mockReset();
	vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

const forms: [string, string, ReactNode][] = [
	['Add User', 'Password', <AddUserModal key="add" isModalOpen onChangesSaved={() => {}} setIsModalOpen={() => {}} />],
	[
		'Edit User',
		'Change Password',
		<Dialog key="edit" open>
			<AlterUserForm data={alice} activeToggle="hidden" onlyActiveSuperUser={false} onUserUpdated={() => {}} />
		</Dialog>,
	],
];

describe.each(forms)('%s, when the roles cannot be read', (_name, label, form) => {
	function open() {
		render(
			<QueryClientProvider client={client}>
				<ErrorPage>{form}</ErrorPage>
			</QueryClientProvider>,
		);
	}

	it('keeps what was typed when a repeat of the read fails', async () => {
		readRoles.mockResolvedValueOnce([plainRole]).mockRejectedValue(timedOut);
		open();
		await waitFor(() => expect(client.getQueryState(['roles'])?.status).toBe('success'));
		fireEvent.change(screen.getByLabelText(label), { target: { value: 'half-typed' } });

		await act(async () => {
			await client.refetchQueries({ queryKey: ['roles'] });
			// React Query tells the form a tick after the read settles.
			await new Promise((resolve) => setTimeout(resolve, 0));
		});

		expect(client.getQueryState(['roles'])?.status).toBe('error');
		expect(screen.queryByText('Error page')).toBeNull();
		expect((screen.getByLabelText(label) as HTMLInputElement).value).toBe('half-typed');
	});

	it('shows the error page when they were never read', async () => {
		readRoles.mockRejectedValue(timedOut);
		open();

		expect(await screen.findByText('Error page')).toBeTruthy();
	});
});
