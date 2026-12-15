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
vi.mock('@tanstack/react-router', () => ({
	useParams: () => ({ organizationId: route.organizationId }),
	Link: ({ children, to, params }: { children?: ReactNode; to: string; params?: Record<string, string> }) => (
		<a href={to.replace(/\$(\w+)/g, (_match, name: string) => params?.[name] ?? '')}>{children}</a>
	),
}));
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
		expect(within(months).getByText(/A blackout covers this month\./)).toBeTruthy();
		expect(await screen.findByText('Acme Labs')).toBeTruthy();

		expect(screen.getByText(/needs permission to manage this organization's upgrades/)).toBeTruthy();
		expect(screen.queryByRole('button', { name: /Move the/ })).toBeNull();
	});

	it("shows a cluster's name as loading until the organization is read, and unavailable only if that fails", async () => {
		let answer: () => unknown = () => new Promise(() => {});
		centralManager.on('get', '/Organization/org-a', () => answer());
		renderPage();

		const clusters = await screen.findByRole('table', { name: 'Clusters in this upgrade' });
		expect(within(clusters).getByText('Loading the cluster name')).toBeTruthy();
		expect(within(clusters).queryByText('Cluster name unavailable')).toBeNull();

		answer = () => refuse(502, 'Bad gateway');
		cleanup();
		queryClient.clear();
		renderPage();
		const failed = await screen.findByRole('table', { name: 'Clusters in this upgrade' });
		expect(await within(failed).findByText('Cluster name unavailable')).toBeTruthy();
		expect(within(failed).queryByText('Loading the cluster name')).toBeNull();
	});

	it("shows each of the user's organizations its own clusters in a shared free-tier round", async () => {
		centralManager.on(
			'get',
			'/UpgradeSchedule/',
			({ params }) => ({ ...schedule, organizationId: params.organizationId }),
		);
		centralManager.on('get', '/Organization/org-b', () => ({
			id: 'org-b',
			name: 'Acme Labs',
			clusters: [{ id: 'clu-elsewhere', name: 'Elsewhere' }],
		}));
		const view = renderPage();
		expect(await screen.findByText('Staging')).toBeTruthy();

		route.organizationId = 'org-b';
		view.rerender(
			<QueryClientProvider client={queryClient}>
				<UpgradesPage />
			</QueryClientProvider>,
		);

		expect(await screen.findByText('Elsewhere')).toBeTruthy();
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
		fireEvent.click(await screen.findByRole('button', { name: 'Move the stage date' }));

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
		fireEvent.click(await screen.findByRole('button', { name: 'Move the production date' }));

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

		const hold = await screen.findByRole('switch', { name: 'Stay on your current minor version' });
		expect(screen.getByText(/already chose its build, with this off/)).toBeTruthy();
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

		fireEvent.click(await screen.findByRole('switch', { name: 'Stay on your current minor version' }));

		expect(await screen.findByText('This organization has no upgrade slot yet')).toBeTruthy();
	});

	it('gives a member the hold read-only', async () => {
		centralManager.on('get', '/UpgradeSchedule/', () => ({ ...schedule, track: 'conservative', hold: { on: true } }));
		renderPage();

		const hold = await screen.findByRole('switch', { name: 'Stay on your current minor version' });
		expect(hold.hasAttribute('disabled')).toBe(true);
		expect(hold.getAttribute('aria-checked')).toBe('true');
	});

	it('explains free-tier rounds and offers no date move', async () => {
		auth.value = asRole('admin');
		centralManager.on('get', '/UpgradeSchedule/', () => ({ ...schedule, track: 'free', slot: null, upcoming: [] }));
		renderPage();

		expect(await screen.findByText(/only free clusters\. They upgrade in rounds/)).toBeTruthy();
		expect(screen.queryByRole('button', { name: /Move the/ })).toBeNull();
	});

	it("says automatic upgrades aren't on while the schedule answers 404, and reads nothing else", async () => {
		centralManager.on('get', '/UpgradeSchedule/', () => refuse(404));
		renderPage();

		expect(await screen.findByText("Automatic upgrades aren't on for this organization yet.")).toBeTruthy();
		expect(centralManager.requests.map((request) => request.path)).toEqual(['/UpgradeSchedule/']);
	});
});

