// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../hooks/useAnalyticsCapability', () => ({
	useAnalyticsCapability: () => ({
		supported: true,
		isLoading: false,
		isFetching: false,
		isAuthError: false,
		retry: vi.fn(),
	}),
}));

const router = vi.hoisted(() => ({ search: {} as Record<string, unknown>, navigate: vi.fn() }));
vi.mock('@tanstack/react-router', () => ({
	useSearch: () => router.search,
	useNavigate: () => router.navigate,
}));

// One real chart, without the legend that leaves Recharts no plot area under setup.ts's shim.
vi.mock('../tabs/HealthTab', async () => {
	const { useAnalyticsContext } = await import('../context/AnalyticsContext');
	const { LineChart } = await import('../primitives/LineChart');
	function OneChart() {
		const { startTime, endTime } = useAnalyticsContext().timeRange;
		const points = [{ x: startTime, y: 1 }, { x: endTime, y: 2 }];
		return (
			<LineChart data={{ series: [{ key: 's', label: 's', points }] }} xDomain={[startTime, endTime]} hideLegend />
		);
	}
	return { HealthTab: OneChart };
});

import { DEFAULT_REFRESH_MS } from '../context/timePresets';
import { StatusTabs } from '../StatusTabs';

const HOUR = 3_600_000;
const NOW = new Date(2026, 11, 24, 12, 0).getTime();
const TUESDAY = { range: 'custom', start: NOW - 46 * HOUR, end: NOW - 44 * HOUR };

interface AnalyticsRequest {
	metric: string;
	start_time: number;
	end_time: number;
	bucket_ms?: number;
}

const post = vi.fn(async (_url: string, _body: AnalyticsRequest) => ({ data: [] }));
const instanceParams = {
	instanceClient: { post } as never,
	entityId: 'inst-A' as never,
	entityType: 'instance' as const,
};

function askedWindows() {
	const asked = new Set(post.mock.calls.map(([, body]) => `${body.start_time}-${body.end_time}@${body.bucket_ms}`));
	post.mockClear();
	return [...asked];
}

const settle = (ms = 0) =>
	act(async () => {
		await vi.advanceTimersByTimeAsync(ms);
	});

async function mount(search: Record<string, unknown>) {
	router.search = { tab: 'traffic', ...search };
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const ui = () => (
		<QueryClientProvider client={client}>
			<StatusTabs instanceParams={instanceParams} isLocalStudio={false} />
		</QueryClientProvider>
	);
	const { rerender } = render(ui());
	await settle();
	return {
		goTo: async (next: Record<string, unknown>) => {
			router.search = { tab: 'traffic', ...next };
			rerender(ui());
			await settle();
		},
	};
}

const lastSearch = () => router.navigate.mock.lastCall?.[0].search;

beforeEach(() => {
	vi.useFakeTimers({ now: NOW });
	post.mockClear();
	router.navigate.mockClear();
	Object.defineProperty(window, 'matchMedia', {
		writable: true,
		configurable: true,
		value: vi.fn().mockImplementation((query: string) => ({
			matches: false,
			media: query,
			addEventListener: vi.fn(),
			removeEventListener: vi.fn(),
		})),
	});
});

afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

