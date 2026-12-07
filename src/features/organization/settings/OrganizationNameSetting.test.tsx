/**
 * @vitest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { patch, getCurrentUser, canRename } = vi.hoisted(() => ({
	patch: vi.fn(),
	getCurrentUser: vi.fn(),
	canRename: { value: true },
}));
vi.mock('@/config/apiClient', () => ({ apiClient: { patch } }));
vi.mock('@/features/auth/queries/getCurrentUser', () => ({ currentUserQueryKey: ['current-user'], getCurrentUser }));
vi.mock('@/hooks/usePermissions', () => ({ useCanRenameOrganization: () => canRename.value }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { OrganizationNameSetting } from './OrganizationNameSetting';

beforeEach(() => {
	canRename.value = true;
	patch.mockImplementation((_url, { name }) => Promise.resolve({ data: { id: 'org-1', name } }));
	getCurrentUser.mockResolvedValue({});
});

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

function renderSetting() {
	const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
	client.setQueryData(['org-1'], { id: 'org-1', name: 'Acme', subdomain: 'acme' });
	render(
		<QueryClientProvider client={client}>
			<OrganizationNameSetting organizationId="org-1" name="Acme" subdomain="acme" />
		</QueryClientProvider>,
	);
	return client;
}

async function renameTo(value: string) {
	fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
	fireEvent.change(screen.getByLabelText('Name'), { target: { value } });
	await act(async () => {
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
	});
}

describe('OrganizationNameSetting', () => {
	it('shows the subdomain as fixed', () => {
		renderSetting();
		expect(screen.getByText('acme')).toBeTruthy();
		expect(screen.getByText(/can.t be changed/)).toBeTruthy();
		expect(screen.queryByRole('textbox')).toBeNull();
	});

	it('renames with the name alone, trimmed, and puts it in the organization query', async () => {
		const client = renderSetting();
		await renameTo('  Acme, Inc. ');
		expect(patch).toHaveBeenCalledWith('/Organization/org-1', { name: 'Acme, Inc.' });
		expect(client.getQueryData(['org-1'])).toEqual({ id: 'org-1', name: 'Acme, Inc.', subdomain: 'acme' });
		// The switcher and organization list read names off the signed-in user, so it is fetched again.
		expect(getCurrentUser).toHaveBeenCalled();
		expect(screen.queryByRole('textbox')).toBeNull();
	});

	it('refuses a name central manager would refuse, without a request', async () => {
		renderSetting();
		await renameTo('<b>Acme</b>');
		expect(patch).not.toHaveBeenCalled();
		expect(screen.getByText(/Must start with a letter or digit/)).toBeTruthy();
	});

	it('refuses an empty name, without a request', async () => {
		renderSetting();
		await renameTo('   ');
		expect(patch).not.toHaveBeenCalled();
		expect(screen.getByText('Enter a name.')).toBeTruthy();
	});

	it('closes without a request when the name is unchanged', async () => {
		renderSetting();
		await renameTo('Acme');
		expect(patch).not.toHaveBeenCalled();
		expect(screen.queryByRole('textbox')).toBeNull();
	});

	it('offers no rename to someone who may not rename the organization', () => {
		canRename.value = false;
		renderSetting();
		expect(screen.getByText('Acme')).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Rename' })).toBeNull();
	});
});
