/**
 * @vitest-environment jsdom
 */
import { NotificationsCenter } from '@/features/notifications/index';
import { queryClient } from '@/react-query/queryClient';
import { centralManager, refuse } from '@/test/fakeCentralManager';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { auth, member } = vi.hoisted(() => {
	const member = {
		user: {
			id: 'usr-1',
			fabricRole: 'least_privileged',
			roles: { 'org-a': { organizationName: 'Acme', role: 'member' } },
		} as unknown,
		isLoading: false,
	};
	return { auth: { value: member }, member };
});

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
	useParams: () => ({}),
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
	source: 'upgrade-cycle',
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
	auth.value = member;
	queryClient.clear();
	localStorage.clear();
	centralManager.reset();
	centralManager.on('get', '/SystemStatus/', () => [{ id: 'sta-1', type: 'info', message: 'New feature shipped' }]);
	centralManager.on('get', '/OrganizationNotification/', () => [cycle]);
	centralManager.on('get', '/UpgradeSchedule/', () => ({ organizationId: 'org-a', track: 'standard', upcoming: [] }));
});
afterEach(() => cleanup());

describe('NotificationsCenter', () => {
	it('shows an upgrade cycle as one notice with its timeline of steps', async () => {
		renderCenter();

		const heading = await screen.findByRole('heading', { name: 'Automatic Harper upgrade' });
		const card = heading.parentElement as HTMLElement;
		expect(within(card).getByText('Acme')).toBeTruthy();
		const steps = within(within(card).getByRole('list', { name: 'Timeline' })).getAllByRole('listitem');
		expect(steps.map((step) => step.textContent)).toEqual([
			expect.stringContaining('Your clusters upgrade on December 8.'),
			expect.stringContaining('staging is on 5.6.2.'),
		]);
		expect(screen.getByText('New feature shipped')).toBeTruthy();
		expect(screen.getByText(/notices about your organizations/)).toBeTruthy();
	});

	it("keeps a cycle notice on the page while the organization's automatic upgrades are off", async () => {
		centralManager.on('get', '/UpgradeSchedule/', () => refuse(404));
		renderCenter();

		expect(await screen.findByRole('heading', { name: 'Automatic Harper upgrade' })).toBeTruthy();
	});

	it("reads every membership, past the bell's limit", async () => {
		auth.value = {
			user: {
				id: 'usr-1',
				fabricRole: 'least_privileged',
				roles: Object.fromEntries(
					Array.from(
						{ length: 12 },
						(_, index) => [`org-${index + 10}`, { organizationName: `Org ${index + 10}`, role: 'member' }],
					),
				),
			},
			isLoading: false,
		};
		renderCenter();

		await vi.waitFor(() =>
			expect(centralManager.requests.filter((request) => request.path === '/OrganizationNotification/')).toHaveLength(
				12,
			)
		);
	});

	it("says so when an organization's notices could not be read, and still shows the rest", async () => {
		centralManager.on('get', '/OrganizationNotification/', () => refuse(503));
		renderCenter();

		await screen.findByText('New feature shipped');
		expect(
			await screen.findByText(/couldn't be loaded, so this list may be missing some/, undefined, { timeout: 4_000 }),
		).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
	});

	it('reads as before when no organization has notices', async () => {
		centralManager.on('get', '/OrganizationNotification/', () => refuse(404));
		renderCenter();

		await screen.findByText('New feature shipped');
		expect(screen.getByText(/System-wide notices, including maintenance windows/)).toBeTruthy();
		expect(screen.queryByRole('list', { name: 'Timeline' })).toBeNull();
	});

	it("says the notices couldn't be loaded, not that there are none, when every read failed", async () => {
		centralManager.on('get', '/SystemStatus/', () => []);
		centralManager.on('get', '/OrganizationNotification/', () => refuse(503));
		renderCenter();

		expect(await screen.findByText("Notifications couldn't be loaded.", undefined, { timeout: 4_000 })).toBeTruthy();
		expect(screen.queryByText('No notifications right now.')).toBeNull();
	});

	it('says there are none only once every read answered with nothing', async () => {
		centralManager.on('get', '/SystemStatus/', () => []);
		centralManager.on('get', '/OrganizationNotification/', () => new Promise(() => {}));
		const view = renderCenter();

		expect(await screen.findByRole('status', { name: 'Loading notifications' })).toBeTruthy();
		expect(screen.queryByText('No notifications right now.')).toBeNull();
		view.unmount();

		queryClient.clear();
		centralManager.on('get', '/OrganizationNotification/', () => []);
		renderCenter();
		expect(await screen.findByText('No notifications right now.')).toBeTruthy();
	});

	it("keeps an organization's notices when a refresh fails, says so, and retries", async () => {
		queryClient.setQueryDefaults(['organization-notifications'], { retry: false });
		renderCenter();
		await screen.findByRole('heading', { name: 'Automatic Harper upgrade' });

		centralManager.on('get', '/OrganizationNotification/', () => refuse(502));
		await act(() => queryClient.refetchQueries({ queryKey: ['organization-notifications'] }));

		expect(await screen.findByText(/couldn't be refreshed; those shown are the last ones read/)).toBeTruthy();
		expect(screen.getByRole('heading', { name: 'Automatic Harper upgrade' })).toBeTruthy();
		centralManager.on('get', '/OrganizationNotification/', () => [cycle]);
		fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
		await waitFor(() => expect(screen.queryByText(/couldn't be refreshed/)).toBeNull());
	});

	it('marks a failed step in the timeline and gives its notice the failure severity', async () => {
		centralManager.on('get', '/OrganizationNotification/', () => [{
			...cycle,
			timeline: [
				...cycle.timeline,
				{ key: 'cluster-failed:clu-1', at: '2026-12-08T15:50:00Z', message: 'production did not upgrade.' },
			],
		}]);
		renderCenter();

		const heading = await screen.findByRole('heading', { name: 'Automatic Harper upgrade' });
		const card = heading.parentElement as HTMLElement;
		expect(within(card).getByText('Critical')).toBeTruthy();
		const steps = within(within(card).getByRole('list', { name: 'Timeline' })).getAllByRole('listitem');
		expect(steps.at(-1)?.textContent).toContain('Upgrade failed:production did not upgrade.');
		expect(steps[0].textContent).toContain('Tue, Dec 1, 2026, 15:00 UTC');
	});

	it('lists notices 20 at a time', async () => {
		centralManager.on('get', '/OrganizationNotification/', () => []);
		centralManager.on(
			'get',
			'/SystemStatus/',
			() =>
				Array.from({ length: 25 }, (_, index) => ({ id: `sta-${index}`, type: 'info', message: `Notice ${index}` })),
		);
		renderCenter();

		expect(await screen.findByText('Showing 20 of 25 notifications.')).toBeTruthy();
		expect(screen.getAllByRole('button', { name: /^Dismiss: / })).toHaveLength(20);
		fireEvent.click(screen.getByRole('button', { name: 'Show 5 more' }));
		expect(screen.getAllByRole('button', { name: /^Dismiss: / })).toHaveLength(25);
	});

	it("says when some organizations' notices can't be read with this sign-in, and claims no empty list for them", async () => {
		auth.value = {
			user: {
				id: 'usr-1',
				fabricRole: 'least_privileged',
				roles: {
					'org-a': { organizationName: 'Acme', role: 'member' },
					'org-sso': { organizationName: 'Locked', oauthProviders: [{ name: 'okta', oauthConfigId: 'oac-1' }] },
				},
			},
			isLoading: false,
		};
		centralManager.on('get', '/SystemStatus/', () => []);
		centralManager.on('get', '/OrganizationNotification/', () => []);
		renderCenter();

		expect(await screen.findByText(/One of your organizations' notices can't be read with this sign-in/)).toBeTruthy();
		expect(await screen.findByText('No notifications from the organizations read.')).toBeTruthy();
		expect(screen.queryByText('No notifications right now.')).toBeNull();
	});

	it('does not blame the sign-in for a read that is still out or failed', async () => {
		centralManager.on('get', '/SystemStatus/', () => []);
		centralManager.on('get', '/OrganizationNotification/', () => new Promise(() => {}));
		renderCenter();

		expect(await screen.findByRole('status', { name: 'Loading notifications' })).toBeTruthy();
		expect(screen.queryByText(/can't be read with this sign-in/)).toBeNull();
	});
});
