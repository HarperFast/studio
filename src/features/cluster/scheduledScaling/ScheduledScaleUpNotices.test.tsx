/** @vitest-environment jsdom */
import { Cluster } from '@/integrations/api/api.patch';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { AxiosError, AxiosHeaders } from 'axios';
import { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@/config/apiClient', () => ({ apiClient: { get } }));
const flag = vi.hoisted(() => ({ on: true }));
vi.mock('@/config/constants', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/config/constants')>()),
	get scheduledScalingEnabled() {
		return flag.on;
	},
}));
vi.mock('@/lib/zonedTime', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/lib/zonedTime')>()),
	deviceTimeZone: () => 'America/New_York',
}));
vi.mock('@tanstack/react-router', () => ({
	Link: ({ to, children, className }: { to: string; children: ReactNode; className?: string }) => (
		<a href={to} className={className}>{children}</a>
	),
}));

import {
	isScheduleSizeLockRefusal,
	ScaleUpScheduledChip,
	ScheduleSizeLockNotice,
	useScheduleSizeLock,
} from './ScheduledScaleUpNotices';
import { SIZE_LOCK_TEXT } from './scheduleText';
import { scheduleRead } from './testFixtures';

const cluster = {
	id: 'clu-1',
	organizationId: 'org-1',
	status: 'RUNNING',
	plans: [{ planId: 'plan-standard', regionId: 'us-low' }],
} as Cluster;

beforeEach(() => {
	flag.on = true;
	get.mockResolvedValue({ data: scheduleRead() });
});
afterEach(() => {
	cleanup();
	vi.resetAllMocks();
});

function renderWith(children: ReactNode) {
	return render(<QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>);
}

describe('ScaleUpScheduledChip', () => {
	it('links a waiting scale-up to its page, dated when scaling starts', async () => {
		renderWith(<ScaleUpScheduledChip cluster={cluster} />);
		const chip = await screen.findByRole('link', { name: 'Scale-up scheduled · Feb 15, 2027' });
		expect(chip.getAttribute('href')).toBe('/org-1/clu-1/scheduled-scaling');
	});

	it.each(['scaling-up', 'scaled-up', 'done', 'cancelled'])('shows nothing once the schedule is %s', async (status) => {
		get.mockResolvedValue({ data: scheduleRead({ status }) });
		renderWith(<ScaleUpScheduledChip cluster={cluster} />);
		await vi.waitFor(() => expect(get).toHaveBeenCalled());
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(screen.queryByRole('link')).toBeNull();
	});

	it('never reads a schedule for a self-hosted cluster', async () => {
		renderWith(<ScaleUpScheduledChip cluster={{ ...cluster, plans: [{ planId: 'self-hosted' }] } as Cluster} />);
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(get).not.toHaveBeenCalled();
	});

	it('reads nothing and shows nothing with the flag off', async () => {
		flag.on = false;
		renderWith(<ScaleUpScheduledChip cluster={cluster} />);
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(get).not.toHaveBeenCalled();
		expect(screen.queryByRole('link')).toBeNull();
	});
});

function LockProbe({ cluster }: { cluster: Cluster | undefined }) {
	return <p>{useScheduleSizeLock(cluster).held ? 'locked' : 'free'}</p>;
}

function KindProbe({ cluster }: { cluster: Cluster }) {
	return <p data-testid="lock">{useScheduleSizeLock(cluster).held ?? 'none'}</p>;
}

async function lockAfterRead(probed: Cluster | undefined = cluster) {
	renderWith(<LockProbe cluster={probed} />);
	await new Promise((resolve) => setTimeout(resolve, 20));
	return screen.getByText(/^(locked|free)$/).textContent;
}

function refusal(status: number, data: unknown) {
	const config = { headers: new AxiosHeaders() };
	return new AxiosError('refused', 'ERR_BAD_REQUEST', config, undefined, {
		status,
		statusText: '',
		headers: {},
		config,
		data,
	});
}

const allowed = { allowed: true, reason: null };
const refused = { allowed: false, reason: null };
const nothingAllowed = {
	edit: refused,
	cancel: refused,
	changeScaleDown: refused,
	removeScaleDown: refused,
	scheduleScaleDown: refused,
};

