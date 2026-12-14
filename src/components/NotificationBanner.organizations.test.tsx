/**
 * @vitest-environment jsdom
 */
import { NotificationBanner } from '@/components/NotificationBanner';
import { queryClient } from '@/react-query/queryClient';
import { centralManager, refuse } from '@/test/fakeCentralManager';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { USER } = vi.hoisted(() => ({
	USER: {
		id: 'usr-1',
		fabricRole: 'least_privileged',
		roles: { 'org-a': { organizationName: 'Acme', role: 'member' } },
	},
}));

vi.mock(
	'@/config/apiClient',
	async () => ({ apiClient: (await import('@/test/fakeCentralManager')).centralManager.apiClient }),
);
vi.mock('@/hooks/useAuth', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/hooks/useAuth')>()),
	useCloudAuth: () => ({ user: USER, isLoading: false }),
}));
vi.mock('@tanstack/react-router', () => ({
	Link: ({ children, to }: { children?: ReactNode; to?: string }) => <a href={to}>{children}</a>,
	useParams: () => ({}),
}));

beforeEach(() => {
	localStorage.clear();
	queryClient.clear();
	centralManager.reset();
	centralManager.on('get', '/SystemStatus/', () => []);
	centralManager.on('get', '/UpgradeSchedule/', () => refuse(404));
	centralManager.on('get', '/OrganizationNotification/', () => [
		{
			id: 'onot-1',
			organizationId: 'org-a',
			type: 'maintenance',
			title: 'Database maintenance',
			message: 'Planned work on your cluster.',
			url: null,
			startAt: null,
			endAt: null,
			timeline: [
				{ key: 'created', at: '2026-12-01T15:00:00Z', message: 'Work is planned.' },
				{ key: 'started', at: '2026-12-02T15:00:00Z', message: 'Work has started.' },
			],
		},
	]);
});
afterEach(() => {
	cleanup();
	queryClient.clear();
});

describe('NotificationBanner with organization notices', () => {
	it('shows the organization, the title and the latest step, and dismisses that step', async () => {
		render(
			<QueryClientProvider client={queryClient}>
				<NotificationBanner />
			</QueryClientProvider>,
		);

		const region = await screen.findByRole('region', { name: 'System notifications' });
		expect(region.textContent).toContain('Acme: Database maintenance Work has started.');
		expect(region.textContent).not.toContain('Work is planned.');

		fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }));

		await waitFor(() => expect(screen.queryByRole('region', { name: 'System notifications' })).toBeNull());
		expect(JSON.parse(localStorage.getItem('AckedNotificationIds') ?? '[]')).toEqual(['organization:onot-1:2']);
	});
});
