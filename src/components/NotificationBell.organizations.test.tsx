/**
 * @vitest-environment jsdom
 */
import { NotificationBell } from '@/components/NotificationBell';
import { queryClient } from '@/react-query/queryClient';
import { centralManager, refuse } from '@/test/fakeCentralManager';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { ReactNode } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { USER } = vi.hoisted(() => ({
	USER: {
		id: 'usr-1',
		fabricRole: 'least_privileged',
		roles: {
			'org-a': { organizationName: 'Acme', role: 'member' },
			'org-old': { organizationName: 'Older CM', role: 'member' },
			'org-locked': { organizationName: 'Locked', oauthProviders: [{ name: 'okta', oauthConfigId: 'oac-1' }] },
		},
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

const steps = (count: number) =>
	[
		{ key: 'created', at: '2026-12-01T15:00:00Z', message: 'Your clusters upgrade on December 8.' },
		{ key: 'stage-started', at: '2026-12-08T15:00:00Z', message: 'The stage upgrade started.' },
		{ key: 'stage-failed', at: '2026-12-08T15:20:00Z', message: 'The stage upgrade failed on staging.' },
	].slice(0, count);

let cycleSteps = 1;
const cycleNotice = () => ({
	id: 'onot-cycle',
	organizationId: 'org-a',
	clusterId: null,
	type: 'upgrade',
	title: 'Automatic Harper upgrade',
	message: 'Stage clusters upgrade on 2026-12-08 15:00 UTC.',
	url: null,
	startAt: '2026-12-01T15:00:00Z',
	endAt: null,
	source: 'upgrade-cycle',
	timeline: steps(cycleSteps),
});

beforeAll(() => {
	Element.prototype.hasPointerCapture ??= () => false;
	Element.prototype.setPointerCapture ??= () => undefined;
	Element.prototype.releasePointerCapture ??= () => undefined;
	Element.prototype.scrollIntoView ??= () => undefined;
	if (typeof window.PointerEvent === 'undefined') {
		window.PointerEvent = class extends MouseEvent {} as typeof PointerEvent;
	}
});

beforeEach(() => {
	localStorage.clear();
	queryClient.clear();
	centralManager.reset();
	cycleSteps = 1;
	centralManager.on('get', '/SystemStatus/', () => []);
	centralManager.on(
		'get',
		'/OrganizationNotification/',
		({ params }) => (params.organizationId === 'org-a' ? [cycleNotice()] : refuse(404)),
	);
	centralManager.on('get', '/UpgradeSchedule/', () => ({ organizationId: 'org-a', track: 'standard', upcoming: [] }));
});
afterEach(() => {
	cleanup();
	queryClient.clear();
});

function renderBell() {
	return render(
		<QueryClientProvider client={queryClient}>
			<NotificationBell />
		</QueryClientProvider>,
	);
}

const bellButton = () => screen.getByRole('button', { name: /^notifications/i });
const openMenu = () => fireEvent.click(bellButton());

describe('NotificationBell with organization notices', () => {
	it("shows a member organization's notice with its organization and latest step, and counts it", async () => {
		renderBell();

		await screen.findByRole('button', { name: 'Notifications (1 not dismissed)' });
		openMenu();
		const row = (await screen.findByText('Automatic Harper upgrade')).closest('li') as HTMLElement;
		expect(within(row).getByText('Acme')).toBeTruthy();
		expect(within(row).getByText('Your clusters upgrade on December 8.')).toBeTruthy();
	});

	it("reads every unlocked membership, and leaves a locked one's notices unasked", async () => {
		renderBell();
		await screen.findByRole('button', { name: 'Notifications (1 not dismissed)' });

		const asked = centralManager.requests
			.filter((request) => request.path === '/OrganizationNotification/')
			.map((request) => request.params.organizationId)
			.sort();
		expect(asked).toEqual(['org-a', 'org-old']);
	});

	it("keeps a monthly-cycle notice out of the bell while the organization's automatic upgrades are off", async () => {
		centralManager.on('get', '/UpgradeSchedule/', () => refuse(404));
		renderBell();

		await vi.waitFor(() =>
			expect(centralManager.requests.some((request) => request.path === '/UpgradeSchedule/')).toBe(true)
		);
		await act(async () => {
			await queryClient.refetchQueries();
		});
		expect(bellButton().getAttribute('aria-label')).toBe('Notifications');
		openMenu();
		// The fixture's SSO-locked membership is never read, so the bell doesn't say everything is caught up.
		expect(await screen.findByText('Nothing new from the 2 organizations read.')).toBeTruthy();
	});

	it('shows a notice from another producer whatever the schedule answers', async () => {
		centralManager.on('get', '/UpgradeSchedule/', () => refuse(404));
		centralManager.on('get', '/OrganizationNotification/', ({ params }) =>
			params.organizationId === 'org-a'
				? [{ ...cycleNotice(), id: 'onot-emergency', source: 'emergency-upgrade', title: 'Urgent Harper upgrade' }]
				: refuse(404));
		renderBell();

		await screen.findByRole('button', { name: 'Notifications (1 not dismissed)' });
	});

	it('shows a dismissed notice again once it gains a step', async () => {
		renderBell();
		openMenu();
		await screen.findByText('Automatic Harper upgrade');
		fireEvent.click(screen.getByRole('button', { name: 'Dismiss: Automatic Harper upgrade' }));
		await screen.findByRole('button', { name: 'Notifications', hidden: true });

		cycleSteps = 3;
		await act(async () => {
			await queryClient.refetchQueries({ queryKey: ['organization-notifications'] });
		});

		await screen.findByRole('button', { name: 'Notifications (1 not dismissed)', hidden: true });
		expect(screen.getByText('The stage upgrade failed on staging.')).toBeTruthy();
		expect(JSON.parse(localStorage.getItem('AckedNotificationIds') ?? '[]')).toEqual(['organization:onot-cycle:1']);
	});

	it("says it is loading, not that there's nothing, while a read is still out", async () => {
		centralManager.on('get', '/OrganizationNotification/', () => new Promise(() => {}));
		renderBell();
		openMenu();

		expect(await screen.findByText('Loading notifications…')).toBeTruthy();
		expect(screen.queryByText("You're all caught up.")).toBeNull();
	});

	it("says a failed read failed, with a retry, instead of claiming there's nothing", async () => {
		centralManager.on('get', '/OrganizationNotification/', () => refuse(502, 'Bad gateway'));
		renderBell();
		openMenu();

		expect(await screen.findByText("Notifications couldn't be loaded.", {}, { timeout: 4000 })).toBeTruthy();
		expect(screen.queryByText("You're all caught up.")).toBeNull();
		centralManager.on(
			'get',
			'/OrganizationNotification/',
			({ params }) => (params.organizationId === 'org-a' ? [cycleNotice()] : []),
		);
		fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
		expect(await screen.findByText('Automatic Harper upgrade')).toBeTruthy();
	});

	it('says when it covers only some organizations, and points to the full list', async () => {
		const extra = Array.from({ length: 11 }, (_, index) => `org-x${String(index).padStart(2, '0')}`);
		for (const id of extra) {
			(USER.roles as Record<string, unknown>)[id] = { organizationName: `Extra ${id}`, role: 'member' };
		}
		try {
			renderBell();
			openMenu();

			expect(
				await screen.findByText(
					/Showing notices from 10 of your 14 organizations\. All notifications reads more of them\./,
				),
			).toBeTruthy();
			expect(screen.getByRole('link', { name: 'View all notifications' }).getAttribute('href')).toBe('/notifications');
		} finally {
			for (const id of extra) { delete (USER.roles as Record<string, unknown>)[id]; }
		}
	});

	it('marks a notice whose latest step is a failed upgrade as a failure', async () => {
		cycleSteps = 2;
		centralManager.on('get', '/OrganizationNotification/', ({ params }) =>
			params.organizationId === 'org-a'
				? [{
					...cycleNotice(),
					timeline: [
						...cycleNotice().timeline,
						{ key: 'cluster-failed:clu-1', at: '2026-12-08T15:20:00Z', message: 'staging did not upgrade.' },
					],
				}]
				: refuse(404));
		renderBell();
		openMenu();

		const row = (await screen.findByText('Automatic Harper upgrade')).closest('li') as HTMLElement;
		expect(within(row).getByText('1 cluster did not upgrade.')).toBeTruthy();
		expect(row.querySelector('svg')?.getAttribute('class')).toContain('text-destructive');
	});

	it('keeps a failure visible after a routine step follows it, a dismissal included', async () => {
		let timeline = [
			...steps(1),
			{ key: 'cluster-failed:clu-a', at: '2026-12-08T15:20:00Z', message: 'staging-a did not upgrade.' },
		];
		centralManager.on(
			'get',
			'/OrganizationNotification/',
			({ params }) => params.organizationId === 'org-a' ? [{ ...cycleNotice(), timeline }] : refuse(404),
		);
		renderBell();
		openMenu();
		await screen.findByText('staging-a did not upgrade.');
		fireEvent.click(screen.getByRole('button', { name: 'Dismiss: Automatic Harper upgrade' }));
		await screen.findByRole('button', { name: 'Notifications', hidden: true });

		// Central manager writes each cluster's result as a step: another stage cluster finishes after the failure.
		timeline = [
			...timeline,
			{ key: 'cluster-done:clu-b', at: '2026-12-08T15:40:00Z', message: 'staging-b upgraded.' },
		];
		await act(async () => {
			await queryClient.refetchQueries({ queryKey: ['organization-notifications'] });
		});

		await screen.findByRole('button', { name: 'Notifications (1 not dismissed)', hidden: true });
		const row = screen.getByText('Automatic Harper upgrade').closest('li') as HTMLElement;
		expect(row.textContent).toContain('1 cluster did not upgrade.staging-b upgraded.');
		expect(within(row).getByText('1 cluster did not upgrade.').getAttribute('class')).toContain('text-destructive');
		expect(row.querySelector('svg')?.getAttribute('class')).toContain('text-destructive');
		expect(within(row).getByRole('button', { name: 'Dismiss: Automatic Harper upgrade' })).toBeTruthy();
	});

	it('keeps a retry when an empty list fails to refresh, and does not call it current', async () => {
		queryClient.setQueryDefaults(['organization-notifications'], { retry: false });
		centralManager.on('get', '/OrganizationNotification/', () => []);
		renderBell();
		openMenu();
		expect(await screen.findByText('Nothing new from the 2 organizations read.')).toBeTruthy();

		centralManager.on('get', '/OrganizationNotification/', () => refuse(502));
		await act(async () => {
			await queryClient.refetchQueries({ queryKey: ['organization-notifications'] });
		});

		expect(await screen.findByText('Nothing new as of the last read.')).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
	});

	it('stays stale, not failed, while Retry reads a list it already has again', async () => {
		queryClient.setQueryDefaults(['organization-notifications'], { retry: false });
		centralManager.on('get', '/OrganizationNotification/', () => []);
		renderBell();
		openMenu();
		expect(await screen.findByText('Nothing new from the 2 organizations read.')).toBeTruthy();
		centralManager.on('get', '/OrganizationNotification/', () => refuse(502));
		await act(async () => {
			await queryClient.refetchQueries({ queryKey: ['organization-notifications'] });
		});
		const retry = await screen.findByRole('button', { name: 'Retry' });

		centralManager.on('get', '/OrganizationNotification/', () => new Promise(() => {}));
		fireEvent.click(retry);

		expect(await screen.findByRole('button', { name: 'Retrying…' })).toBeTruthy();
		expect(screen.getByText('Nothing new as of the last read.')).toBeTruthy();
		expect(screen.queryByText("Notifications couldn't be loaded.")).toBeNull();
		expect(screen.queryByText("Some notifications couldn't be loaded.")).toBeNull();
	});

	it("does not say all caught up when it read only some of the user's organizations", async () => {
		centralManager.on('get', '/OrganizationNotification/', () => []);
		const extra = Array.from({ length: 11 }, (_, index) => `org-y${String(index).padStart(2, '0')}`);
		for (const id of extra) {
			(USER.roles as Record<string, unknown>)[id] = { organizationName: `Extra ${id}`, role: 'member' };
		}
		try {
			renderBell();
			openMenu();

			expect(await screen.findByText('Nothing new from the 10 organizations read.')).toBeTruthy();
			expect(screen.queryByText("You're all caught up.")).toBeNull();
		} finally {
			for (const id of extra) { delete (USER.roles as Record<string, unknown>)[id]; }
		}
	});

	it("waits for the schedule that decides whether a cycle notice shows before saying there's nothing", async () => {
		centralManager.on('get', '/UpgradeSchedule/', () => new Promise(() => {}));
		renderBell();
		openMenu();

		expect(await screen.findByText('Loading notifications…')).toBeTruthy();
		expect(screen.queryByText("You're all caught up.")).toBeNull();
	});

	it('says it is still loading while a cycle notice waits on its schedule and other rows already show', async () => {
		centralManager.on('get', '/SystemStatus/', () => [
			{ id: 'sta-1', type: 'info', message: 'New feature shipped', startAt: null, endAt: null },
		]);
		centralManager.on('get', '/UpgradeSchedule/', () => new Promise(() => {}));
		renderBell();
		openMenu();

		expect(await screen.findByText('New feature shipped')).toBeTruthy();
		expect(await screen.findByText('Still loading some notifications…')).toBeTruthy();
		expect(screen.queryByText('Automatic Harper upgrade')).toBeNull();
	});

	it('says the global notices failed when their answer is not a list', async () => {
		queryClient.setQueryDefaults(['system-status'], { retry: false });
		centralManager.on('get', '/SystemStatus/', () => '<!doctype html><title>Proxy</title>');
		centralManager.on('get', '/OrganizationNotification/', () => []);
		renderBell();
		openMenu();

		expect(await screen.findByText("Notifications couldn't be loaded.")).toBeTruthy();
		expect(screen.queryByText("You're all caught up.")).toBeNull();
	});

	it('says all caught up once it read every organization the user belongs to and found nothing', async () => {
		centralManager.on('get', '/OrganizationNotification/', () => []);
		const locked = (USER.roles as Record<string, unknown>)['org-locked'];
		delete (USER.roles as Record<string, unknown>)['org-locked'];
		try {
			renderBell();
			openMenu();

			expect(await screen.findByText("You're all caught up.")).toBeTruthy();
		} finally {
			(USER.roles as Record<string, unknown>)['org-locked'] = locked;
		}
	});

	it("counts an organization that refuses this sign-in's read as not read", async () => {
		centralManager.on(
			'get',
			'/OrganizationNotification/',
			({ params }) => (params.organizationId === 'org-a' ? refuse(403, 'Forbidden') : []),
		);
		renderBell();
		openMenu();

		expect(await screen.findByText('Nothing new from the 1 organization read.')).toBeTruthy();
		expect(screen.getByText(/Showing notices from 1 of your 3 organizations\./)).toBeTruthy();
	});

	it('treats a schedule it cannot read as unknown, not off, before saying there is nothing', async () => {
		queryClient.setQueryDefaults(['upgrade-schedule'], { retry: false });
		centralManager.on('get', '/UpgradeSchedule/', () => '<!doctype html><title>Proxy</title>');
		renderBell();
		openMenu();

		expect(await screen.findByText("Notifications couldn't be loaded.")).toBeTruthy();
		expect(screen.queryByText(/Nothing new|caught up/)).toBeNull();
	});

	it('reads a list whose every notice is unreadable as a failure, not as no notices', async () => {
		queryClient.setQueryDefaults(['organization-notifications'], { retry: false });
		centralManager.on('get', '/OrganizationNotification/', () => [{ id: 7 }, 'garbage']);
		renderBell();
		openMenu();

		// After the query's own quick retry.
		expect(await screen.findByText("Notifications couldn't be loaded.", {}, { timeout: 4_000 })).toBeTruthy();
	});

	it('keeps the failure and its Retry on screen while the retry runs', async () => {
		queryClient.setQueryDefaults(['organization-notifications'], { retry: false });
		centralManager.on('get', '/OrganizationNotification/', () => refuse(502));
		renderBell();
		openMenu();
		const retry = await screen.findByRole('button', { name: 'Retry' }, { timeout: 4_000 });
		centralManager.on('get', '/OrganizationNotification/', () => new Promise(() => {}));
		fireEvent.click(retry);

		expect(await screen.findByRole('button', { name: 'Retrying…' })).toBeTruthy();
		expect(screen.getByText("Notifications couldn't be loaded.")).toBeTruthy();
		expect(screen.queryByText('Loading notifications…')).toBeNull();
	});

	it('lets go of the retry once the read it sent answers, while another first read is still out', async () => {
		queryClient.setQueryDefaults(['organization-notifications'], { retry: false });
		let orgA: () => unknown = () => refuse(502);
		centralManager.on(
			'get',
			'/OrganizationNotification/',
			({ params }) => (params.organizationId === 'org-a' ? orgA() : new Promise(() => {})),
		);
		renderBell();
		openMenu();
		const retry = await screen.findByRole('button', { name: 'Retry' }, { timeout: 4_000 });

		orgA = () => [];
		fireEvent.click(retry);

		expect(await screen.findByText('Loading notifications…')).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Retrying…' })).toBeNull();
	});
});
