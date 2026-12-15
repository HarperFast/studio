/** @vitest-environment jsdom */
import { schedule } from '@/integrations/api/cluster/scaleScheduleTestHelpers';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ReactNode } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@/config/apiClient', () => ({ apiClient: { get } }));
vi.mock('@/config/constants', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/config/constants')>()),
	scheduledScalingEnabled: true,
}));
vi.mock('@/lib/zonedTime', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/lib/zonedTime')>()),
	deviceTimeZone: () => 'UTC',
}));
vi.mock('@tanstack/react-router', () => ({
	Link: ({ to, children, className }: { to: string; children: ReactNode; className?: string }) => (
		<a href={to} className={className}>{children}</a>
	),
}));

import { ScheduledScalingAdminIndex } from './index';

beforeAll(() => {
	Object.assign(Element.prototype, {
		hasPointerCapture: () => false,
		setPointerCapture: () => {},
		releasePointerCapture: () => {},
		scrollIntoView: () => {},
	});
	window.PointerEvent = class extends MouseEvent {} as typeof PointerEvent;
});

const row = (
	clusterId: string,
	start: string,
	forecast: Record<string, unknown>,
	extra: Record<string, unknown> = {},
	overrides: Parameters<typeof schedule>[0] = {},
) => ({
	organizationId: clusterId === 'clu-c' ? 'org-2' : 'org-1',
	organizationName: clusterId === 'clu-c' ? 'Garden' : 'Shop',
	clusterId,
	clusterName: `${clusterId}-name`,
	schedule: schedule({ id: `sch-${clusterId}`, scaleUpStartsAt: start, ...overrides }),
	forecast: { checkedAt: '2027-02-09T10:00:00Z', ...forecast },
	...extra,
});

const rows = [
	row('clu-a', '2027-03-01T00:00:00Z', { outcome: 'fits' }, {
		lastFailure: { at: null, message: 'Instance ins-3 did not start.' },
	}, { status: 'failed', attention: { kind: 'failed', phase: 'scale-up', message: '' } }),
	row('clu-b', '2027-02-20T00:00:00Z', {
		outcome: 'adds-hosts',
		hostsByRegion: [{ regionId: 'us-low', region: 'US East', hosts: 2 }],
	}),
	row('clu-c', '2027-02-25T00:00:00Z', { outcome: 'fits', stale: true, checkedAt: null }),
	row('clu-d', '2027-02-15T00:00:00Z', { outcome: 'fits' }),
	row('clu-e', '2027-02-18T00:00:00Z', { outcome: 'fits' }, {}, {
		attention: { kind: 'needs-replan', phase: null, message: '' },
	}),
	row('clu-f', '2027-02-16T00:00:00Z', {
		outcome: 'adds-hosts',
		hostsByRegion: [{ regionId: 'us-low', region: 'US East', hosts: 1 }],
		problem: 'No allowed host type in US East.',
	}),
];

beforeEach(() => {
	get.mockResolvedValue({ data: rows });
});
afterEach(() => {
	cleanup();
	vi.resetAllMocks();
});

async function renderPage() {
	render(
		<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
			<ScheduledScalingAdminIndex />
		</QueryClientProvider>,
	);
	await screen.findByRole('table');
}

// A schedule's row; a last failure sits in a one-cell row of its own under it.
const clusterColumn = () =>
	screen.getAllByRole('row').slice(1).map((tableRow) => within(tableRow).getAllByRole('cell'))
		.filter((cells) => cells.length > 1).map((cells) => cells[1].textContent);

