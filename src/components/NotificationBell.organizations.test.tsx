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
const openMenu = () => fireEvent.pointerDown(bellButton(), { button: 0, ctrlKey: false });

describe('NotificationBell with organization notices', () => {
	it("shows a member organization's notice with its organization and latest step, and counts it", async () => {
		renderBell();

		await screen.findByRole('button', { name: 'Notifications (1 unread)' });
		openMenu();
		const row = (await screen.findByText('Automatic Harper upgrade')).closest('li') as HTMLElement;
		expect(within(row).getByText('Acme')).toBeTruthy();
		expect(within(row).getByText('Your clusters upgrade on December 8.')).toBeTruthy();
	});

	it("reads every unlocked membership, and leaves a locked one's notices unasked", async () => {
		renderBell();
		await screen.findByRole('button', { name: 'Notifications (1 unread)' });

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
		expect(await screen.findByText("You're all caught up.")).toBeTruthy();
	});

	it('shows a notice from another producer whatever the schedule answers', async () => {
		centralManager.on('get', '/UpgradeSchedule/', () => refuse(404));
		centralManager.on('get', '/OrganizationNotification/', ({ params }) =>
			params.organizationId === 'org-a'
				? [{ ...cycleNotice(), id: 'onot-emergency', source: 'emergency-upgrade', title: 'Urgent Harper upgrade' }]
				: refuse(404));
		renderBell();

		await screen.findByRole('button', { name: 'Notifications (1 unread)' });
	});

	it('shows a dismissed notice again once it gains a step', async () => {
		renderBell();
		openMenu();
		await screen.findByText('Automatic Harper upgrade');
		fireEvent.click(screen.getByRole('button', { name: 'Ignore' }));
		// The open menu hides the rest of the page from the accessibility tree.
		await screen.findByRole('button', { name: 'Notifications', hidden: true });

		cycleSteps = 3;
		await act(async () => {
			await queryClient.refetchQueries({ queryKey: ['organization-notifications'] });
		});

		await screen.findByRole('button', { name: 'Notifications (1 unread)', hidden: true });
		expect(screen.getByText('The stage upgrade failed on staging.')).toBeTruthy();
		expect(JSON.parse(localStorage.getItem('AckedNotificationIds') ?? '[]')).toEqual(['organization:onot-cycle:1']);
	});
});
