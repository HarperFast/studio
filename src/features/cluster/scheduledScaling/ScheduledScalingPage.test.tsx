/** @vitest-environment jsdom */
import { Cluster } from '@/integrations/api/api.patch';
import { ScaleScheduleRead } from '@/integrations/api/cluster/scaleSchedule';
import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError, AxiosHeaders } from 'axios';
import { ReactNode } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { get, post, patch, del } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), del: vi.fn() }));
vi.mock('@/config/apiClient', () => ({ apiClient: { get, post, patch, delete: del, put: vi.fn() } }));
vi.mock('@/config/constants', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/config/constants')>()),
	scheduledScalingEnabled: true,
}));
vi.mock('@/lib/zonedTime', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/lib/zonedTime')>()),
	deviceTimeZone: () => 'America/New_York',
}));
vi.mock('@tanstack/react-router', () => ({
	Link: ({ to, children, className }: { to: string; children: ReactNode; className?: string }) => (
		<a href={to} className={className}>{children}</a>
	),
	Navigate: ({ to }: { to: string }) => <p>Sent to {to}</p>,
	useParams: () => ({ organizationId: 'org-1', clusterId: 'clu-1' }),
	useRouteContext: () => ({ organization: { id: 'org-1', clusters: [] } }),
}));
const permissions = vi.hoisted(() => ({ view: true, update: true }));
vi.mock('@/hooks/usePermissions', () => ({ useOrganizationClusterPermissions: () => permissions }));
vi.mock('@/features/cluster/components/ClusterContentWithSubNavMenu', () => ({
	ClusterContentWithSubNavMenu: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

import { getClusterInfoQueryOptions } from '@/features/cluster/queries/getClusterInfoQuery';
import { mutationErrorHandler } from '@/react-query/queryClient';
import { ScheduledScalingPage } from './ScheduledScalingPage';
import { billingRule, KEEP_CAPACITY_TEXT, SCHEDULED_SCALING_BILLING } from './scheduleText';
import { catalog, clusterPlans, organizationRegions, planTypes, schedule, scheduleRead } from './testFixtures';

const NOW = Date.parse('2027-02-10T12:00:00Z');
const SCHEDULE_URL = '/ClusterScaleSchedule/clu-1';

beforeAll(() => {
	Object.assign(Element.prototype, {
		hasPointerCapture: () => false,
		setPointerCapture: () => {},
		releasePointerCapture: () => {},
		scrollIntoView: () => {},
	});
	window.PointerEvent = class extends MouseEvent {} as typeof PointerEvent;
});

const api = {
	read: scheduleRead(null) as ScaleScheduleRead,
	cluster: {
		id: 'clu-1',
		name: 'Shop',
		organizationId: 'org-1',
		status: 'RUNNING',
		plans: clusterPlans,
		instances: [],
	} as Record<string, unknown>,
	scheduleFails: false,
};

let consoleError: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
	vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
	// Watched, not replaced: replacing it would take the render-phase update tripwire out of the chain.
	consoleError = vi.spyOn(console, 'error');
	api.read = scheduleRead(null);
	api.cluster = { ...api.cluster, plans: clusterPlans, status: 'RUNNING' };
	api.scheduleFails = false;
	permissions.view = true;
	permissions.update = true;
	get.mockImplementation(async (url: string) => {
		if (url === SCHEDULE_URL) {
			if (api.scheduleFails) { throw new AxiosError('offline', 'ERR_NETWORK'); }
			return { data: api.read };
		}
		if (url === '/Cluster/clu-1') { return { data: api.cluster }; }
		if (url === '/Plan/') { return { data: planTypes }; }
		if (url === '/Region/') { return { data: catalog }; }
		if (url.startsWith('/OrganizationRegion/')) { return { data: organizationRegions }; }
		throw new Error(`Unexpected GET ${url}`);
	});
});
afterEach(() => {
	cleanup();
	vi.useRealTimers();
	consoleError.mockRestore();
	vi.resetAllMocks();
});

/** The control plane takes the write: later reads return what it answered. */
function answers(read: ScaleScheduleRead) {
	return async () => {
		api.read = read;
		return { data: read };
	};
}

function axiosFailure(method: string, response?: { status: number; data: unknown }, code = 'ERR_BAD_REQUEST') {
	const config = { headers: new AxiosHeaders(), method, url: SCHEDULE_URL };
	return new AxiosError(
		'failed',
		response ? code : 'ECONNABORTED',
		config,
		undefined,
		response && { ...response, statusText: '', headers: {}, config },
	);
}

let queryClient: QueryClient;
async function renderPage() {
	queryClient = new QueryClient({
		mutationCache: new MutationCache({ onError: mutationErrorHandler }),
		defaultOptions: { queries: { retry: false } },
	});
	render(
		<QueryClientProvider client={queryClient}>
			<ScheduledScalingPage />
		</QueryClientProvider>,
	);
	await screen.findByRole('heading', { name: 'Scheduled scaling' });
	await waitFor(() => expect(document.querySelector('.animate-pulse')).toBeNull(), { timeout: 3000 });
}

/** Lets React Query deliver what a refetch read, which it does on a later tick. */
async function readAgain() {
	await act(async () => {
		await queryClient.refetchQueries({ queryKey: ['scaleSchedule', 'clu-1'] });
		await new Promise((resolve) => setTimeout(resolve, 20));
	});
}

async function click(element: Element) {
	await act(async () => {
		fireEvent.click(element);
	});
}

async function type(label: string, value: string) {
	const input = screen.getByLabelText(label);
	await act(async () => {
		fireEvent.change(input, { target: { value } });
		fireEvent.blur(input);
	});
}

async function pickTier(region: string, tier: string) {
	await click(screen.getByRole('combobox', { name: `Capacity after scale-up in ${region}` }));
	await click(screen.getByRole('option', { name: tier }));
}

const acknowledgement = () =>
	screen.getByRole<HTMLInputElement>('checkbox', { name: SCHEDULED_SCALING_BILLING.acknowledgement });

async function openCreateForm() {
	await renderPage();
	await click(await screen.findByRole('button', { name: 'Schedule a scale-up' }));
	await screen.findByRole('heading', { name: 'Schedule a scale-up' });
}

async function fillCreateForm() {
	await type('Capacity needed by', '2027-02-16T09:00');
	await click(screen.getByRole('radio', { name: 'Schedule a scale-down' }));
	await click(screen.getByRole('button', { name: '+2 days' }));
	await pickTier('US East', '4 instances 65ms, medium distribution');
	await click(acknowledgement());
}

const submit = (name = 'Schedule a scale-up') => click(screen.getByRole('button', { name }));

describe('the empty state', () => {
	it('says nothing is scheduled and offers one button', async () => {
		await renderPage();
		expect(screen.getByText('No scaling is scheduled.')).toBeTruthy();
		expect(screen.getAllByRole('button').map((button) => button.textContent)).toContain('Schedule a scale-up');
	});

	it('offers a viewer nothing to press', async () => {
		permissions.update = false;
		await renderPage();
		expect(screen.getByText('No scaling is scheduled.')).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Schedule a scale-up' })).toBeNull();
	});

	it('shows a failed read as a failure, never as no schedule', async () => {
		api.scheduleFails = true;
		await renderPage();
		expect(await screen.findByText("The scaling schedule couldn't be loaded")).toBeTruthy();
		expect(screen.queryByText('No scaling is scheduled.')).toBeNull();
	});

	it('sends anyone who cannot view the cluster to its overview', async () => {
		permissions.view = false;
		queryClient = new QueryClient();
		render(
			<QueryClientProvider client={queryClient}>
				<ScheduledScalingPage />
			</QueryClientProvider>,
		);
		expect(await screen.findByText('Sent to /org-1/clu-1')).toBeTruthy();
		expect(get).not.toHaveBeenCalledWith(SCHEDULE_URL);
	});
});

describe('scheduling a scale-up', () => {
	it('names the zone and shows when scaling and billing start, from the lead the limits give', async () => {
		api.read = { ...scheduleRead(null), limits: { minNoticeHours: 24, leadHours: 36, minScaleDownGapHours: 24 } };
		await openCreateForm();
		expect(screen.getByText('America/New_York')).toBeTruthy();
		await type('Capacity needed by', '2027-02-16T09:00');
		expect(
			screen.getByText(/Scaling and billing scheduled to start/, { selector: 'strong' }).parentElement?.textContent,
		).toBe(
			'Scaling and billing scheduled to start Sun, Feb 14, 2027, 9:00 PM (UTC−05:00), 36 hours before your target.',
		);
		await click(screen.getByRole('switch', { name: 'Show in UTC' }));
		expect(
			screen.getByText(/Scaling and billing scheduled to start/, { selector: 'strong' }).parentElement?.textContent,
		).toContain(
			'Mon, Feb 15, 2027, 2:00 AM (UTC+00:00)',
		);
		expect(screen.getByLabelText<HTMLInputElement>('Capacity needed by').value).toBe('2027-02-16T09:00');
	});

	it('reviews the plan and the billing rule, and sends UTC instants with the full region plans', async () => {
		await openCreateForm();
		await fillCreateForm();
		expect(screen.getByText('Earliest scale-down start is Wed, Feb 17, 2027, 9:00 AM (UTC−05:00)')).toBeTruthy();
		const review = screen.getByText('Capacity needed by', { selector: 'dt' }).closest('dl')!;
		expect(review.textContent).toContain('Scaling and billing scheduled to start');
		expect(review.textContent).toContain('Mon, Feb 15, 2027, 9:00 AM (UTC−05:00)');
		expect(review.textContent).toContain('Planned scale-down start');
		expect(review.textContent).toContain('Thu, Feb 18, 2027, 9:00 AM (UTC−05:00)');
		expect(review.textContent).toContain('US East: 2 → 4 → 2 instances');
		expect(review.textContent).toContain('$300.00/mo → $400.00/mo');
		expect(screen.getByText(billingRule(true))).toBeTruthy();

		post.mockImplementation(answers(scheduleRead()));
		await submit();
		expect(post).toHaveBeenCalledTimes(1);
		expect(post).toHaveBeenCalledWith(SCHEDULE_URL, {
			capacityNeededBy: '2027-02-16T14:00:00.000Z',
			scaleDownAt: '2027-02-18T14:00:00.000Z',
			regionPlans: [
				{ planId: 'plan-standard', regionId: 'us-lower' },
				{ planId: 'plan-standard', regionId: 'oreg-racks', quantity: 2 },
			],
			baseline: clusterPlans,
		});
		expect(await screen.findByRole('heading', { name: 'Scheduled' })).toBeTruthy();
	});

	it('sends no scale-down when the capacity is kept, and says what keeping costs', async () => {
		await openCreateForm();
		await type('Capacity needed by', '2027-02-16T09:00');
		await click(screen.getByRole('radio', { name: 'Keep the added capacity' }));
		expect(screen.getByText(KEEP_CAPACITY_TEXT)).toBeTruthy();
		await type('Units after scale-up in Racks', '3');
		await click(acknowledgement());
		post.mockImplementation(answers(scheduleRead()));
		await submit();
		expect(post).toHaveBeenCalledWith(SCHEDULE_URL, {
			capacityNeededBy: '2027-02-16T14:00:00.000Z',
			regionPlans: [
				{ planId: 'plan-standard', regionId: 'us-low' },
				{ planId: 'plan-standard', regionId: 'oreg-racks', quantity: 3 },
			],
			baseline: clusterPlans,
		});
	});

	it('names a catalog tier by its size, with the latency the cluster editor names it by underneath', async () => {
		await openCreateForm();
		const usEast = screen.getByRole('group', { name: 'US East' });
		expect(within(usEast).getByText('Current capacity').parentElement?.textContent).toBe(
			'Current capacity2 instances83ms, small distribution',
		);
		await pickTier('US East', '6 instances 52ms, large distribution');
		expect(screen.getByRole('combobox', { name: 'Capacity after scale-up in US East' }).textContent).toBe(
			'6 instances',
		);
	});

	it('requires the acknowledgement and moves focus to what needs fixing', async () => {
		await openCreateForm();
		await fillCreateForm();
		await click(acknowledgement());
		await submit();
		const summary = await screen.findByText(/need fixing|needs fixing/);
		expect(document.activeElement).toBe(summary.closest('[tabindex="-1"]'));
		expect(screen.getAllByText('Confirm that you understand how the scale-up is billed.').length).toBeGreaterThan(0);
		expect(post).not.toHaveBeenCalled();
	});

	it('unticks the acknowledgement when the timing or the capacity changes', async () => {
		await openCreateForm();
		await fillCreateForm();
		expect(acknowledgement().checked).toBe(true);
		await type('Capacity needed by', '2027-02-16T10:00');
		expect(acknowledgement().checked).toBe(false);
		await click(acknowledgement());
		await pickTier('US East', '6 instances 52ms, large distribution');
		expect(acknowledgement().checked).toBe(false);
	});

	it('sends one request however often the button is pressed', async () => {
		await openCreateForm();
		await fillCreateForm();
		post.mockReturnValue(new Promise(() => {}));
		const button = screen.getByRole('button', { name: 'Schedule a scale-up' });
		await act(async () => {
			fireEvent.click(button);
			fireEvent.click(button);
		});
		await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
		await click(screen.getByRole('button', { name: 'Saving…' }));
		expect(post).toHaveBeenCalledTimes(1);
	});

	it('keeps the draft when the cluster was resized after the review, and asks for a review of the new capacity', async () => {
		await openCreateForm();
		await fillCreateForm();
		const resized = [
			{ planId: 'plan-standard', regionId: 'eu-low' },
			{ planId: 'plan-standard', regionId: 'us-low' },
			{ planId: 'plan-standard', regionId: 'oreg-racks', quantity: 3 },
		];
		post.mockImplementationOnce(async () => {
			api.cluster = { ...api.cluster, plans: resized };
			throw axiosFailure('post', { status: 409, data: { code: 'capacity-changed' } });
		});
		await submit();
		expect(
			await screen.findByText(
				"The cluster's capacity changed since you opened this draft. Review the changes, then save again.",
			),
		).toBeTruthy();
		for (
			const change of ['Current capacity in Racks: 4 instances → 6 instances', 'Region added: EU West, 2 instances']
		) {
			expect(screen.getByText(change)).toBeTruthy();
		}
		// The person's choices stay; the region they didn't touch takes the new capacity, and the new one joins.
		expect(screen.getByLabelText<HTMLInputElement>('Capacity needed by').value).toBe('2027-02-16T09:00');
		expect(screen.getByRole('combobox', { name: 'Capacity after scale-up in US East' }).textContent).toContain(
			'4 instances',
		);
		expect(screen.getByLabelText<HTMLInputElement>('Units after scale-up in Racks').value).toBe('3');
		expect(screen.getByRole('group', { name: 'EU West' })).toBeTruthy();
		expect(acknowledgement().checked).toBe(false);

		await click(acknowledgement());
		post.mockImplementation(answers(scheduleRead()));
		await submit();
		expect(post).toHaveBeenCalledTimes(2);
		expect(post.mock.calls[1][1]).toMatchObject({
			regionPlans: [
				{ planId: 'plan-standard', regionId: 'eu-low' },
				{ planId: 'plan-standard', regionId: 'us-lower' },
				{ planId: 'plan-standard', regionId: 'oreg-racks', quantity: 3 },
			],
			baseline: resized,
		});
	});

	it('reviews a resize the check before sending finds, without sending', async () => {
		await openCreateForm();
		await fillCreateForm();
		api.cluster = {
			...api.cluster,
			plans: [clusterPlans[0], { planId: 'plan-standard', regionId: 'oreg-racks', quantity: 3 }],
		};
		await submit();
		expect(await screen.findByText('Current capacity in Racks: 4 instances → 6 instances')).toBeTruthy();
		expect(post).not.toHaveBeenCalled();
	});

	it('keeps the draft and says so when the resized cluster cannot be read again', async () => {
		await openCreateForm();
		await fillCreateForm();
		post.mockImplementationOnce(async () => {
			get.mockImplementation(async (url: string) => {
				if (url === '/Cluster/clu-1') { throw new AxiosError('offline', 'ERR_NETWORK'); }
				return { data: api.read };
			});
			throw axiosFailure('post', { status: 409, data: { code: 'capacity-changed' } });
		});
		await submit();
		expect(
			(await screen.findAllByText(
				/^The cluster's capacity changed since you reviewed it, and it couldn't be read again/,
			))
				.length,
		).toBeGreaterThan(0);
		expect(screen.getByLabelText<HTMLInputElement>('Capacity needed by').value).toBe('2027-02-16T09:00');
		expect(acknowledgement().checked).toBe(false);
		expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Schedule a scale-up' }).disabled).toBe(false);
	});

	it('holds the capacity time to the notice the limits give, checked again when sending', async () => {
		await openCreateForm();
		await fillCreateForm();
		api.read = { ...scheduleRead(null), limits: { minNoticeHours: 200, leadHours: 24, minScaleDownGapHours: 24 } };
		await submit();
		expect((await screen.findAllByText('Choose a time at least 200 hours from now.')).length).toBeGreaterThan(0);
		expect(post).not.toHaveBeenCalled();
	});
});

// New York springs forward at 2:00 AM on 2027-03-14 and falls back at 2:00 AM on 2027-11-07.
describe('daylight saving time', () => {
	it('rejects a wall time the clocks skip', async () => {
		await openCreateForm();
		await type('Capacity needed by', '2027-03-14T02:30');
		expect(
			await screen.findByText(
				"This time doesn't exist in America/New_York: the clocks go forward over it. Choose another time.",
			),
		).toBeTruthy();
	});

	it('asks which of a repeated wall time is meant, and sends the one picked', async () => {
		await openCreateForm();
		await type('Capacity needed by', '2027-11-07T01:30');
		expect(screen.getByRole('radio', { name: 'First 1:30 AM (UTC−04:00)' })).toBeTruthy();
		await click(screen.getByRole('radio', { name: 'Second 1:30 AM (UTC−05:00)' }));
		await click(screen.getByRole('radio', { name: 'Keep the added capacity' }));
		await pickTier('US East', '4 instances 65ms, medium distribution');
		await click(acknowledgement());
		await click(screen.getByRole('radio', { name: 'First 1:30 AM (UTC−04:00)' }));
		expect(acknowledgement().checked).toBe(false);
		await click(screen.getByRole('radio', { name: 'Second 1:30 AM (UTC−05:00)' }));
		await click(acknowledgement());
		post.mockImplementation(answers(scheduleRead()));
		await submit();
		expect(post.mock.calls[0][1]).toMatchObject({ capacityNeededBy: '2027-11-07T06:30:00.000Z' });
	});
});

describe('refusals', () => {
	it('shows a region that would shrink beside that region', async () => {
		await openCreateForm();
		await fillCreateForm();
		post.mockRejectedValue(
			axiosFailure('post', {
				status: 409,
				data: {
					code: 'region-shrinks',
					detail: { field: 'regionPlans', region: 'US East' },
					message: 'us-lower shrinks',
				},
			}),
		);
		await submit();
		const row = screen.getByRole('group', { name: 'US East' });
		expect(
			within(row).getByText(
				"A scale-up can't lower a region's capacity. Keep every region at least at its current capacity.",
			),
		).toBeTruthy();
		expect(screen.queryByText('us-lower shrinks')).toBeNull();
	});

	it('shows a refusal naming a region by id on that row only, when another region is labelled with that id', async () => {
		const reads = get.getMockImplementation()!;
		get.mockImplementation(async (url: string) =>
			url.startsWith('/OrganizationRegion/') ? { data: [{ ...organizationRegions[0], name: 'us-lower' }] } : reads(url)
		);
		await openCreateForm();
		await fillCreateForm();
		post.mockRejectedValue(
			axiosFailure('post', {
				status: 409,
				data: { code: 'region-shrinks', detail: { field: 'regionPlans', regionId: 'us-lower' } },
			}),
		);
		await submit();
		const shrinks = "A scale-up can't lower a region's capacity. Keep every region at least at its current capacity.";
		expect(within(screen.getByRole('group', { name: 'US East' })).getByText(shrinks)).toBeTruthy();
		expect(within(screen.getByRole('group', { name: 'us-lower' })).queryByText(shrinks)).toBeNull();
	});

	it('links a refusal of the capacity time to its input', async () => {
		await openCreateForm();
		await fillCreateForm();
		post.mockRejectedValue(
			axiosFailure('post', { status: 400, data: { code: 'notice-too-short', field: 'capacityNeededBy', bound: 30 } }),
		);
		await submit();
		const message = screen.getAllByText('Choose a time at least 30 hours from now.').find((element) => element.id)!;
		expect(screen.getByLabelText('Capacity needed by').getAttribute('aria-describedby')).toContain(message.id);
	});

	it('shows the control plane’s own sentence for a code it does not know', async () => {
		await openCreateForm();
		await fillCreateForm();
		post.mockRejectedValue(
			axiosFailure('post', { status: 400, data: { code: 'brand-new', message: 'Scheduling is paused this week.' } }),
		);
		await submit();
		expect(screen.getAllByText('Scheduling is paused this week.').length).toBeGreaterThan(0);
		expect(consoleError).not.toHaveBeenCalled();
	});
});

describe('a write that went unanswered', () => {
	it('reads the schedule again, and offers a retry only once that shows nothing changed', async () => {
		await openCreateForm();
		await fillCreateForm();
		post.mockRejectedValueOnce(axiosFailure('post'));
		await submit();
		expect(
			(await screen.findAllByText(
				"The control plane didn't confirm the save, and the schedule hasn't changed. Try again.",
			))
				.length,
		).toBeGreaterThan(0);
		post.mockImplementationOnce(answers(scheduleRead()));
		await submit('Try again');
		expect(post).toHaveBeenCalledTimes(2);
		expect(await screen.findByRole('heading', { name: 'Scheduled' })).toBeTruthy();
	});

	it('takes the write as saved when the schedule read back holds exactly what it sent', async () => {
		await openCreateForm();
		await fillCreateForm();
		post.mockImplementationOnce(async () => {
			api.read = scheduleRead({
				capacityNeededBy: '2027-02-16T14:00:00Z',
				scaleDownAt: '2027-02-18T14:00:00Z',
				regionPlans: [
					{ planId: 'plan-standard', regionId: 'us-lower' },
					{ planId: 'plan-standard', regionId: 'oreg-racks', quantity: 2 },
				],
			});
			throw axiosFailure('post');
		});
		await submit();
		expect(await screen.findByRole('heading', { name: 'Scheduled' })).toBeTruthy();
		expect(post).toHaveBeenCalledTimes(1);
	});
});

describe('a new schedule after a finished one', () => {
	it('never takes the finished schedule for the new one when the create goes unanswered', async () => {
		api.read = scheduleRead({
			status: 'cancelled',
			cancelledAt: '2027-02-09T00:00:00.000Z',
			capacityNeededBy: '2027-02-16T14:00:00.000Z',
			scaleDownAt: '2027-02-18T14:00:00.000Z',
		});
		await renderPage();
		await click(screen.getByRole('button', { name: 'Schedule a scale-up' }));
		await fillCreateForm();
		post.mockRejectedValueOnce(axiosFailure('post'));
		await submit();
		expect(
			(await screen.findAllByText(
				"The control plane didn't confirm the save, and the schedule hasn't changed. Try again.",
			))
				.length,
		).toBeGreaterThan(0);
		expect(screen.getByRole('heading', { name: 'Schedule a scale-up' })).toBeTruthy();
	});
});

describe('editing', () => {
	it('sends the change with the revision read', async () => {
		api.read = scheduleRead();
		await renderPage();
		await click(screen.getByRole('button', { name: 'Edit schedule' }));
		expect(screen.getByLabelText<HTMLInputElement>('Capacity needed by').value).toBe('2027-02-16T09:00');
		await type('Capacity needed by', '2027-02-16T11:00');
		await click(acknowledgement());
		patch.mockImplementation(answers(scheduleRead({ revision: 8 })));
		await submit('Save schedule');
		expect(patch).toHaveBeenCalledWith(SCHEDULE_URL, {
			revision: 7,
			capacityNeededBy: '2027-02-16T16:00:00.000Z',
			scaleDownAt: '2027-02-18T14:00:00.000Z',
			regionPlans: [
				{ planId: 'plan-standard', regionId: 'us-lower' },
				{ planId: 'plan-standard', regionId: 'oreg-racks', quantity: 2 },
			],
		});
	});

	it('keeps the draft through a stale revision, shows what changed, and asks for a review', async () => {
		api.read = scheduleRead();
		await renderPage();
		await click(screen.getByRole('button', { name: 'Edit schedule' }));
		await type('Capacity needed by', '2027-02-16T11:00');
		await click(acknowledgement());
		patch.mockImplementationOnce(async () => {
			api.read = scheduleRead({ revision: 8, scaleDownAt: '2027-02-19T14:00:00.000Z' });
			throw axiosFailure('patch', { status: 409, data: { code: 'stale-revision' } });
		});
		await submit('Save schedule');
		expect(
			await screen.findByText('This schedule changed since you opened it. Review the changes, then save again.'),
		).toBeTruthy();
		expect(screen.getByText(/Planned scale-down start: Thu, Feb 18, 2027/)).toBeTruthy();
		expect(screen.getByLabelText<HTMLInputElement>('Capacity needed by').value).toBe('2027-02-16T11:00');
		expect(screen.getByLabelText<HTMLInputElement>('Start scaling down at').value).toBe('2027-02-19T09:00');
		expect(acknowledgement().checked).toBe(false);

		await click(acknowledgement());
		patch.mockImplementationOnce(answers(scheduleRead({ revision: 9 })));
		await submit('Save schedule');
		expect(patch.mock.calls[1][1]).toMatchObject({
			revision: 8,
			capacityNeededBy: '2027-02-16T16:00:00.000Z',
			scaleDownAt: '2027-02-19T14:00:00.000Z',
		});
	});

	it('never takes an unanswered edit as saved while the schedule is still at the revision it was sent against', async () => {
		api.read = scheduleRead();
		await renderPage();
		await click(screen.getByRole('button', { name: 'Edit schedule' }));
		await click(acknowledgement());
		patch.mockRejectedValueOnce(axiosFailure('patch'));
		await submit('Save schedule');
		expect(
			(await screen.findAllByText(
				"The control plane didn't confirm the save, and the schedule hasn't changed. Try again.",
			))
				.length,
		).toBeGreaterThan(0);
		expect(screen.getByRole('heading', { name: 'Edit schedule' })).toBeTruthy();
	});

	it('asks for the acknowledgement again when the billing start moved before sending', async () => {
		api.read = scheduleRead();
		await renderPage();
		await click(screen.getByRole('button', { name: 'Edit schedule' }));
		await click(acknowledgement());
		api.read = { ...scheduleRead(), limits: { minNoticeHours: 24, leadHours: 36, minScaleDownGapHours: 24 } };
		await submit('Save schedule');
		expect(
			(await screen.findAllByText(
				'When scaling and billing start has changed since you checked it. Check it, then confirm again.',
			)).length,
		).toBeGreaterThan(0);
		expect(acknowledgement().checked).toBe(false);
		expect(patch).not.toHaveBeenCalled();
	});

	it('counts the quick picks from a saved time with seconds, landing on the occurrence they really are', async () => {
		api.read = scheduleRead({ capacityNeededBy: '2027-11-06T05:30:30.000Z', scaleDownAt: '2027-11-09T05:30:00.000Z' });
		await renderPage();
		await click(screen.getByRole('button', { name: 'Edit schedule' }));
		await click(screen.getByRole('button', { name: '+1 day' }));
		expect(screen.getByLabelText<HTMLInputElement>('Start scaling down at').value).toBe('2027-11-07T01:31');
		expect(screen.getByRole('radio', { name: 'First 1:31 AM (UTC\u221204:00)' }).getAttribute('aria-checked')).toBe(
			'true',
		);
	});

	it('names what both people changed when a stale revision comes back', async () => {
		api.read = scheduleRead();
		await renderPage();
		await click(screen.getByRole('button', { name: 'Edit schedule' }));
		await type('Capacity needed by', '2027-02-16T11:00');
		await click(acknowledgement());
		patch.mockImplementationOnce(async () => {
			api.read = scheduleRead({ revision: 8, capacityNeededBy: '2027-02-16T15:00:00.000Z' });
			throw axiosFailure('patch', { status: 409, data: { code: 'stale-revision' } });
		});
		await submit('Save schedule');
		expect(
			await screen.findByText(
				'You both changed the capacity time. Your version is kept: check it against the change above.',
			),
		).toBeTruthy();
		expect(screen.getByLabelText<HTMLInputElement>('Capacity needed by').value).toBe('2027-02-16T11:00');
	});

	it('reviews capacity that changed while the draft was open, keeping the draft, before saving over it', async () => {
		api.read = scheduleRead();
		await renderPage();
		await click(screen.getByRole('button', { name: 'Edit schedule' }));
		await type('Capacity needed by', '2027-02-16T11:00');
		await click(acknowledgement());
		api.cluster = {
			...api.cluster,
			plans: [clusterPlans[0], { planId: 'plan-standard', regionId: 'oreg-racks', quantity: 3 }],
		};
		await submit('Save schedule');
		expect(
			await screen.findByText(
				"The cluster's capacity changed since you opened this draft. Review the changes, then save again.",
			),
		).toBeTruthy();
		expect(screen.getByText('Current capacity in Racks: 4 instances → 6 instances')).toBeTruthy();
		expect(screen.getByLabelText<HTMLInputElement>('Capacity needed by').value).toBe('2027-02-16T11:00');
		expect(acknowledgement().checked).toBe(false);
		expect(patch).not.toHaveBeenCalled();
		expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save schedule' }).disabled).toBe(false);
		// The page's cluster follows, so a new draft opens on the capacity the check saw.
		await waitFor(() =>
			expect(queryClient.getQueryData<Cluster>(getClusterInfoQueryOptions('clu-1').queryKey)?.plans).toEqual(
				api.cluster.plans,
			)
		);
	});

	it('reviews a moved schedule and a resized cluster found by one check together', async () => {
		api.read = scheduleRead();
		await renderPage();
		await click(screen.getByRole('button', { name: 'Edit schedule' }));
		await click(acknowledgement());
		api.read = scheduleRead({ revision: 8, scaleDownAt: '2027-02-19T14:00:00.000Z' });
		api.cluster = {
			...api.cluster,
			plans: [clusterPlans[0], { planId: 'plan-standard', regionId: 'oreg-racks', quantity: 3 }],
		};
		await submit('Save schedule');
		expect(
			await screen.findByText('This schedule changed since you opened it. Review the changes, then save again.'),
		).toBeTruthy();
		expect(screen.getByText(/^Planned scale-down start: /)).toBeTruthy();
		expect(screen.getByText('Current capacity in Racks: 4 instances → 6 instances')).toBeTruthy();
		expect(patch).not.toHaveBeenCalled();
	});

	it('ends a draft when the cluster now runs a region it cannot show', async () => {
		api.read = scheduleRead();
		await renderPage();
		await click(screen.getByRole('button', { name: 'Edit schedule' }));
		api.cluster = { ...api.cluster, plans: [...clusterPlans, { planId: 'plan-standard', regionId: 'gone' }] };
		await click(acknowledgement());
		await submit('Save schedule');
		expect(await screen.findByText(/now runs in a region this page can't show/)).toBeTruthy();
		expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save schedule' }).disabled).toBe(true);
		expect(patch).not.toHaveBeenCalled();
	});

	it('does not open an edit over a planned region it cannot show', async () => {
		api.read = scheduleRead({
			regionPlans: [...schedule().regionPlans, { planId: 'plan-standard', regionId: 'gone' }],
		});
		await renderPage();
		await click(screen.getByRole('button', { name: 'Edit schedule' }));
		expect(screen.getByText(/plans capacity in a region this page can't show \(gone\)/)).toBeTruthy();
		expect(screen.queryByRole('heading', { name: 'Edit schedule' })).toBeNull();
	});

	it('re-plans from the cluster’s capacity now, showing the saved and the new return sizes', async () => {
		api.read = scheduleRead({ attention: { kind: 'needs-replan', phase: null, message: '' } });
		api.cluster = {
			...api.cluster,
			plans: [clusterPlans[0], { planId: 'plan-standard', regionId: 'oreg-racks', quantity: 3 }],
		};
		await renderPage();
		expect(
			screen.getByText(
				'Capacity changed after this schedule was saved. Re-plan before Mon, Feb 15, 2027, 9:00 AM (UTC−05:00) or the scale-up will fail.',
			),
		).toBeTruthy();
		await click(screen.getByRole('button', { name: 'Re-plan scale-up' }));
		expect(screen.getByRole('heading', { name: 'Re-plan scale-up' })).toBeTruthy();
		expect(within(screen.getByRole('group', { name: 'Racks' })).getByText('4 → 6 instances')).toBeTruthy();
		await click(acknowledgement());
		patch.mockImplementation(answers(scheduleRead({ revision: 8 })));
		await submit('Save new plan');
		expect(patch.mock.calls[0][1]).toMatchObject({
			revision: 7,
			regionPlans: [
				{ planId: 'plan-standard', regionId: 'us-lower' },
				{ planId: 'plan-standard', regionId: 'oreg-racks', quantity: 3 },
			],
		});
	});
});

describe('the schedule view', () => {
	it.each<[string, string]>([
		['scheduled', 'Scheduled'],
		['scale-up-due', 'Waiting to start'],
		['scaling-up', 'Scaling up'],
		['scaled-up', 'Scaled up'],
		['scale-down-due', 'Waiting to scale down'],
		['scaling-down', 'Scaling down'],
		['done', 'Finished'],
		['cancelled', 'Cancelled'],
		['failed', 'Needs attention'],
	])('heads a %s schedule "%s"', async (status, header) => {
		api.read = scheduleRead({ status });
		await renderPage();
		expect(screen.getByRole('heading', { level: 2 }).textContent).toBe(header);
	});

	it('shows the planned and the actual times of all five rows', async () => {
		api.read = scheduleRead({
			status: 'scaled-up',
			scaleUpStartsAt: '2027-02-08T14:00:00.000Z',
			capacityNeededBy: '2027-02-09T14:00:00.000Z',
			scaleUpAppliedAt: '2027-02-08T15:30:00.000Z',
			scaleDownAt: '2027-02-12T14:00:00.000Z',
		});
		await renderPage();
		const rows = Object.fromEntries(
			screen.getAllByRole('term').map((term) => [term.textContent, term.nextElementSibling?.textContent]),
		);
		expect(rows).toMatchObject({
			'Capacity needed by': 'Tue, Feb 9, 2027, 9:00 AM (UTC−05:00) · 22 hours ago',
			'Planned scale-up start': 'Mon, Feb 8, 2027, 9:00 AM (UTC−05:00) · 2 days ago',
			'Scale-up applied': 'Mon, Feb 8, 2027, 10:30 AM (UTC−05:00) · 2 days ago',
			'Planned scale-down start': 'Fri, Feb 12, 2027, 9:00 AM (UTC−05:00) · In 2 days',
			'Scale-down applied': 'Not yet',
		});
	});

	it('shows a failure the control plane reports, and nothing for a kind it does not know', async () => {
		api.read = scheduleRead({ attention: { kind: 'brand-new', phase: null, message: 'Something new.' } });
		await renderPage();
		expect(screen.queryByRole('alert')).toBeNull();
		expect(screen.queryByText('Something new.')).toBeNull();
		cleanup();

		api.read = scheduleRead({
			status: 'failed',
			attention: { kind: 'failed', phase: 'scale-down', message: 'An instance did not stop.' },
		});
		await renderPage();
		expect(screen.getByText('Scale-down failed.')).toBeTruthy();
		expect(screen.getByText('An instance did not stop.')).toBeTruthy();
		expect(screen.getByRole('link', { name: 'View instances' }).getAttribute('href')).toBe('/org-1/clu-1/instances');
	});

	it('says when the added capacity was needed by, and what the scale-up is doing, until it is applied', async () => {
		const late = { capacityNeededBy: '2027-02-10T11:00:00.000Z' };
		const missed = "The added capacity wasn't in place by Wed, Feb 10, 2027, 6:00 AM (UTC−05:00).";
		api.read = scheduleRead({ ...late, status: 'scale-up-due' });
		await renderPage();
		expect(screen.getByText(`${missed} The scale-up hasn't started yet.`)).toBeTruthy();
		expect(screen.queryByText(/ready-by/i)).toBeNull();
		cleanup();

		api.read = scheduleRead({ ...late, status: 'scaling-up' });
		await renderPage();
		expect(screen.getByText(`${missed} The scale-up is still running.`)).toBeTruthy();
		cleanup();

		api.read = scheduleRead({ ...late, status: 'scaled-up', scaleUpAppliedAt: '2027-02-10T11:30:00.000Z' });
		await renderPage();
		expect(screen.queryByText(/wasn't in place/)).toBeNull();
		cleanup();

		api.read = scheduleRead({ status: 'scale-up-due' });
		await renderPage();
		expect(screen.queryByText(/wasn't in place/)).toBeNull();
	});

	it('never puts a time something happened at in the future, when the device clock runs behind', async () => {
		api.read = scheduleRead({ status: 'scaled-up', scaleUpAppliedAt: '2027-02-10T12:03:00.000Z' });
		await renderPage();
		const applied = screen.getByText('Scale-up applied').nextElementSibling!;
		expect(applied.textContent).toContain('· This minute');
		expect(screen.queryByText(/In 3 minutes/)).toBeNull();
	});

	it('offers the buttons the read allows, and says why where it gives a reason', async () => {
		const base = schedule();
		api.read = scheduleRead({
			actions: {
				...base.actions,
				changeScaleDown: { allowed: false, reason: 'The scale-down has already started.' },
				removeScaleDown: { allowed: false, reason: null },
			},
		});
		await renderPage();
		const buttons = screen.getAllByRole('button').map((button) => button.textContent);
		expect(buttons).toContain('Edit schedule');
		expect(buttons).toContain('Cancel schedule');
		expect(buttons).not.toContain('Change scale-down');
		expect(buttons).not.toContain('Remove scale-down');
		expect(buttons).not.toContain('Schedule a scale-down');
		expect(screen.getByText('The scale-down has already started.')).toBeTruthy();
	});

	it('shows a viewer the schedule without a single control', async () => {
		permissions.update = false;
		api.read = scheduleRead({ attention: { kind: 'needs-replan', phase: null, message: '' } });
		await renderPage();
		expect(screen.getByRole('heading', { name: 'Scheduled' })).toBeTruthy();
		expect(screen.queryByRole('button', { name: /schedule|scale-down|Re-plan/i })).toBeNull();
	});

	it('cancels with the revision read, from a dialog of its own', async () => {
		api.read = scheduleRead();
		await renderPage();
		await click(screen.getByRole('button', { name: 'Cancel schedule' }));
		const dialog = screen.getByRole('alertdialog', { name: 'Cancel this scaling schedule?' });
		expect(dialog.getAttribute('aria-describedby')).toBeTruthy();
		expect(within(dialog).getByText('Nothing has changed yet. The cluster stays at its current capacity.'))
			.toBeTruthy();
		expect(within(dialog).getByRole('button', { name: 'Keep schedule' })).toBeTruthy();
		del.mockImplementation(answers(scheduleRead({ revision: 8, status: 'cancelled' })));
		await click(within(dialog).getByRole('button', { name: 'Cancel schedule' }));
		expect(del).toHaveBeenCalledWith(SCHEDULE_URL, { params: { revision: 7 } });
		expect(await screen.findByRole('heading', { name: 'Cancelled' })).toBeTruthy();
	});

	it('says the added capacity stays when cancelling after the scale-up is applied, by whether a scale-down is set', async () => {
		const applied = {
			status: 'scaled-up',
			scaleUpAppliedAt: '2027-02-10T11:30:00.000Z',
		} as const;
		const description = () => {
			const dialog = screen.getByRole('alertdialog', { name: 'Cancel this scaling schedule?' });
			return document.getElementById(dialog.getAttribute('aria-describedby')!)?.textContent;
		};
		api.read = scheduleRead(applied);
		await renderPage();
		await click(screen.getByRole('button', { name: 'Cancel schedule' }));
		expect(description()).toBe(
			"The added capacity stays in place. The scheduled scale-down won't run, so scale down from the Scaling page "
				+ 'when you no longer need it.',
		);
		cleanup();

		api.read = scheduleRead({ ...applied, scaleDownAt: null });
		await renderPage();
		await click(screen.getByRole('button', { name: 'Cancel schedule' }));
		expect(description()).toBe(
			'The added capacity stays in place. Scale down from the Scaling page when you no longer need it.',
		);
	});

	it('keeps the cancel dialog open with the reason when the control plane refuses', async () => {
		api.read = scheduleRead();
		await renderPage();
		await click(screen.getByRole('button', { name: 'Cancel schedule' }));
		del.mockRejectedValue(axiosFailure('delete', { status: 409, data: { code: 'cluster-busy' } }));
		await click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel schedule' }));
		expect(
			within(screen.getByRole('alertdialog')).getByText(
				'This cluster is busy with another change. Try again once it finishes.',
			),
		).toBeTruthy();
	});

	it('acts on the schedule a confirmation showed, not one a later read brought', async () => {
		api.read = scheduleRead();
		await renderPage();
		await click(screen.getByRole('button', { name: 'Cancel schedule' }));
		api.read = scheduleRead({ revision: 8, scaleDownAt: '2027-02-20T14:00:00.000Z' });
		await readAgain();
		const dialog = screen.getByRole('alertdialog');
		await click(within(dialog).getByRole('button', { name: 'Cancel schedule' }));
		expect(del).not.toHaveBeenCalled();
		expect(
			within(dialog).getByText('This schedule changed while this was open. Check the changes, then try again.'),
		).toBeTruthy();
		expect(within(dialog).getByText(/Planned scale-down start: .* → Sat, Feb 20, 2027/)).toBeTruthy();
		del.mockImplementation(answers(scheduleRead({ revision: 9, status: 'cancelled' })));
		await click(within(dialog).getByRole('button', { name: 'Cancel schedule' }));
		expect(del).toHaveBeenCalledWith(SCHEDULE_URL, { params: { revision: 8 } });
	});

	it('stops a confirmation once the schedule it showed has been replaced, even under the same id', async () => {
		api.read = scheduleRead();
		await renderPage();
		await click(screen.getByRole('button', { name: 'Cancel schedule' }));
		api.read = scheduleRead({ revision: 8, createdAt: '2027-02-10T11:00:00.000Z' });
		await readAgain();
		const dialog = screen.getByRole('alertdialog');
		await click(within(dialog).getByRole('button', { name: 'Cancel schedule' }));
		expect(del).not.toHaveBeenCalled();
		expect(within(dialog).getByText(/This schedule was replaced while this was open/)).toBeTruthy();
		expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Cancel schedule' }).disabled).toBe(true);
	});

	it('sends the exact instant a quick pick named, even when its minute matches the saved scale-down', async () => {
		api.read = scheduleRead({ capacityNeededBy: '2027-02-16T14:00:00.000Z', scaleDownAt: '2027-02-17T14:00:30.000Z' });
		await renderPage();
		await click(screen.getByRole('button', { name: 'Change scale-down' }));
		await click(screen.getByRole('button', { name: '+1 day' }));
		patch.mockImplementation(answers(scheduleRead({ revision: 8 })));
		await click(screen.getByRole('button', { name: 'Save scale-down' }));
		expect(patch).toHaveBeenCalledWith(SCHEDULE_URL, { revision: 7, scaleDownAt: '2027-02-17T14:00:00.000Z' });
	});

	it('moves the scale-down to the time its field shows, even after someone else moved it', async () => {
		api.read = scheduleRead();
		await renderPage();
		await click(screen.getByRole('button', { name: 'Change scale-down' }));
		api.read = scheduleRead({ revision: 8, scaleDownAt: '2027-02-20T14:00:00.000Z' });
		await readAgain();
		await click(screen.getByRole('button', { name: 'Save scale-down' }));
		expect(patch).not.toHaveBeenCalled();
		expect(screen.getByText('This schedule changed while this was open. Check the changes, then try again.'))
			.toBeTruthy();
		patch.mockImplementation(answers(scheduleRead({ revision: 9 })));
		await click(screen.getByRole('button', { name: 'Save scale-down' }));
		expect(patch).toHaveBeenCalledWith(SCHEDULE_URL, { revision: 8, scaleDownAt: '2027-02-18T14:00:00.000Z' });
	});

	it('picks the occurrence a quick pick really lands on, from a saved time with seconds', async () => {
		// New York falls back at 2:00 AM on 2027-11-07; a day after 1:30:30 AM EDT is the first 1:31 AM.
		api.read = scheduleRead({ capacityNeededBy: '2027-11-06T05:30:30.000Z', scaleDownAt: '2027-11-09T05:30:00.000Z' });
		await renderPage();
		await click(screen.getByRole('button', { name: 'Change scale-down' }));
		await click(screen.getByRole('button', { name: '+1 day' }));
		expect(
			screen.getByRole<HTMLButtonElement>('radio', { name: 'First 1:31 AM (UTC\u221204:00)' }).getAttribute(
				'aria-checked',
			),
		)
			.toBe('true');
		patch.mockImplementation(answers(scheduleRead({ revision: 8 })));
		await click(screen.getByRole('button', { name: 'Save scale-down' }));
		expect(patch).toHaveBeenCalledWith(SCHEDULE_URL, { revision: 7, scaleDownAt: '2027-11-07T05:31:00.000Z' });
	});

	it('takes the schedule away once a read is refused', async () => {
		api.read = scheduleRead();
		await renderPage();
		get.mockImplementation(async (url: string) => {
			if (url === SCHEDULE_URL) {
				throw axiosFailure('get', { status: 403, data: { error: 'Forbidden' } });
			}
			return { data: api.cluster };
		});
		await readAgain();
		expect(await screen.findByText("This cluster's schedule can't be read any more.")).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Cancel schedule' })).toBeNull();
	});

	it('moves the scale-down', async () => {
		api.read = scheduleRead();
		await renderPage();
		await click(screen.getByRole('button', { name: 'Change scale-down' }));
		await type('Start scaling down at', '2027-02-19T09:00');
		patch.mockImplementation(answers(scheduleRead({ revision: 8, scaleDownAt: '2027-02-19T14:00:00.000Z' })));
		await click(screen.getByRole('button', { name: 'Save scale-down' }));
		expect(patch).toHaveBeenCalledWith(SCHEDULE_URL, { revision: 7, scaleDownAt: '2027-02-19T14:00:00.000Z' });
	});

	it('adds a scale-down from a quick pick, counted in elapsed hours', async () => {
		const base = schedule();
		api.read = scheduleRead({
			scaleDownAt: null,
			actions: {
				...base.actions,
				changeScaleDown: { allowed: false, reason: null },
				removeScaleDown: { allowed: false, reason: null },
				scheduleScaleDown: { allowed: true, reason: null },
			},
		});
		await renderPage();
		await click(screen.getByRole('button', { name: 'Schedule a scale-down' }));
		await click(screen.getByRole('button', { name: '+1 week' }));
		patch.mockImplementation(answers(scheduleRead({ revision: 8 })));
		await click(screen.getByRole('button', { name: 'Save scale-down' }));
		expect(patch).toHaveBeenCalledWith(SCHEDULE_URL, { revision: 7, scaleDownAt: '2027-02-23T14:00:00.000Z' });
	});

	it('removes the scale-down after saying the capacity stays billed', async () => {
		api.read = scheduleRead();
		await renderPage();
		await click(screen.getByRole('button', { name: 'Remove scale-down' }));
		const dialog = screen.getByRole('alertdialog', { name: 'Remove the scale-down?' });
		expect(within(dialog).getByText(KEEP_CAPACITY_TEXT)).toBeTruthy();
		patch.mockImplementation(answers(scheduleRead({ revision: 8, scaleDownAt: null })));
		await click(within(dialog).getByRole('button', { name: 'Remove scale-down' }));
		expect(patch).toHaveBeenCalledWith(SCHEDULE_URL, { revision: 7, scaleDownAt: null });
	});

	it('says removing the scale-down once the scale-up is in place ends the schedule at the size it has', async () => {
		vi.setSystemTime(Date.parse('2027-02-16T15:00:00Z'));
		const refused = { allowed: false, reason: null };
		api.read = scheduleRead({
			status: 'scaled-up',
			scaleUpAppliedAt: '2027-02-15T14:20:00.000Z',
			actions: {
				edit: refused,
				cancel: refused,
				changeScaleDown: { allowed: true, reason: null },
				removeScaleDown: { allowed: true, reason: null },
				scheduleScaleDown: refused,
			},
		});
		await renderPage();
		expect(screen.queryByRole('button', { name: 'Cancel schedule' })).toBeNull();
		expect(screen.getByRole('button', { name: 'Change scale-down' })).toBeTruthy();
		await click(screen.getByRole('button', { name: 'Remove scale-down' }));
		const dialog = screen.getByRole('alertdialog', { name: 'Remove the scale-down?' });
		expect(within(dialog).getByText('The cluster keeps its current size, and the schedule ends.')).toBeTruthy();
	});

	it('keeps the last details when a refresh fails, and says from when', async () => {
		api.read = scheduleRead();
		await renderPage();
		api.scheduleFails = true;
		await readAgain();
		expect(
			await screen.findByText("Couldn't refresh. Showing details from Wed, Feb 10, 2027, 7:00 AM (UTC−05:00)."),
		).toBeTruthy();
		expect(screen.getByRole('heading', { name: 'Scheduled' })).toBeTruthy();
	});

	it('announces a new status, and nothing for a read that brings none', async () => {
		api.read = scheduleRead();
		await renderPage();
		const announcer = document.querySelector('[aria-live="polite"]')!;
		expect(announcer.textContent).toBe('');
		await readAgain();
		expect(announcer.textContent).toBe('');
		api.read = scheduleRead({ status: 'scaling-up' });
		await readAgain();
		expect(announcer.textContent).toBe('Scheduled scaling: Scaling up');
	});

	it('never resets a draft when the schedule is read again', async () => {
		api.read = scheduleRead();
		await renderPage();
		await click(screen.getByRole('button', { name: 'Edit schedule' }));
		await type('Capacity needed by', '2027-02-16T11:00');
		api.read = scheduleRead({ revision: 8, capacityNeededBy: '2027-02-17T14:00:00.000Z' });
		await readAgain();
		expect(screen.getByLabelText<HTMLInputElement>('Capacity needed by').value).toBe('2027-02-16T11:00');
	});
});
