/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ReactNode } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { get, put, del } = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), del: vi.fn() }));
vi.mock('@/config/apiClient', () => ({ apiClient: { get, put, delete: del, post: vi.fn() } }));
const params = vi.hoisted(() => ({ organizationId: 'org-1', clusterId: 'clu-1' }));
vi.mock('@tanstack/react-router', () => ({ useParams: () => params }));
const permissions = vi.hoisted(() => ({ update: true }));
vi.mock('@/hooks/usePermissions', () => ({ useOrganizationClusterPermissions: () => permissions }));
vi.mock('@/features/cluster/components/ClusterContentWithSubNavMenu', () => ({
	ClusterContentWithSubNavMenu: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { AlertsPage } from './AlertsPage';
import type { ClusterAlertPolicyView } from './clusterAlertPolicy';

beforeAll(() => {
	Object.assign(Element.prototype, {
		hasPointerCapture: () => false,
		setPointerCapture: () => {},
		releasePointerCapture: () => {},
		scrollIntoView: () => {},
	});
	window.PointerEvent = class extends MouseEvent {} as typeof PointerEvent;
});

const DEFAULTS: ClusterAlertPolicyView = {
	clusterId: 'clu-1',
	organizationId: 'org-1',
	holdMinutes: 5,
	application: { warning: 'warning', error: 'critical' },
	healthChecks: { warning: 'warning', error: 'critical' },
	drained: 'critical',
	isDefault: true,
	updatedBy: null,
	updatedAt: null,
};

function renderPage() {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
	return render(
		<QueryClientProvider client={client}>
			<AlertsPage />
		</QueryClientProvider>,
	);
}

const holdInput = () => screen.getByLabelText('Hold time, in minutes') as HTMLInputElement;
const saveButton = () => screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;

beforeEach(() => {
	permissions.update = true;
	get.mockResolvedValue({ data: DEFAULTS });
});
afterEach(() => {
	cleanup();
	vi.resetAllMocks();
});

describe('AlertsPage', () => {
	it("reads the cluster's policy and shows the defaults it pages on", async () => {
		renderPage();
		expect(await screen.findByText('Defaults')).toBeTruthy();
		expect(get).toHaveBeenCalledWith('/ClusterAlertPolicy/clu-1');
		expect(holdInput().value).toBe('5');
		expect(screen.getByRole('combobox', { name: "Your applications' statuses: error" }).textContent).toContain(
			'Critical alert',
		);
		expect(screen.queryByRole('button', { name: 'Use the defaults' })).toBeNull();
		expect(saveButton().disabled).toBe(true);
	});

	it('saves the whole policy, and only once something changed and the hold is valid', async () => {
		put.mockResolvedValue({
			data: { ...DEFAULTS, holdMinutes: 10, isDefault: false, updatedAt: '2026-12-14T00:00:00Z' },
		});
		renderPage();
		await screen.findByText('Defaults');
		fireEvent.change(holdInput(), { target: { value: '61' } });
		expect(saveButton().disabled).toBe(true);
		expect(screen.getByText(/whole number of minutes from 1 to 60/)).toBeTruthy();
		fireEvent.change(holdInput(), { target: { value: '10' } });
		expect(saveButton().disabled).toBe(false);
		fireEvent.click(saveButton());
		await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
		expect(put).toHaveBeenCalledWith('/ClusterAlertPolicy/clu-1', {
			holdMinutes: 10,
			application: { warning: 'warning', error: 'critical' },
			healthChecks: { warning: 'warning', error: 'critical' },
			drained: 'critical',
		});
		expect(await screen.findByText('Customized')).toBeTruthy();
	});

	it('puts a customized cluster back on the defaults', async () => {
		get.mockResolvedValue({
			data: { ...DEFAULTS, drained: 'off', isDefault: false, updatedAt: '2026-12-14T00:00:00Z' },
		});
		del.mockResolvedValue({ data: DEFAULTS });
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: 'Use the defaults' }));
		await waitFor(() => expect(del).toHaveBeenCalledWith('/ClusterAlertPolicy/clu-1'));
		expect(await screen.findByText('Defaults')).toBeTruthy();
	});

	it('shows a viewer what pages without letting them change it', async () => {
		permissions.update = false;
		renderPage();
		await screen.findByText('Defaults');
		expect(holdInput().disabled).toBe(true);
		expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
		expect(screen.getByText(/Only someone who can update this cluster/)).toBeTruthy();
	});

	it('says so when the policy cannot be read', async () => {
		get.mockRejectedValue(new Error('Cluster not found'));
		renderPage();
		expect(await screen.findByText("The alert settings couldn't be loaded")).toBeTruthy();
	});
});