describe('UpgradesPage, read as a customer', () => {
	const row = cycle.clusters[0];
	const withRows = (clusters: unknown[], extra: Record<string, unknown> = {}) =>
		centralManager.on('get', '/UpgradeCycle/', () => [{ ...cycle, ...extra, clusters }]);

	it('says the notice lead and the production gap central manager sends', async () => {
		centralManager.on('get', '/UpgradeSchedule/', () => ({
			...schedule,
			noticeLeadBusinessDays: 3,
			productionGapDays: 1,
		}));
		renderPage();

		const summary = await screen.findByText(/the second Tuesday of each month, 15:00 UTC/);
		expect(summary.textContent).toMatch(/production clusters 1 working day \(Monday to Thursday\) later/);
		expect(summary.textContent).toMatch(/A notice goes out 3 business days \(Monday to Friday\) before/);
	});

	it('says nothing about the notice lead or the production gap when central manager leaves them out', async () => {
		renderPage();

		const summary = await screen.findByText(/the second Tuesday of each month, 15:00 UTC/);
		expect(summary.textContent).toMatch(/production clusters after them/);
		expect(summary.textContent).not.toMatch(/business day|working day|15:00 to 23:00/);
	});

	it('never shows a skipped or failed upgrade as a version change, and labels what each time means', async () => {
		withRows([
			{ ...row, status: 'skipped', toVersion: '5.6.2', reason: 'Its stage cluster had not finished upgrading.' },
			{
				...row,
				id: 'cup-3',
				clusterId: 'clu-gone',
				role: 'production',
				toVersion: '5.6.2',
				status: 'failed',
				startedAt: '2026-12-10T15:02:00.000Z',
				finishedAt: '2026-12-10T15:40:00.000Z',
				reason: 'An upgraded instance did not pass its health checks; Harper staff are looking at it.',
			},
		], { status: 'production' });
		renderPage();

		const table = await screen.findByRole('table', { name: 'Clusters in this upgrade' });
		expect(within(table).queryByText(/→/)).toBeNull();
		expect(within(table).getAllByText('Target 5.6.2')).toHaveLength(2);
		expect(within(table).getByText('Stayed on 5.6.1')).toBeTruthy();
		expect(within(table).getByText('Skipped')).toBeTruthy();
		expect(within(table).getByText('Was scheduled')).toBeTruthy();
		expect(within(table).getByText('Failed')).toBeTruthy();
		expect(within(table).getByText('Ended')).toBeTruthy();
		// A cluster the organization no longer has reads as that, never as its ID.
		expect(within(table).getByText('A cluster no longer in this organization')).toBeTruthy();
		expect(within(table).queryByText('clu-gone')).toBeNull();
		expect(within(table).getByRole('link', { name: 'Staging' }).getAttribute('href')).toBe('/org-a/clu-stage');
	});

	it("shows why a cycle or a month is skipped in customer words, not central manager's stored text", async () => {
		withRows([], {
			status: 'production',
			skipReason: 'Its production time passed while automatic upgrades were off or Central Manager was down.',
		});
		centralManager.on('get', '/UpgradeSchedule/', () => ({
			...schedule,
			upcoming: [
				...schedule.upcoming,
				{ month: '2027-02', skipReason: 'A blackout covers the stage day for the rest of the month.' },
			],
		}));
		renderPage();

		expect(
			await screen.findByText(/The upgrade time passed while Harper's automatic upgrades were not running\./),
		).toBeTruthy();
		const months = screen.getByRole('table', { name: 'Upcoming upgrades' });
		expect(within(months).getByText(/A period without automatic upgrades covers the rest of the month\./)).toBeTruthy();
		expect(screen.queryByText(/Central Manager|stage day/)).toBeNull();
	});

	it('says clusters join an upgrade when it starts, not that there are none, before the stage step', async () => {
		withRows([], { status: 'notified' });
		renderPage();

		expect(await screen.findByText('Clusters are added to this upgrade when it starts.')).toBeTruthy();
		expect(screen.queryByText(/No cluster is in this upgrade/)).toBeNull();
	});

	it('asks before moving a date, showing the current and the proposed time in UTC', async () => {
		auth.value = asRole('admin');
		const bodies: unknown[] = [];
		centralManager.on('patch', `/UpgradeCycle/${nextCycle.id}`, ({ body }) => {
			bodies.push(body);
			return cycle;
		});
		renderPage();

		fireEvent.click(await screen.findByRole('button', { name: 'Move the stage date earlier' }));
		const move = screen.getByRole('button', { name: 'Move' });
		// The date the form starts from is the current one: moving it there changes nothing.
		expect(move.hasAttribute('disabled')).toBe(true);
		fireEvent.change(screen.getByLabelText('New stage date (UTC)'), { target: { value: '2026-12-07T16:00' } });
		fireEvent.click(move);

		const dialog = await screen.findByRole('alertdialog', { name: 'Move the stage upgrade earlier?' });
		expect(within(dialog).getByText('Tue, Dec 8, 2026, 15:00 UTC')).toBeTruthy();
		expect(within(dialog).getByText('Mon, Dec 7, 2026, 16:00 UTC')).toBeTruthy();
		fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		expect(bodies).toEqual([]);
	});

	it('keeps the clusters on screen when a refresh fails, says so, and retries', async () => {
		queryClient.setQueryDefaults(['upgrade-cycles'], { retry: false });
		renderPage();
		expect(await screen.findByRole('link', { name: 'Staging' })).toBeTruthy();

		centralManager.on('get', '/UpgradeCycle/', () => refuse(502, 'Bad gateway'));
		await queryClient.refetchQueries({ queryKey: ['upgrade-cycles'] });

		expect(await screen.findByText(/Couldn't refresh the clusters in this upgrade/)).toBeTruthy();
		expect(screen.getByRole('link', { name: 'Staging' })).toBeTruthy();
		withRows(cycle.clusters.slice(0, 1));
		fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
		await waitFor(() => expect(screen.queryByText(/Couldn't refresh/)).toBeNull());
	});

	it('names who changed the hold, never by their user ID', async () => {
		auth.value = {
			user: {
				id: 'usr-1',
				fabricRole: 'least_privileged',
				roles: { 'org-a': { organizationName: 'Acme', role: 'admin', permission: { super_user: true } } },
			},
			isLoading: false,
		};
		centralManager.on('get', '/UpgradeSchedule/', () => ({
			...schedule,
			track: 'conservative',
			hold: { on: true, by: 'usr-2', at: '2026-11-20T10:00:00.000Z' },
		}));
		centralManager.on('get', '/OrganizationRole/org-a', () => [
			{ roleName: 'admin', users: [{ id: 'usr-2', firstname: 'Taylor', lastname: 'Ng', email: 'taylor@example.com' }] },
		]);
		renderPage();

		expect(await screen.findByText(/Turned on by Taylor Ng/)).toBeTruthy();
		expect(screen.queryByText(/usr-2/)).toBeNull();
	});

	it("describes who changed the hold to a member who can't see the organization's members", async () => {
		centralManager.on('get', '/UpgradeSchedule/', () => ({
			...schedule,
			track: 'conservative',
			hold: { on: true, by: 'usr-2', at: '2026-11-20T10:00:00.000Z' },
		}));
		renderPage();

		expect(await screen.findByText('an organization admin or Harper staff')).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Copy the user ID' })).toBeTruthy();
		expect(screen.queryByText(/usr-2/)).toBeNull();
		expect(centralManager.requests.some((request) => request.path === '/OrganizationRole/org-a')).toBe(false);
	});
});