describe('StatusTabs on a custom range', () => {
	it('asks for exactly that range, at the default resolution for its length', async () => {
		await mount(TUESDAY);
		expect(askedWindows()).toEqual([`${TUESDAY.start}-${TUESDAY.end}@60000`]);
	});

	it('neither moves nor polls, whatever interval the presets were on, and shows auto-refresh as off', async () => {
		await mount({ ...TUESDAY, refresh: 30_000 });
		askedWindows();
		await settle(10 * DEFAULT_REFRESH_MS);
		act(() => void document.dispatchEvent(new Event('visibilitychange')));
		await settle();
		expect(askedWindows()).toEqual([]);

		const interval = screen.getByRole<HTMLButtonElement>('combobox', { name: 'Auto-refresh interval' });
		expect(interval.textContent).toContain('Off');
		expect(interval.disabled).toBe(true);
	});

	it('polls again on the old interval once back on a preset', async () => {
		const { goTo } = await mount({ ...TUESDAY, refresh: 30_000 });
		await goTo({ range: '1h', refresh: 30_000 });
		askedWindows();
		await settle(30_000);
		expect(askedWindows()).toHaveLength(1);
	});

	it('reads the same range again when asked to refresh', async () => {
		await mount(TUESDAY);
		const [asked] = askedWindows();
		await settle(5 * 60_000);
		fireEvent.click(screen.getByRole('button', { name: 'Refresh now' }));
		await settle();
		expect(askedWindows()).toEqual([asked]);
	});

	it('draws a range that is still running up to now, and moves up only when asked', async () => {
		const start = NOW - 2 * HOUR;
		await mount({ range: 'custom', start, end: NOW + HOUR });
		expect(askedWindows()).toEqual([`${start}-${NOW}@60000`]);

		await settle(30 * 60_000);
		expect(askedWindows()).toEqual([]);
		fireEvent.click(screen.getByRole('button', { name: 'Refresh now' }));
		await settle();
		expect(askedWindows()).toEqual([`${start}-${NOW + HOUR / 2}@60000`]);

		await settle(2 * HOUR);
		fireEvent.click(screen.getByRole('button', { name: 'Refresh now' }));
		await settle();
		expect(askedWindows()).toEqual([`${start}-${NOW + HOUR}@60000`]);
	});

	it('refreshes up to now a range whose link was opened before it started', async () => {
		const start = NOW + HOUR;
		const end = NOW + 3 * HOUR;
		await mount({ range: 'custom', start, end });
		expect(askedWindows()).toEqual([`${start}-${end}@60000`]);
		await settle(2 * HOUR);
		fireEvent.click(screen.getByRole('button', { name: 'Refresh now' }));
		await settle();
		expect(askedWindows()).toEqual([`${start}-${NOW + 2 * HOUR}@60000`]);
	});

	it('leads back to the preset and resolution it was opened from', async () => {
		const { goTo } = await mount({ range: '7d', bucket: 900_000, refresh: 300_000 });
		await goTo({ ...TUESDAY, refresh: 300_000 });
		await goTo({ range: 'custom', start: TUESDAY.start, end: TUESDAY.start + HOUR, refresh: 300_000 });
		fireEvent.click(screen.getByRole('button', { name: 'Back to last 7 days' }));
		expect(lastSearch()).toEqual({ tab: 'traffic', range: '7d', bucket: 900_000, refresh: 300_000, jobsRefresh: 0 });
	});

	it('leads back to the default preset from a link opened straight onto it', async () => {
		await mount(TUESDAY);
		fireEvent.click(screen.getByRole('button', { name: 'Back to last 1 hour' }));
		expect(lastSearch()).toMatchObject({ range: '1h', bucket: 0 });
	});

	it('has no way back to offer on a preset', async () => {
		await mount({ range: '7d' });
		expect(screen.queryByRole('button', { name: /^Back to/ })).toBeNull();
	});

	it('keeps the range across tabs and resolutions', async () => {
		await mount(TUESDAY);
		await act(async () => {
			fireEvent.mouseDown(screen.getByRole('tab', { name: 'Storage' }), { button: 0 });
		});
		expect(lastSearch()).toMatchObject({ tab: 'storage', ...TUESDAY });

		fireEvent.pointerDown(screen.getByRole('combobox', { name: 'Resolution' }), { button: 0, pointerType: 'mouse' });
		fireEvent.click(screen.getByRole('option', { name: /^5 minutes/ }));
		expect(lastSearch()).toMatchObject({ ...TUESDAY, bucket: 300_000 });
	});
});

