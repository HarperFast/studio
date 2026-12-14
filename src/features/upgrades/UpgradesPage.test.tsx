/**
 * @vitest-environment jsdom
 */
import { queryClient } from '@/react-query/queryClient';
import { centralManager, refuse } from '@/test/fakeCentralManager';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UpgradesPage } from './UpgradesPage';

const { auth, route } = vi.hoisted(() => ({
	auth: { value: { user: null as unknown, isLoading: false } },
	route: { organizationId: 'org-a' },
}));

vi.mock(
	'@/config/apiClient',
	async () => ({ apiClient: (await import('@/test/fakeCentralManager')).centralManager.apiClient }),
);
vi.mock('@/hooks/useAuth', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/hooks/useAuth')>()),
	useCloudAuth: () => auth.value,
}));
vi.mock('@tanstack/react-router', () => ({ useParams: () => ({ organizationId: route.organizationId }) }));
vi.mock('@/features/organization/components/OrgPageLayout', () => ({
	OrgPageLayout: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
vi.mock('@/components/SubNavMenu', () => ({ SubNavMenu: () => null }));

const asRole = (role: string) => ({
	user: { id: 'usr-1', fabricRole: 'least_privileged', roles: { 'org-a': { organizationName: 'Acme', role } } },
	isLoading: false,
});

const nextCycle = {
	id: 'cyc-org-a-2026-12',
	status: 'notified',
	noticeAt: '2026-12-01T15:00:00.000Z',
	stageAt: '2026-12-08T15:00:00.000Z',
	productionAt: '2026-12-10T15:00:00.000Z',
	pins: null,
	hold: null,
	moved: null,
};
const schedule = {
	organizationId: 'org-a',
	track: 'standard',
	hold: null,
	slot: { week: 2, weekday: 2, startHourUtc: 15, offHours: false },
	nextCycle,
	upcoming: [
		{
			month: '2026-12',
			noticeAt: nextCycle.noticeAt,
			stageAt: nextCycle.stageAt,
			productionAt: nextCycle.productionAt,
		},
		{ month: '2027-01', skipReason: 'A blackout covers this month.' },
	],
	blackouts: [{ startsAt: '2026-12-24T00:00:00.000Z', endsAt: '2027-01-04T00:00:00.000Z' }],
};
const cycle = {
	...nextCycle,
	organizationId: 'org-a',
	month: '2026-12',
	kind: null,
	pinnedAt: null,
	skipReason: null,
	clusters: [
		{
			id: 'cup-1',
			clusterId: 'clu-stage',
			organizationId: 'org-a',
			cycleId: nextCycle.id,
			role: 'stage',
			source: 'scheduled',
			fromVersion: '5.6.1',
			toVersion: null,
			status: 'planned',
			scheduledAt: nextCycle.stageAt,
			startedAt: null,
			finishedAt: null,
			reason: null,
		},
		// Another organization's row in the same shared round, which no list of this organization's should carry.
		{
			id: 'cup-9',
			clusterId: 'clu-elsewhere',
			organizationId: 'org-b',
			cycleId: nextCycle.id,
			role: 'free',
			source: 'free-tier',
			fromVersion: '5.6.0',
			toVersion: null,
			status: 'planned',
			scheduledAt: nextCycle.stageAt,
			startedAt: null,
			finishedAt: null,
			reason: null,
		},
	],
};

function renderPage() {
	return render(
		<QueryClientProvider client={queryClient}>
			<UpgradesPage />
		</QueryClientProvider>,
	);
}

beforeEach(() => {
	queryClient.clear();
	centralManager.reset();
	auth.value = asRole('member');
	centralManager.on('get', '/UpgradeSchedule/', () => schedule);
	route.organizationId = 'org-a';
	// The list central manager answers for one organization: its cycles, each with only its own rows.
	centralManager.on('get', '/UpgradeCycle/', ({ params }) =>
		params.organizationId === 'org-a'
			? [{ ...cycle, clusters: cycle.clusters.filter((upgrade) => upgrade.organizationId === 'org-a') }]
			: [{
				...cycle,
				organizationId: null,
				clusters: cycle.clusters.filter((upgrade) => upgrade.organizationId === params.organizationId),
			}]);
	centralManager.on('get', '/Organization/org-a', () => ({
		id: 'org-a',
		name: 'Acme',
		clusters: [{ id: 'clu-stage', name: 'Staging' }],
	}));
	centralManager.on('get', '/OrganizationLink/', () => [
		{ id: 'org-a:org-b', organizationId: 'org-b', organizationName: 'Acme Labs', createdAt: '2026-11-01T00:00:00Z' },
	]);
});
afterEach(() => cleanup());

describe('UpgradesPage', () => {
	it("shows a member the slot, the next cycle, each cluster's part, the months ahead and the linked organizations", async () => {
		renderPage();

		expect(await screen.findByText(/the second Tuesday of each month, 15:00 UTC/)).toBeTruthy();
		const next = screen.getByRole('region', { name: 'Next upgrade' });
		expect(within(next).getByText('Notice sent')).toBeTruthy();
		expect(within(next).getByText('Tue, Dec 8, 2026, 15:00 UTC')).toBeTruthy();
		const clusters = await within(next).findByRole('table', { name: 'Clusters in this upgrade' });
		expect(within(clusters).getByText('Staging')).toBeTruthy();
		expect(within(clusters).getByText('Stage')).toBeTruthy();
		expect(within(clusters).queryByText('clu-elsewhere')).toBeNull();
		expect(centralManager.requests.find((request) => request.path === '/UpgradeCycle/')?.params).toEqual({
			organizationId: 'org-a',
		});
		const months = screen.getByRole('table', { name: 'Upcoming upgrades' });
		expect(within(months).getByText('January 2027')).toBeTruthy();
		expect(within(months).getByText('A blackout covers this month.')).toBeTruthy();
		expect(await screen.findByText('Acme Labs')).toBeTruthy();

		expect(screen.getByText(/Only organization admins can move a date/)).toBeTruthy();
		expect(screen.queryByRole('button', { name: /Move the/ })).toBeNull();
	});

	it("shows each of the user's organizations its own clusters in a shared free-tier round", async () => {
		centralManager.on(
			'get',
			'/UpgradeSchedule/',
			({ params }) => ({ ...schedule, organizationId: params.organizationId }),
		);
		const view = renderPage();
		expect(await screen.findByText('Staging')).toBeTruthy();

		route.organizationId = 'org-b';
		view.rerender(
			<QueryClientProvider client={queryClient}>
				<UpgradesPage />
			</QueryClientProvider>,
		);

		expect(await screen.findByText('clu-elsewhere')).toBeTruthy();
		expect(screen.queryByText('Staging')).toBeNull();
	});

	it('lets an admin move the stage date earlier, sent in UTC', async () => {
		auth.value = asRole('admin');
		const bodies: unknown[] = [];
		centralManager.on('patch', `/UpgradeCycle/${nextCycle.id}`, ({ body }) => {
			bodies.push(body);
			return { ...cycle, stageAt: '2026-12-07T16:00:00.000Z' };
		});
		renderPage();

		fireEvent.click(await screen.findByRole('button', { name: 'Move the stage date earlier' }));
		fireEvent.change(screen.getByLabelText('New stage date (UTC)'), { target: { value: '2026-12-07T16:00' } });
		fireEvent.click(screen.getByRole('button', { name: 'Move' }));

		await waitFor(() => expect(bodies).toEqual([{ stageAt: '2026-12-07T16:00:00.000Z' }]));
		await waitFor(() => expect(screen.queryByLabelText('New stage date (UTC)')).toBeNull());
	});

	it("shows central manager's refusal of a later date plainly", async () => {
		auth.value = asRole('admin');
		centralManager.on(
			'patch',
			`/UpgradeCycle/${nextCycle.id}`,
			() => refuse(400, "A date can move earlier only, never later than the slot's 2026-12-10T15:00:00.000Z"),
		);
		renderPage();

		fireEvent.click(await screen.findByRole('button', { name: 'Move the production date earlier' }));
		fireEvent.change(screen.getByLabelText('New production date (UTC)'), { target: { value: '2026-12-11T15:00' } });
		fireEvent.click(screen.getByRole('button', { name: 'Move' }));

		expect(await screen.findByText("The production date wasn't moved")).toBeTruthy();
		expect(screen.getByText(/A date can move earlier only, never later than the slot's/)).toBeTruthy();
	});

	it('offers no stage move once the cycle has chosen its build', async () => {
		auth.value = asRole('admin');
		centralManager.on('get', '/UpgradeSchedule/', () => ({
			...schedule,
			nextCycle: { ...nextCycle, status: 'stage', pins: { 5: '5.6.2' } },
		}));
		renderPage();

		expect(await screen.findByText('Upgrading to Harper 5.6.2')).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Move the stage date earlier' })).toBeNull();
		expect(screen.getByRole('button', { name: 'Move the production date earlier' })).toBeTruthy();
	});

	it('turns the conservative hold on, and says plainly when the cycle already chose its build', async () => {
		auth.value = asRole('admin');
		const bodies: unknown[] = [];
		centralManager.on('get', '/UpgradeSchedule/', () => ({
			...schedule,
			track: 'conservative',
			hold: { on: false, by: 'taylor@example.com', at: '2026-11-20T10:00:00.000Z' },
			nextCycle: { ...nextCycle, status: 'stage', pins: { 5: '5.5.9' }, hold: { on: false, minors: null } },
		}));
		centralManager.on('patch', '/UpgradeSchedule/org-a', ({ body }) => {
			bodies.push(body);
			return { ...schedule, track: 'conservative', hold: { on: true } };
		});
		renderPage();

		const hold = await screen.findByRole('switch', { name: 'Hold on the current minor' });
		expect(screen.getByText(/already chose its build, with the hold off/)).toBeTruthy();
		fireEvent.click(hold);

		await waitFor(() => expect(bodies).toEqual([{ hold: true }]));
	});

	it('shows a refused hold change as central manager words it', async () => {
		auth.value = asRole('admin');
		centralManager.on('get', '/UpgradeSchedule/', () => ({ ...schedule, track: 'conservative', hold: { on: false } }));
		centralManager.on(
			'patch',
			'/UpgradeSchedule/org-a',
			() => refuse(409, 'This organization has no upgrade slot yet'),
		);
		renderPage();

		fireEvent.click(await screen.findByRole('switch', { name: 'Hold on the current minor' }));

		expect(await screen.findByText('This organization has no upgrade slot yet')).toBeTruthy();
	});

	it('gives a member the hold read-only', async () => {
		centralManager.on('get', '/UpgradeSchedule/', () => ({ ...schedule, track: 'conservative', hold: { on: true } }));
		renderPage();

		const hold = await screen.findByRole('switch', { name: 'Hold on the current minor' });
		expect(hold.hasAttribute('disabled')).toBe(true);
		expect(hold.getAttribute('aria-checked')).toBe('true');
	});

	it('explains free-tier rounds and offers no date move', async () => {
		auth.value = asRole('admin');
		centralManager.on('get', '/UpgradeSchedule/', () => ({ ...schedule, track: 'free', slot: null, upcoming: [] }));
		renderPage();

		expect(await screen.findByText(/only free clusters, which upgrade in rounds/)).toBeTruthy();
		expect(screen.queryByRole('button', { name: /Move the/ })).toBeNull();
	});

	it("says automatic upgrades aren't on while the schedule answers 404, and reads nothing else", async () => {
		centralManager.on('get', '/UpgradeSchedule/', () => refuse(404));
		renderPage();

		expect(await screen.findByText("Automatic upgrades aren't on for this organization yet.")).toBeTruthy();
		expect(centralManager.requests.map((request) => request.path)).toEqual(['/UpgradeSchedule/']);
	});
});
