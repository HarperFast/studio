/**
 * @vitest-environment jsdom
 */
import { NotificationsCenter } from '@/features/notifications/index';
import { queryClient } from '@/react-query/queryClient';
import { centralManager, refuse } from '@/test/fakeCentralManager';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { auth } = vi.hoisted(() => ({
	auth: {
		value: {
			user: {
				id: 'usr-1',
				fabricRole: 'least_privileged',
				roles: { 'org-a': { organizationName: 'Acme', role: 'member' } },
			} as unknown,
			isLoading: false,
		},
	},
}));

vi.mock(
	'@/config/apiClient',
	async () => ({ apiClient: (await import('@/test/fakeCentralManager')).centralManager.apiClient }),
);
vi.mock('@/hooks/useAuth', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/hooks/useAuth')>()),
	useCloudAuth: () => auth.value,
}));
vi.mock('@tanstack/react-router', () => ({
	Link: ({ children, to }: { children?: ReactNode; to?: string }) => <a href={to}>{children}</a>,
}));

const cycle = {
	id: 'onot-cycle',
	organizationId: 'org-a',
	type: 'upgrade',
	title: 'Automatic Harper upgrade',
	message: 'Stage clusters upgrade on 2026-12-08 15:00 UTC.\nProduction clusters upgrade on 2026-12-10 15:00 UTC.',
	url: null,
	startAt: '2026-12-01T15:00:00Z',
	endAt: null,
	timeline: [
		{ key: 'created', at: '2026-12-01T15:00:00Z', message: 'Your clusters upgrade on December 8.' },
		{ key: 'stage-done', at: '2026-12-08T15:40:00Z', message: 'staging is on 5.6.2.' },
	],
};

function renderCenter() {
	return render(
		<QueryClientProvider client={queryClient}>
			<NotificationsCenter />
		</QueryClientProvider>,
	);
}

beforeEach(() => {
	queryClient.clear();
	localStorage.clear();
	centralManager.reset();
	centralManager.on('get', '/SystemStatus/', () => [{ id: 'sta-1', type: 'info', message: 'New feature shipped' }]);
	centralManager.on('get', '/OrganizationNotification/', () => [cycle]);
	centralManager.on('get', '/UpgradeSchedule/', () => ({ organizationId: 'org-a', track: 'standard', upcoming: [] }));
});
afterEach(() => cleanup());

describe('NotificationsCenter', () => {
	it("shows an upgrade cycle as one notice with its timeline of steps, linked to the organization's Upgrades page", async () => {
		renderCenter();

		const heading = await screen.findByRole('heading', { name: 'Automatic Harper upgrade' });
		const card = heading.parentElement as HTMLElement;
		expect(within(card).getByText('Acme')).toBeTruthy();
		const steps = within(within(card).getByRole('list', { name: 'Timeline' })).getAllByRole('listitem');
		expect(steps.map((step) => step.textContent)).toEqual([
			expect.stringContaining('Your clusters upgrade on December 8.'),
			expect.stringContaining('staging is on 5.6.2.'),
		]);
		expect((await within(card).findByRole('link', { name: 'View details' })).getAttribute('href')).toBe(
			'/org-a/upgrades',
		);
		expect(screen.getByText('New feature shipped')).toBeTruthy();
		expect(screen.getByText(/notices about your organizations/)).toBeTruthy();
	});

	it('reads as before when no organization has notices', async () => {
		centralManager.on('get', '/OrganizationNotification/', () => refuse(404));
		renderCenter();

		await screen.findByText('New feature shipped');
		expect(screen.getByText(/System-wide notices, including maintenance windows/)).toBeTruthy();
		expect(screen.queryByRole('list', { name: 'Timeline' })).toBeNull();
	});
});
