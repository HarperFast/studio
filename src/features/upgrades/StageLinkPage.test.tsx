/**
 * @vitest-environment jsdom
 */
import { queryClient } from '@/react-query/queryClient';
import { centralManager, refuse } from '@/test/fakeCentralManager';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StageLinkPage } from './StageLinkPage';

const { auth } = vi.hoisted(() => ({ auth: { value: { user: null as unknown, isLoading: false } } }));

vi.mock(
	'@/config/apiClient',
	async () => ({ apiClient: (await import('@/test/fakeCentralManager')).centralManager.apiClient }),
);
vi.mock('@/hooks/useAuth', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/hooks/useAuth')>()),
	useCloudAuth: () => auth.value,
}));
vi.mock('@tanstack/react-router', () => ({ useParams: () => ({ organizationId: 'org-a', clusterId: 'clu-stage' }) }));
vi.mock('@/features/cluster/components/ClusterContentWithSubNavMenu', () => ({
	ClusterContentWithSubNavMenu: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));

const asRole = (role: string) => ({
	user: { id: 'usr-1', fabricRole: 'least_privileged', roles: { 'org-a': { organizationName: 'Acme', role } } },
	isLoading: false,
});
const production = { id: 'clu-prod', name: 'Production', organizationId: 'org-b', organizationName: 'Acme Labs' };
let links: { production: typeof production | null; stage: null } = { production: null, stage: null };

function renderPage() {
	return render(
		<QueryClientProvider client={queryClient}>
			<StageLinkPage />
		</QueryClientProvider>,
	);
}

const select = () => screen.getByLabelText('Production cluster this cluster upgrades before') as HTMLSelectElement;

beforeEach(() => {
	queryClient.clear();
	centralManager.reset();
	auth.value = asRole('admin');
	links = { production: null, stage: null };
	centralManager.on('get', '/UpgradeSchedule/', () => ({ organizationId: 'org-a', track: 'standard', upcoming: [] }));
	centralManager.on('get', '/Cluster/clu-stage/linkedClusters', () => links);
	centralManager.on('get', '/Cluster/clu-stage/linkableClusters', () => [
		{ id: 'clu-other', name: 'Other', organizationId: 'org-a', organizationName: 'Acme', available: false },
		{ ...production, available: true },
	]);
});
afterEach(() => cleanup());

describe('StageLinkPage', () => {
	it('links the cluster to a production cluster in a linked organization, and reads the link again', async () => {
		const bodies: unknown[] = [];
		centralManager.on('put', '/Cluster/clu-stage', ({ body }) => {
			bodies.push(body);
			links = { production, stage: null };
			return { id: 'clu-stage', upgradeBeforeClusterId: 'clu-prod' };
		});
		renderPage();

		expect(await screen.findByText("This cluster isn't a stage cluster.")).toBeTruthy();
		await screen.findByRole('option', { name: 'Production' });
		expect((screen.getByRole('option', { name: 'Other (already linked)' }) as HTMLOptionElement).disabled).toBe(true);
		fireEvent.change(select(), { target: { value: 'clu-prod' } });
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		expect(await screen.findByText('This cluster upgrades before Production (Acme Labs).')).toBeTruthy();
		expect(bodies).toEqual([{ upgradeBeforeClusterId: 'clu-prod' }]);
	});

	it('clears the link with null', async () => {
		links = { production, stage: null };
		const bodies: unknown[] = [];
		centralManager.on('put', '/Cluster/clu-stage', ({ body }) => {
			bodies.push(body);
			links = { production: null, stage: null };
			return { id: 'clu-stage' };
		});
		renderPage();

		fireEvent.click(await screen.findByRole('button', { name: 'Clear the stage link' }));

		expect(await screen.findByText("This cluster isn't a stage cluster.")).toBeTruthy();
		expect(bodies).toEqual([{ upgradeBeforeClusterId: null }]);
	});

	it("shows central manager's refusal as it words it", async () => {
		centralManager.on('put', '/Cluster/clu-stage', () => refuse(409, 'Cluster clu-prod already has a stage cluster'));
		renderPage();

		await screen.findByRole('option', { name: 'Production' });
		fireEvent.change(select(), { target: { value: 'clu-prod' } });
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		expect(await screen.findByText('Cluster clu-prod already has a stage cluster')).toBeTruthy();
	});

	it("says stage links aren't available for a self-hosted cluster opened by URL", async () => {
		centralManager.on('get', '/Cluster/clu-stage', () => ({ id: 'clu-stage', plans: [{ planId: 'self-hosted' }] }));
		renderPage();

		expect(await screen.findByText("Stage links aren't available for this cluster.")).toBeTruthy();
	});

	it('shows a member the link read-only, without asking for the candidates', async () => {
		auth.value = asRole('member');
		links = { production, stage: null };
		renderPage();

		expect(await screen.findByText('This cluster upgrades before Production (Acme Labs).')).toBeTruthy();
		expect(screen.getByText('Only organization admins can set or clear the stage link.')).toBeTruthy();
		expect(centralManager.requests.some((request) => request.path.endsWith('/linkableClusters'))).toBe(false);
	});

	it("says stage links aren't available while the schedule answers 404, and reads no link", async () => {
		centralManager.on('get', '/UpgradeSchedule/', () => refuse(404));
		renderPage();

		expect(await screen.findByText("Stage links aren't available for this cluster.")).toBeTruthy();
		await waitFor(() =>
			expect(centralManager.requests.some((request) => request.path.endsWith('/upgrades/'))).toBe(false)
		);
		expect(centralManager.requests.some((request) => request.path.endsWith('Clusters'))).toBe(false);
	});
});