describe('picking a custom range', () => {
	const range = () => screen.getByRole('combobox', { name: 'Time range' });
	const openRangeMenu = () => fireEvent.pointerDown(range(), { button: 0, pointerType: 'mouse' });

	it('opens the dialog from the range menu and navigates to what it returns', async () => {
		await mount({ range: '7d', bucket: 900_000, refresh: 30_000 });
		openRangeMenu();
		fireEvent.click(screen.getByRole('option', { name: 'Custom…' }));
		expect(router.navigate).not.toHaveBeenCalled();

		fireEvent.change(screen.getByLabelText('Start (local time)'), { target: { value: '2026-12-22T14:00' } });
		fireEvent.change(screen.getByLabelText('End (local time)'), { target: { value: '2026-12-22T16:00' } });
		fireEvent.click(screen.getByRole('button', { name: 'Show range' }));
		await settle();
		expect(lastSearch()).toEqual({
			tab: 'traffic',
			range: 'custom',
			start: Date.parse('2026-12-22T14:00'),
			end: Date.parse('2026-12-22T16:00'),
			bucket: 0,
			refresh: 30_000,
			jobsRefresh: 0,
		});
		expect(screen.queryByRole('dialog')).toBeNull();
		// Radix hands the focus back a timer after the dialog is gone.
		await settle();
		expect(document.activeElement).toBe(range());
	});

	it('uses up the Enter that picks Custom…, which would otherwise submit the dialog as it opens', async () => {
		await mount({ range: '7d' });
		openRangeMenu();
		expect(fireEvent.keyDown(screen.getByRole('option', { name: 'Custom…' }), { key: 'Enter' })).toBe(false);
		expect(screen.queryByRole('dialog')).not.toBeNull();
	});

	it('opens again with the custom range already shown, so it can be adjusted', async () => {
		await mount(TUESDAY);
		openRangeMenu();
		fireEvent.click(screen.getByRole('option', { name: 'Custom…' }));
		expect(Date.parse(screen.getByLabelText<HTMLInputElement>('Start (local time)').value)).toBe(TUESDAY.start);
		expect(Date.parse(screen.getByLabelText<HTMLInputElement>('End (local time)').value)).toBe(TUESDAY.end);
	});
});

describe('dragging across a Status chart', () => {
	async function dragMiddleThird() {
		await settle(100);
		const surface = screen.getByTestId('chart-zoom-surface');
		const width = Number(surface.getAttribute('width'));
		const at = (share: number) => ({ pointerId: 1, pointerType: 'mouse', button: 0, clientX: width * share });
		fireEvent.pointerDown(surface, at(1 / 3));
		fireEvent.pointerMove(surface, at(2 / 3));
		fireEvent.pointerUp(surface, at(2 / 3));
	}

	it('makes that stretch the custom range, keeping the tab and the paused refresh interval', async () => {
		await mount({ tab: 'health', range: '6h', refresh: 30_000 });
		await dragMiddleThird();
		expect(lastSearch()).toMatchObject({ tab: 'health', range: 'custom', refresh: 30_000, bucket: 0 });
		expect(Math.abs(lastSearch().start - (NOW - 4 * HOUR))).toBeLessThanOrEqual(2 * 60_000);
		expect(Math.abs(lastSearch().end - (NOW - 2 * HOUR))).toBeLessThanOrEqual(2 * 60_000);
		expect(router.navigate.mock.lastCall?.[0]).not.toHaveProperty('replace');
	});

	it('goes back to the preset after zooming in twice', async () => {
		const { goTo } = await mount({ tab: 'health', range: '6h' });
		await dragMiddleThird();
		await goTo(lastSearch());
		await dragMiddleThird();
		await goTo(lastSearch());
		expect(lastSearch().end - lastSearch().start).toBeLessThan(HOUR);
		fireEvent.click(screen.getByRole('button', { name: 'Back to last 6 hours' }));
		expect(lastSearch()).toMatchObject({ tab: 'health', range: '6h' });
	});
});