describe('useScheduleSizeLock', () => {
	it.each([
		'scheduled',
		'scale-up-due',
		'scaling-up',
		'scaled-up',
		'scale-down-due',
		'scaling-down',
		'failed',
		'paused',
	])(
		'holds the size while the schedule is %s',
		async (status) => {
			get.mockResolvedValue({ data: scheduleRead({ status }) });
			expect(await lockAfterRead()).toBe('locked');
		},
	);

	it('says what the schedule still lets the person change, from its actions', async () => {
		const lockFor = async (overrides: Parameters<typeof scheduleRead>[0]) => {
			cleanup();
			get.mockResolvedValue({ data: scheduleRead(overrides) });
			renderWith(<KindProbe cluster={cluster} />);
			await new Promise((resolve) => setTimeout(resolve, 20));
			return screen.getByTestId('lock').textContent;
		};
		expect(await lockFor({ status: 'scheduled' })).toBe('scale-up');
		expect(
			await lockFor({
				status: 'scaled-up',
				scaleUpAppliedAt: '2027-02-15T14:20:00.000Z',
				actions: { ...nothingAllowed, changeScaleDown: allowed, removeScaleDown: allowed },
			}),
		).toBe('scale-down');
		expect(await lockFor({ status: 'scaling-down', actions: nothingAllowed })).toBe('running');
		expect(await lockFor({ status: 'failed', actions: nothingAllowed })).toBe('held');
	});

	it('dates the latest answer by when it was asked, the same answer again included, and no failure but a refusal', async () => {
		get.mockResolvedValue({ data: scheduleRead() });
		const client = new QueryClient();
		function AnsweredProbe() {
			return <p data-testid="answered">{useScheduleSizeLock(cluster).answeredAt}</p>;
		}
		render(
			<QueryClientProvider client={client}>
				<AnsweredProbe />
			</QueryClientProvider>,
		);
		const answered = () => Number(screen.getByTestId('answered').textContent);
		await waitFor(() => expect(answered()).toBeGreaterThan(0));
		const first = answered();
		await act(() => client.refetchQueries());
		await waitFor(() => expect(answered()).toBeGreaterThan(first));
		const second = answered();
		get.mockRejectedValue(refusal(503, {}));
		await act(() => client.refetchQueries().catch(() => {}));
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(answered()).toBe(second);
		get.mockRejectedValue(refusal(403, {}));
		await act(() => client.refetchQueries().catch(() => {}));
		await waitFor(() => expect(answered()).toBeGreaterThan(second));
	});

	it.each(['done', 'cancelled'])('lets go once the schedule is %s', async (status) => {
		get.mockResolvedValue({ data: scheduleRead({ status }) });
		expect(await lockAfterRead()).toBe('free');
	});

	it('holds nothing without a schedule, or when the read fails or is refused', async () => {
		get.mockResolvedValue({ data: scheduleRead(null) });
		expect(await lockAfterRead()).toBe('free');
		cleanup();
		get.mockRejectedValue(new AxiosError('offline', 'ERR_NETWORK'));
		expect(await lockAfterRead()).toBe('free');
		cleanup();
		get.mockRejectedValue(refusal(403, {}));
		expect(await lockAfterRead()).toBe('free');
	});

	it('reads nothing and holds nothing with the flag off', async () => {
		flag.on = false;
		expect(await lockAfterRead()).toBe('free');
		expect(get).not.toHaveBeenCalled();
	});
});

describe('ScheduleSizeLockNotice', () => {
	it('says why the size is held, and links the schedule', () => {
		renderWith(<ScheduleSizeLockNotice organizationId="org-1" clusterId="clu-1" lock="scale-up" />);
		expect(screen.getByText(/scheduled scale-up/).textContent).toBe(`${SIZE_LOCK_TEXT['scale-up']} View schedule`);
		expect(screen.getByRole('link', { name: 'View schedule' }).getAttribute('href')).toBe(
			'/org-1/clu-1/scheduled-scaling',
		);
		expect(screen.queryByRole('alert')).toBeNull();
	});

	it('is an alert when it answers a refused save', () => {
		renderWith(<ScheduleSizeLockNotice organizationId="org-1" clusterId="clu-1" lock="scale-up" alert />);
		expect(screen.getByRole('alert').textContent).toBe(`${SIZE_LOCK_TEXT['scale-up']} View schedule`);
	});

	it('names the scale-down once the scale-up is in place', () => {
		renderWith(<ScheduleSizeLockNotice organizationId="org-1" clusterId="clu-1" lock="scale-down" />);
		expect(screen.getByText(/scheduled scale-down/).textContent).toBe(
			'This cluster has a scheduled scale-down. To change its size, change or remove the scale-down. View schedule',
		);
	});
});

describe('isScheduleSizeLockRefusal', () => {
	it('knows the control plane refusing a size change for an unfinished schedule', () => {
		expect(isScheduleSizeLockRefusal(refusal(409, { code: 'scale-schedule-active' }))).toBe(true);
		expect(isScheduleSizeLockRefusal(refusal(400, { code: 'ClientError', title: 'Something else.' }))).toBe(false);
		expect(isScheduleSizeLockRefusal(new AxiosError('offline', 'ERR_NETWORK'))).toBe(false);
	});
});
