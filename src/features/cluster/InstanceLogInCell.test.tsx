/** @vitest-environment jsdom */
import { authStore } from '@/features/auth/store/authStore';
import type { Instance, User } from '@/integrations/api/api.patch';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InstanceLogInCell } from './InstanceLogInCell';

const ORG = 'org-a';
const state = vi.hoisted(() => ({ user: null as unknown, instanceUser: undefined as unknown }));
const { onInstanceLogoutSubmit } = vi.hoisted(() => ({ onInstanceLogoutSubmit: vi.fn() }));
vi.mock('@/integrations/api/instance/auth/onInstanceLogoutSubmit', () => ({ onInstanceLogoutSubmit }));
vi.mock('@tanstack/react-router', () => ({
	useParams: () => ({ organizationId: 'org-a', clusterId: 'clu-b' }),
	Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));
vi.mock(
	'@/hooks/useAuth',
	async importOriginal => ({
		...await importOriginal<typeof import('@/hooks/useAuth')>(),
		useCloudAuth: () => ({ user: state.user }),
		useInstanceAuth: () => ({ user: state.instanceUser, isLoading: false }),
	}),
);
vi.mock('@/hooks/useInstanceContainerOps', () => ({ useInstanceContainerOps: () => ({ run: vi.fn() }) }));

afterEach(() => {
	cleanup();
	state.instanceUser = undefined;
	onInstanceLogoutSubmit.mockReset();
	for (const id of ['ins-c', 'clu-b']) {
		authStore.signOutLocally(id);
	}
});

const member = (update: boolean) =>
	({
		fabricRole: 'least_privileged',
		staffPermissions: [],
		roles: {
			[ORG]: {
				role: 'operators',
				organization: {
					id: ORG,
					clusters: { create: false, view: true, update, delete: false, resources: [] },
				},
				permission: { super_user: false, structure_user: [] },
			},
		},
	}) as unknown as User;

function renderCell(status: string, { isSelfManaged = false, instanceFqdn = 'ins-c.example.com' } = {}) {
	return render(
		<InstanceLogInCell
			isSelfManaged={isSelfManaged}
			instance={{ id: 'ins-c', name: 'primary', status, instanceFqdn } as Instance}
		/>,
	);
}

const help = () => screen.queryByRole('button', { name: 'How to connect to primary instance' });

describe(InstanceLogInCell, () => {
	it('offers Fabric Connect for a running instance', () => {
		state.user = member(true);
		renderCell('RUNNING');
		expect(screen.getByRole('link', { name: 'Fabric Connect' })).toBeTruthy();
		expect(help()).toBeNull();
	});

	it.each(['STOPPED', 'ERROR', 'FAILED'])('explains how to connect to a %s instance', (status) => {
		state.user = member(true);
		renderCell(status);
		expect(help()).toBeTruthy();
		expect(screen.queryByRole('link', { name: 'Fabric Connect' })).toBeNull();
	});

	it('shows a dash for a down instance with no address, which Fabric Connect could not reach after recovery either', () => {
		state.user = member(true);
		renderCell('ERROR', { instanceFqdn: '' });
		expect(help()).toBeNull();
		expect(screen.getByText('—')).toBeTruthy();
	});

	it('closes an open help dialog when its row is replaced by another instance', () => {
		state.user = member(true);
		const { rerender } = renderCell('STOPPED');
		fireEvent.click(help()!);
		expect(screen.getByRole('dialog', { name: 'Connect to primary' })).toBeTruthy();
		rerender(
			<InstanceLogInCell
				isSelfManaged={false}
				instance={{ id: 'ins-d', name: 'secondary', status: 'ERROR', instanceFqdn: 'ins-d.example.com' } as Instance}
			/>,
		);
		expect(screen.queryByRole('dialog')).toBeNull();
	});

	it('closes an open help dialog, returning focus to its button, when the instance moves from stopped to an error state', async () => {
		state.user = member(true);
		const { rerender } = renderCell('STOPPED');
		help()!.focus();
		fireEvent.click(help()!);
		expect(screen.getByText(/while it's stopped/)).toBeTruthy();
		rerender(
			<InstanceLogInCell
				isSelfManaged={false}
				instance={{ id: 'ins-c', name: 'primary', status: 'ERROR', instanceFqdn: 'ins-c.example.com' } as Instance}
			/>,
		);
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		expect(document.activeElement).toBe(help());
	});

	it.each(['STOPPING', 'STARTING', 'RESTARTING'])('waits out %s without offering help', (status) => {
		state.user = member(true);
		renderCell(status);
		expect(help()).toBeNull();
		expect(screen.getByText('—')).toBeTruthy();
	});

	it('leaves a self-hosted instance alone, since Harper does not run its container', () => {
		state.user = member(true);
		renderCell('STOPPED', { isSelfManaged: true });
		expect(help()).toBeNull();
		expect(screen.getByText('—')).toBeTruthy();
	});

	it('shows a placeholder, not an endless spinner, to a member who cannot Fabric Connect', () => {
		state.user = member(false);
		renderCell('ERROR');
		expect(help()).toBeNull();
		expect(screen.getByText('—')).toBeTruthy();
	});

	it("signs out over the instance's own connection, not through the cluster's Fabric Connect proxy (#1974)", async () => {
		state.user = member(true);
		state.instanceUser = { username: 'admin' };
		authStore.flagForFabricConnect('clu-b', true);
		onInstanceLogoutSubmit.mockResolvedValue({ message: 'Logout successful' });
		render(
			<InstanceLogInCell
				isSelfManaged={false}
				instance={{
					id: 'ins-c',
					clusterId: 'clu-b',
					name: 'primary',
					status: 'RUNNING',
					instanceFqdn: 'ins-c.example.com',
				} as Instance}
			/>,
		);

		fireEvent.click(screen.getByRole('button', { name: 'Sign out from primary instance' }));

		await waitFor(() => expect(authStore.checkForFabricConnect('clu-b')).toBe(false));
		expect(onInstanceLogoutSubmit.mock.calls.map(([{ entityId, instanceClient }]) => ({
			entityId,
			baseURL: instanceClient.defaults.baseURL,
		}))).toEqual([{ entityId: 'ins-c', baseURL: 'https://ins-c.example.com/' }]);
	});
});
