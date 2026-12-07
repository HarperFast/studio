/** @vitest-environment jsdom */
import type { Instance, User } from '@/integrations/api/api.patch';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DownInstanceConnectHelp } from './DownInstanceConnectHelp';

const ORG = 'org-a';
const state = vi.hoisted(() => ({ user: null as unknown, run: vi.fn() }));
vi.mock('@tanstack/react-router', () => ({ useParams: () => ({ organizationId: 'org-a', clusterId: 'clu-b' }) }));
vi.mock(
	'@/hooks/useAuth',
	async importOriginal => ({
		...await importOriginal<typeof import('@/hooks/useAuth')>(),
		useCloudAuth: () => ({ user: state.user }),
	}),
);
vi.mock('@/hooks/useInstanceContainerOps', () => ({
	useInstanceContainerOps: () => ({ run: state.run, isPending: false }),
}));

afterEach(() => {
	cleanup();
	state.run.mockClear();
});

const member = (role: string) =>
	({
		fabricRole: 'least_privileged',
		staffPermissions: [],
		roles: {
			[ORG]: {
				role,
				organization: {
					id: ORG,
					clusters: { create: true, view: true, update: true, delete: true, resources: [] },
				},
				permission: { super_user: false, structure_user: [] },
			},
		},
	}) as unknown as User;

function openHelp(status: string) {
	render(<DownInstanceConnectHelp instance={{ id: 'ins-c', name: 'primary', status } as Instance} />);
	fireEvent.click(screen.getByRole('button', { name: 'How to connect to primary instance' }));
}

describe(DownInstanceConnectHelp, () => {
	it('starts a stopped instance in safe mode so it can be connected to', () => {
		state.user = member('admin');
		openHelp('STOPPED');
		expect(screen.getByText(/can't reach this instance while it's stopped/)).toBeTruthy();
		expect(screen.queryByText(/interrupts/)).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Start in safe mode' }));
		expect(state.run).toHaveBeenCalledWith('start', { safeMode: true, label: 'Starting in safe mode' });
		expect(screen.queryByRole('dialog')).toBeNull();
	});

	it('starts a stopped instance normally, taking it out of safe mode', () => {
		state.user = member('admin');
		openHelp('STOPPED');
		fireEvent.click(screen.getByRole('button', { name: 'Start' }));
		expect(state.run).toHaveBeenCalledWith('start', { safeMode: false });
	});

	it('restarts an instance in an error state, whose container may still be up', () => {
		state.user = member('admin');
		openHelp('ERROR');
		expect(screen.getByText(/while it's in an error state/)).toBeTruthy();
		expect(screen.getByText(/restarting interrupts it briefly/)).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Start in safe mode' })).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Restart in safe mode' }));
		expect(state.run).toHaveBeenCalledWith('restart', { safeMode: true, label: 'Restarting in safe mode' });
	});

	it('says a FAILED instance failed rather than calling it an error state', () => {
		state.user = member('admin');
		openHelp('FAILED');
		expect(screen.getByText(/while it's in a failed state/)).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Restart in safe mode' })).toBeTruthy();
	});

	it('returns keyboard focus to the button that opened it', async () => {
		state.user = member('admin');
		openHelp('STOPPED');
		fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		expect(document.activeElement).toBe(screen.getByRole('button', { name: 'How to connect to primary instance' }));
	});

	it('tells a member who cannot start it to ask an organization admin', () => {
		state.user = member('operators');
		openHelp('STOPPED');
		expect(screen.getByText(/Only an organization admin can start an instance/)).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
		expect(screen.queryByRole('button', { name: 'Start in safe mode' })).toBeNull();
		expect(state.run).not.toHaveBeenCalled();
	});
});
