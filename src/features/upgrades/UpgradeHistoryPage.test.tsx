/**
 * @vitest-environment jsdom
 */
import { queryClient } from '@/react-query/queryClient';
import { centralManager, refuse } from '@/test/fakeCentralManager';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UpgradeHistoryPage } from './UpgradeHistoryPage';

vi.mock(
	'@/config/apiClient',
	async () => ({ apiClient: (await import('@/test/fakeCentralManager')).centralManager.apiClient }),
);
vi.mock('@tanstack/react-router', () => ({ useParams: () => ({ organizationId: 'org-a', clusterId: 'clu-stage' }) }));
vi.mock('@/features/cluster/components/ClusterContentWithSubNavMenu', () => ({
	ClusterContentWithSubNavMenu: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));

const row = (overrides: Record<string, unknown>) => ({
	id: 'cup-1',
	clusterId: 'clu-stage',
	cycleId: 'cyc-1',
	role: 'stage',
	source: 'scheduled',
	fromVersion: '5.6.1',
	toVersion: '5.6.2',
	status: 'done',
	scheduledAt: '2026-12-08T15:00:00.000Z',
	startedAt: '2026-12-08T15:00:10.000Z',
	finishedAt: '2026-12-08T15:20:00.000Z',
	reason: null,
	...overrides,
});

function renderPage() {
	return render(
		<QueryClientProvider client={queryClient}>
			<UpgradeHistoryPage />
		</QueryClientProvider>,
	);
}

beforeEach(() => {
	queryClient.clear();
	centralManager.reset();
	centralManager.on('get', '/UpgradeSchedule/', () => ({ organizationId: 'org-a', track: 'standard', upcoming: [] }));
});
afterEach(() => cleanup());

describe('UpgradeHistoryPage', () => {
	it('lists each upgrade of the cluster with its versions, dates, source and outcome', async () => {
		centralManager.on('get', '/Cluster/clu-stage/upgrades', () => [
			row({
				id: 'cup-2',
				source: 'emergency',
				role: null,
				fromVersion: '5.6.2',
				toVersion: '5.6.3',
				status: 'failed',
				reason: 'An upgraded instance did not pass its health checks; Harper staff are looking at it.',
				finishedAt: '2026-12-12T09:00:00.000Z',
			}),
			row({}),
		]);
		renderPage();

		const table = await screen.findByRole('table', { name: 'Upgrade history' });
		const rows = within(table).getAllByRole('row').slice(1);
		expect(rows).toHaveLength(2);
		// A failed upgrade names its target, never a change from one version to the other.
		expect(rows[0].textContent).not.toContain('→');
		expect(within(rows[0]).getByText('Target 5.6.3')).toBeTruthy();
		expect(within(rows[0]).getByText('Was on 5.6.2')).toBeTruthy();
		expect(rows[0].textContent).toContain('Urgent fix');
		expect(rows[0].textContent).toContain('Failed');
		expect(rows[0].textContent).toContain('did not pass its health checks');
		expect(within(rows[1]).getByText('5.6.1 → 5.6.2')).toBeTruthy();
		expect(within(rows[1]).getByText('Monthly upgrade', { exact: false })).toBeTruthy();
		expect(within(rows[1]).getByText('Stage')).toBeTruthy();
		expect(within(rows[1]).getByText('Finished')).toBeTruthy();
		expect(within(rows[1]).getByText('Dec 8, 2026, 15:20').getAttribute('title')).toBe('Tue, Dec 8, 2026, 15:20 UTC');
		expect(within(table).getByRole('columnheader', { name: 'Time (UTC)' })).toBeTruthy();
	});

	it('says so when the cluster has no upgrades yet', async () => {
		centralManager.on('get', '/Cluster/clu-stage/upgrades', () => []);
		renderPage();

		expect(await screen.findByText('No upgrades are recorded for this cluster yet.')).toBeTruthy();
	});

	it("says the history isn't available while the schedule answers 404, and does not ask for it", async () => {
		centralManager.on('get', '/UpgradeSchedule/', () => refuse(404));
		renderPage();

		expect(await screen.findByText("Upgrade history isn't available for this cluster.")).toBeTruthy();
		expect(centralManager.requests.some((request) => request.path.endsWith('/upgrades'))).toBe(false);
	});

	it("says the history isn't available for a self-hosted cluster opened by URL", async () => {
		centralManager.on('get', '/Cluster/clu-stage', () => ({ id: 'clu-stage', plans: [{ planId: 'self-hosted' }] }));
		renderPage();

		expect(await screen.findByText("Upgrade history isn't available for this cluster.")).toBeTruthy();
	});

	it("says the history isn't available when its own route answers 404", async () => {
		centralManager.on('get', '/Cluster/clu-stage/upgrades', () => refuse(404));
		renderPage();

		expect(await screen.findByText("Upgrade history isn't available for this cluster.")).toBeTruthy();
	});

	it('keeps the history on screen when a refresh fails, says so, and retries', async () => {
		queryClient.setQueryDefaults(['cluster-upgrades'], { retry: false });
		centralManager.on('get', '/Cluster/clu-stage/upgrades', () => [row({})]);
		renderPage();
		expect(await screen.findByRole('table', { name: 'Upgrade history' })).toBeTruthy();

		centralManager.on('get', '/Cluster/clu-stage/upgrades', () => refuse(502, 'Bad gateway'));
		await queryClient.refetchQueries({ queryKey: ['cluster-upgrades'] });

		expect(await screen.findByText(/Couldn't refresh the upgrade history/)).toBeTruthy();
		expect(screen.getByRole('table', { name: 'Upgrade history' })).toBeTruthy();
		centralManager.on('get', '/Cluster/clu-stage/upgrades', () => [row({})]);
		fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
		await waitFor(() => expect(screen.queryByText(/Couldn't refresh/)).toBeNull());
	});

	it('shows a long history 25 rows at a time', async () => {
		centralManager.on(
			'get',
			'/Cluster/clu-stage/upgrades',
			() => Array.from({ length: 30 }, (_, index) => row({ id: `cup-${index}` })),
		);
		renderPage();

		const table = await screen.findByRole('table', { name: 'Upgrade history' });
		expect(within(table).getAllByRole('row')).toHaveLength(26);
		expect(screen.getByText('Showing 25 of 30 upgrades.')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Show 5 more' }));
		expect(within(table).getAllByRole('row')).toHaveLength(31);
	});
});
