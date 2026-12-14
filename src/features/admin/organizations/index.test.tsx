/**
 * @vitest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
let served = true;
vi.mock('@/config/apiClient', () => ({ apiClient: { get } }));
vi.mock('@/hooks/useDebounce', () => ({ useDebounce: <T,>(value: T) => value }));
vi.mock('@tanstack/react-router', () => ({
	Link: ({ children, to, params }: { children: ReactNode; to: string; params?: Record<string, string> }) => (
		<a href={to.replace('$organizationId', params?.organizationId ?? '')}>{children}</a>
	),
}));

import { OrganizationsAdminIndex } from './index';

beforeEach(() => {
	served = true;
	get.mockReset();
	get.mockImplementation(async (url: string) => {
		if (url === '/Admin/UpgradeSettings/') {
			if (!served) { throw Object.assign(new Error('Not found'), { response: { status: 404 } }); }
			return { data: { mode: 'off', settings: {} } };
		}
		const rows = url.includes('search=euro')
			? [{ id: 'org-2', name: 'Acme EU', type: 'ENTERPRISE', upgradeTrack: 'conservative' }]
			: [{ id: 'org-1', name: 'Acme', type: 'SELF_SERVICE' }];
		return { data: rows };
	});
});
afterEach(cleanup);

function renderPage() {
	render(
		<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
			<OrganizationsAdminIndex />
		</QueryClientProvider>,
	);
}

describe('OrganizationsAdminIndex', () => {
	it('lists organizations with their track, each linking to its page', async () => {
		renderPage();
		const link = await screen.findByRole('link', { name: 'Acme' });
		expect(link.getAttribute('href')).toBe('/admin/organizations/org-1');
		expect(screen.getByText('standard')).toBeTruthy();
	});

	it('says so, and reads no organization, where central manager does not serve the routes', async () => {
		served = false;
		renderPage();
		expect(await screen.findByText(/Automatic upgrades aren't available on this Central Manager yet/)).toBeTruthy();
		expect(get).not.toHaveBeenCalledWith(expect.stringContaining('/Admin/Organization/'));
	});

	it('searches as the box changes', async () => {
		renderPage();
		await screen.findByRole('link', { name: 'Acme' });
		fireEvent.change(screen.getByLabelText('Search organizations'), { target: { value: 'euro' } });
		expect(await screen.findByRole('link', { name: 'Acme EU' })).toBeTruthy();
		expect(screen.getByText('conservative')).toBeTruthy();
		await waitFor(() => expect(get).toHaveBeenCalledWith(expect.stringContaining('search=euro')));
	});
});
