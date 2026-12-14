/**
 * @vitest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { AxiosError, AxiosHeaders } from 'axios';
import { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { get } = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock('@/config/apiClient', () => ({ apiClient: { get } }));
vi.mock('@/hooks/useAuth', () => ({
	useCloudAuth: () => ({
		isLoading: false,
		user: { id: 'usr-1', fabricRole: 'fabric_staff', staffPermissions: ['upgrade:read', 'org:read', 'host:read'] },
	}),
	hasStaffPermission: (user: { staffPermissions: string[] }, permission: string) =>
		user.staffPermissions.includes(permission),
}));
vi.mock('@tanstack/react-router', () => ({
	Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
	Outlet: () => null,
	useLocation: () => ({ pathname: '/admin/upgrades' }),
}));

import { AdminShell } from './AdminShell';

const failure = (status: number) =>
	new AxiosError(`Request failed with status code ${status}`, String(status), undefined, undefined, {
		status,
		statusText: '',
		headers: {},
		config: { headers: new AxiosHeaders() },
		data: {},
	});

let settings: () => Promise<unknown>;

beforeEach(() => {
	settings = async () => ({ data: { mode: 'off', settings: {} } });
	get.mockReset();
	get.mockImplementation(() => settings());
	vi.spyOn(console, 'error').mockImplementation(() => undefined);
	vi.spyOn(console, 'debug').mockImplementation(() => undefined);
});
afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

async function renderShell() {
	const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	render(
		<QueryClientProvider client={queryClient}>
			<AdminShell />
		</QueryClientProvider>,
	);
	const rail = await screen.findByRole('navigation', { name: 'Admin sections' });
	await waitFor(() => expect(rail.textContent).toContain('Upgrades'));
	return { queryClient, rail };
}

const refresh = (queryClient: QueryClient) =>
	act(async () => {
		await queryClient.refetchQueries({ queryKey: ['fabric-admin', 'upgrades', 'settings'] });
	});

describe('the admin rail through a failed settings refresh', () => {
	it('keeps Upgrades and Organizations when a refresh fails for a reason other than a refusal', async () => {
		const { queryClient, rail } = await renderShell();
		settings = () => Promise.reject(failure(503));
		await refresh(queryClient);
		expect(rail.textContent).toContain('Upgrades');
		expect(rail.textContent).toContain('Organizations');
		settings = () => Promise.reject(new Error('Network Error'));
		await refresh(queryClient);
		expect(rail.textContent).toContain('Upgrades');
	});

	it('drops them once central manager refuses the account, or stops serving the routes', async () => {
		const { queryClient, rail } = await renderShell();
		settings = () => Promise.reject(failure(403));
		await refresh(queryClient);
		await waitFor(() => expect(rail.textContent).not.toContain('Upgrades'));
		expect(rail.textContent).toContain('Hosts');
		cleanup();
		settings = async () => ({ data: { mode: 'off', settings: {} } });
		const again = await renderShell();
		settings = () => Promise.reject(failure(404));
		await refresh(again.queryClient);
		await waitFor(() => expect(again.rail.textContent).not.toContain('Upgrades'));
	});
});