describe('the staff list', () => {
	it('opens on the schedules that need attention, earliest start first, and tells the kinds apart', async () => {
		await renderPage();
		expect(get).toHaveBeenCalledWith('/Admin/ScaleSchedule');
		expect(screen.getByRole('button', { name: 'Needs attention' }).getAttribute('aria-pressed')).toBe('true');
		expect(clusterColumn()).toEqual(['clu-f-nameclu-f', 'clu-e-nameclu-e', 'clu-c-nameclu-c', 'clu-a-nameclu-a']);
		expect(screen.getByText('Failed')).toBeTruthy();
		expect(screen.getByText('No allowed host type in US East.').className).toMatch(/bg-yellow/);
		expect(screen.getByText('Forecast unknown or stale').className).toMatch(/bg-yellow/);
		const failure = screen.getByText('Last failure: Instance ins-3 did not start.').closest('td')!;
		expect(failure.getAttribute('colspan')).toBe('10');
		expect(failure.textContent).toBe('clu-a-name: Last failure: Instance ins-3 did not start.');
		expect(within(failure.closest('tr')!.previousElementSibling as HTMLElement).getByText('clu-a-name')).toBeTruthy();
		expect(screen.getByText('Forecast unknown or stale')).toBeTruthy();
		expect(screen.getByText('Needs a re-plan')).toBeTruthy();
		expect(screen.queryByText('Will add hosts', { selector: 'span' })).toBeNull();
		expect(screen.getByRole('link', { name: 'clu-a-name' }).getAttribute('href')).toBe(
			'/org-1/clu-a/scheduled-scaling',
		);
	});

	it('lists the scale-ups that will add hosts on their own, with the count per region', async () => {
		await renderPage();
		await act(async () => {
			fireEvent.click(screen.getByRole('button', { name: 'Will add hosts' }));
		});
		expect(clusterColumn()).toEqual(['clu-b-nameclu-b']);
		const forecast = screen.getByText('Will add hosts', { selector: 'span' });
		expect(forecast.className).not.toMatch(/bg-yellow|border-yellow|bg-red/);
		expect(screen.getByText('US East: 2 hosts')).toBeTruthy();
	});

	it('says how many schedules it could not read, and lists the rest', async () => {
		get.mockResolvedValue({ data: [...rows, { id: 'flat', organizationId: 'org-1' }] });
		await renderPage();
		expect(screen.getByText("1 schedule couldn't be read and isn't listed.")).toBeTruthy();
		expect(clusterColumn()).toHaveLength(4);
	});

	it('still says so when no row could be read at all', async () => {
		get.mockResolvedValue({
			data: [{ id: 'flat-1', organizationId: 'org-1' }, { id: 'flat-2', organizationId: 'org-1' }],
		});
		render(
			<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
				<ScheduledScalingAdminIndex />
			</QueryClientProvider>,
		);
		expect(await screen.findByText("2 schedules couldn't be read and aren't listed.")).toBeTruthy();
		expect(screen.queryByText('No schedules need attention.')).toBeNull();
		expect(screen.queryByText('None of the schedules that could be read match.')).toBeNull();
	});

	it('lists every schedule on request', async () => {
		await renderPage();
		await act(async () => {
			fireEvent.click(screen.getByRole('button', { name: 'All schedules' }));
		});
		expect(clusterColumn()).toEqual([
			'clu-d-nameclu-d',
			'clu-f-nameclu-f',
			'clu-e-nameclu-e',
			'clu-b-nameclu-b',
			'clu-c-nameclu-c',
			'clu-a-nameclu-a',
		]);
	});

	it('filters by organization, named from the list itself', async () => {
		await renderPage();
		fireEvent.change(screen.getByRole('combobox', { name: 'Organization' }), { target: { value: 'Garden' } });
		await waitFor(() => expect(clusterColumn()).toEqual(['clu-c-nameclu-c']));
	});

	it('does not say no organization matches while some rows could not be read', async () => {
		get.mockResolvedValue({ data: [...rows, { id: 'flat', organizationId: 'org-9' }] });
		await renderPage();
		fireEvent.change(screen.getByRole('combobox', { name: 'Organization' }), { target: { value: 'Orchard' } });
		expect(await screen.findByText(/“Orchard” isn't among the organizations loaded/)).toBeTruthy();
		expect(screen.queryByText(/No organization matches/)).toBeNull();
	});

	it('takes the list away once a read is refused', async () => {
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		render(
			<QueryClientProvider client={client}>
				<ScheduledScalingAdminIndex />
			</QueryClientProvider>,
		);
		await screen.findByRole('table');
		get.mockRejectedValue(Object.assign(new Error('Forbidden'), { response: { status: 403 } }));
		await act(async () => {
			await client.refetchQueries({ queryKey: ['adminScaleSchedules'] }).catch(() => {});
			await new Promise((resolve) => setTimeout(resolve, 20));
		});
		expect(await screen.findByText("The schedules can't be read any more: Forbidden")).toBeTruthy();
		expect(screen.queryByRole('table')).toBeNull();
	});

	it('says when the list could not be read', async () => {
		get.mockReset();
		get.mockRejectedValue(new Error('offline'));
		render(
			<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
				<ScheduledScalingAdminIndex />
			</QueryClientProvider>,
		);
		expect(await screen.findByText("Couldn't load the schedules: offline", {}, { timeout: 3000 })).toBeTruthy();
	});

	it('keeps the last list when a refresh fails, and says so', async () => {
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		render(
			<QueryClientProvider client={client}>
				<ScheduledScalingAdminIndex />
			</QueryClientProvider>,
		);
		await screen.findByRole('table');
		get.mockRejectedValue(new Error('offline'));
		await act(async () => {
			await client.refetchQueries({ queryKey: ['adminScaleSchedules'] }).catch(() => {});
			await new Promise((resolve) => setTimeout(resolve, 1500));
		});
		expect(await screen.findByText(/showing what was last read/)).toBeTruthy();
		expect(screen.getByRole('table')).toBeTruthy();
	});
});
