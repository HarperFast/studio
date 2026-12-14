/** @vitest-environment jsdom */
import { Cluster } from '@/integrations/api/api.patch';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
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

import { ScaleUpScheduledChip, ScheduledScaleUpEditorNotice } from './ScheduledScaleUpNotices';
import { EDITOR_NOTICE_TEXT } from './scheduleText';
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

describe('ScheduledScaleUpEditorNotice', () => {
	it('says a manual change means a new plan, and links the schedule', async () => {
		renderWith(<ScheduledScaleUpEditorNotice cluster={cluster} />);
		expect((await screen.findByText(/needs a new plan/)).textContent).toBe(`${EDITOR_NOTICE_TEXT} View schedule`);
		expect(screen.getByRole('link', { name: 'View schedule' }).getAttribute('href')).toBe(
			'/org-1/clu-1/scheduled-scaling',
		);
	});

	it('reads nothing and shows nothing with the flag off', async () => {
		flag.on = false;
		renderWith(<ScheduledScaleUpEditorNotice cluster={cluster} />);
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(get).not.toHaveBeenCalled();
		expect(screen.queryByText(EDITOR_NOTICE_TEXT, { exact: false })).toBeNull();
	});
});
