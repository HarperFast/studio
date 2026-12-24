/** @vitest-environment jsdom */
// jsdom: AdminShell imports useAuth, whose authStore touches localStorage at module load.
import type { User } from '@/integrations/api/api.patch';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { AxiosError, AxiosHeaders } from 'axios';
import { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@/config/apiClient', () => ({ apiClient: { get } }));

import { useUpgradeRoutesServed } from './AdminShell';

const user = (fabricRole: User['fabricRole'], staffPermissions?: string[]) =>
	({ fabricRole, staffPermissions }) as User;

function served(account: User) {
	const queryClient = new QueryClient();
	const wrapper = ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
	);
	return renderHook(() => useUpgradeRoutesServed(account), { wrapper }).result;
}

const notFound = new AxiosError('Request failed with status code 404', '404', undefined, undefined, {
	status: 404,
	statusText: '',
	headers: {},
	config: { headers: new AxiosHeaders() },
	data: { error: 'Not found' },
});

beforeEach(() => {
	get.mockReset();
	vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('useUpgradeRoutesServed', () => {
	it('asks central manager once for an account that could see an upgrade page, and believes its settings', async () => {
		get.mockResolvedValue({ data: { mode: 'off', settings: {} } });
		const result = served(user('fabric_readonly', ['upgrade:read']));
		await waitFor(() => expect(result.current).toBe(true));
		expect(get).toHaveBeenCalledTimes(1);
		expect(get).toHaveBeenCalledWith('/Admin/UpgradeSettings/', expect.anything());
	});

	it('reads a 404 as not served', async () => {
		get.mockRejectedValue(notFound);
		const result = served(user('fabric_readonly', ['upgrade:read']));
		await waitFor(() => expect(get).toHaveBeenCalled());
		await waitFor(() => expect(result.current).toBe(false));
	});

	it('reads any other failure as not served', async () => {
		get.mockRejectedValue(new Error('Network Error'));
		const result = served(user('fabric_readonly', ['upgrade:read']));
		await waitFor(() => expect(get).toHaveBeenCalled());
		expect(result.current).toBe(false);
	});

	it('asks nothing for an account with none of the permissions, or on a central manager without the list', () => {
		expect(served(user('fabric_readonly', ['region:read'])).current).toBe(false);
		expect(served(user('fabric_admin')).current).toBe(false);
		expect(served(user('super_user')).current).toBe(false);
		expect(get).not.toHaveBeenCalled();
	});
});

it('hides the pages again when a later read fails', async () => {
	vi.spyOn(console, 'error').mockImplementation(() => undefined);
	get.mockResolvedValue({ data: { mode: 'off', settings: {} } });
	const queryClient = new QueryClient();
	const wrapper = ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
	);
	const { result } = renderHook(() => useUpgradeRoutesServed(user('fabric_readonly', ['upgrade:read'])), { wrapper });
	await waitFor(() => expect(result.current).toBe(true));
	get.mockRejectedValue(new Error('Network Error'));
	await queryClient.refetchQueries({ queryKey: ['fabric-admin', 'upgrades', 'settings'] });
	await waitFor(() => expect(result.current).toBe(false));
});
