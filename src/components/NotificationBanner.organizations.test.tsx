/**
 * @vitest-environment jsdom
 */
import { NotificationBanner } from '@/components/NotificationBanner';
import { queryClient } from '@/react-query/queryClient';
import { centralManager, refuse } from '@/test/fakeCentralManager';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

		fireEvent.click(screen.getByRole('button', { name: /^Dismiss: / }));

		await waitFor(() => expect(screen.queryByRole('region', { name: 'System notifications' })).toBeNull());
		expect(JSON.parse(localStorage.getItem('AckedNotificationIds') ?? '[]')).toEqual(['organization:onot-1:2']);
	});

	it('gives a notice whose latest step is a failure the failure severity and says so', async () => {
		centralManager.on('get', '/OrganizationNotification/', () => [
			{
				id: 'onot-cycle',
				organizationId: 'org-a',
				type: 'upgrade',
				title: 'Automatic Harper upgrade',
				message: 'Stage clusters upgrade on 2026-12-08 15:00 UTC.',
				url: null,
				startAt: null,
				endAt: null,
				source: 'staff',
				timeline: [
					{ key: 'created', at: '2026-12-01T15:00:00Z', message: 'Your clusters upgrade on December 8.' },
					{ key: 'cluster-failed:clu-1', at: '2026-12-08T15:20:00Z', message: 'staging did not upgrade.' },
				],
			},
		]);
		render(
			<QueryClientProvider client={queryClient}>
				<NotificationBanner />
			</QueryClientProvider>,
		);

		const region = await screen.findByRole('region', { name: 'System notifications' });
		await waitFor(() => expect(region.textContent).toContain('1 cluster did not upgrade. staging did not upgrade.'));
		expect(region.getAttribute('aria-live')).toBe('assertive');
	});

	it('keeps a failure visible after a routine step follows it, a dismissal included', async () => {
		let timeline = [
			{ key: 'created', at: '2026-12-01T15:00:00Z', message: 'Your clusters upgrade on December 8.' },
			{ key: 'cluster-failed:clu-a', at: '2026-12-08T15:20:00Z', message: 'staging-a did not upgrade.' },
		];
		centralManager.on('get', '/OrganizationNotification/', () => [
			{
				id: 'onot-cycle',
				organizationId: 'org-a',
				type: 'upgrade',
				title: 'Automatic Harper upgrade',
				message: 'Stage clusters upgrade on 2026-12-08 15:00 UTC.',
				url: null,
				startAt: null,
				endAt: null,
				source: 'staff',
				timeline,
			},
		]);
		render(
			<QueryClientProvider client={queryClient}>
				<NotificationBanner />
			</QueryClientProvider>,
		);
		await screen.findByText('staging-a did not upgrade.', { exact: false });
		fireEvent.click(screen.getByRole('button', { name: 'Dismiss: Automatic Harper upgrade' }));
		await waitFor(() => expect(screen.queryByRole('region', { name: 'System notifications' })).toBeNull());

		timeline = [...timeline, { key: 'cluster-done:clu-b', at: '2026-12-08T15:40:00Z', message: 'staging-b upgraded.' }];
		await act(async () => {
			await queryClient.refetchQueries({ queryKey: ['organization-notifications'] });
		});

		const region = await screen.findByRole('region', { name: 'System notifications' });
		expect(region.textContent).toContain(
			'Acme: Automatic Harper upgrade1 cluster did not upgrade. staging-b upgraded.',
		);
		expect(region.getAttribute('aria-live')).toBe('assertive');
		const strip = within(region).getByText('1 cluster did not upgrade.');
		expect(strip.getAttribute('class')).toContain('text-destructive');
		expect(strip.closest('.border-t')?.getAttribute('class')).toContain('bg-destructive/10');
	});

	it('shows the three most serious notices, counts the rest, and moves focus on after a dismissal', async () => {
		centralManager.on('get', '/OrganizationNotification/', () => []);
		centralManager.on(
			'get',
			'/SystemStatus/',
			() =>
				['info', 'info', 'critical', 'info', 'warning'].map((type, index) => ({
					id: `sta-${index}`,
					type,
					message: `Notice ${index}`,
					startAt: null,
					endAt: null,
				})),
		);
		render(
			<QueryClientProvider client={queryClient}>
				<NotificationBanner />
			</QueryClientProvider>,
		);

		const region = await screen.findByRole('region', { name: 'System notifications' });
		await waitFor(() => expect(within(region).getAllByRole('button', { name: /^Dismiss: / })).toHaveLength(3), {
			timeout: 3_000,
		});
		const dismiss = within(region).getAllByRole('button', { name: /^Dismiss: / });
		expect(dismiss.map((button) => button.getAttribute('aria-label'))).toEqual([
			'Dismiss: Notice 2',
			'Dismiss: Notice 4',
			'Dismiss: Notice 0',
		]);
		expect(region.textContent).toContain('2 more not dismissed.');

		fireEvent.click(dismiss[0]);
		await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('Dismiss: Notice 4'), {
			timeout: 3_000,
		});
	});
});
