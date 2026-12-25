// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TableSizeTrend } from '../../charts/TableSizeTrend';
import { ChartExpandButton } from '../../components/ChartExpandButton';
import { HeatmapDrilldownDialog } from '../../components/HeatmapDrilldownDialog';
import { AnalyticsProvider } from '../../context/AnalyticsContext';
import { ChartZoomProvider } from '../../context/ChartZoomContext';
import type { TableSizeDerived } from '../../lib/tableSize';
import { LineChart } from '../../primitives/LineChart';
import { StackedAreaChart } from '../../primitives/StackedAreaChart';
import { AnalyticsTestWrapper, makeContextValue } from '../../tabs/__tests__/testHelpers';
import type { SeriesData } from '../../types/analytics';

const MINUTE = 60_000;
const NOON = Date.UTC(2026, 11, 22, 12);
const WINDOW: [number, number] = [NOON, NOON + 180 * MINUTE];
const at = (minutes: number) => NOON + minutes * MINUTE;

const data: SeriesData = {
	series: [{
		key: 's1',
		label: 'Series One',
		points: [{ x: at(0), y: 10 }, { x: at(90), y: 50 }, { x: at(180), y: 20 }],
	}],
};

// hideLegend: under setup.ts's 800×600 shim a legend is measured at the chart's full height, which leaves
// Recharts no plot area.
const lineChart = <LineChart data={data} xDomain={WINDOW} hideLegend />;

const zoomTo = vi.fn();
beforeEach(() => {
	zoomTo.mockReset();
});
afterEach(cleanup);

const onPage = (chart: ReactNode) => (
	<AnalyticsProvider value={makeContextValue({ timeRange: { startTime: WINDOW[0], endTime: WINDOW[1] } })}>
		<ChartZoomProvider zoomTo={zoomTo}>{chart}</ChartZoomProvider>
	</AnalyticsProvider>
);

async function draw(chart: ReactNode) {
	render(onPage(chart));
	return await screen.findByTestId('chart-zoom-surface');
}

/** Pointer positions as minutes into the window. The shim puts the surface's left edge at 0. */
function pointer(surface: Element, init: Partial<PointerEventInit> = {}) {
	const width = Number(surface.getAttribute('width'));
	const event = (minutes: number) => ({
		pointerId: 1,
		pointerType: 'mouse',
		button: 0,
		clientX: (minutes / 180) * width,
		clientY: 50,
		...init,
	});
	return {
		down: (minutes: number) => fireEvent.pointerDown(surface, event(minutes)),
		move: (minutes: number) => fireEvent.pointerMove(surface, event(minutes)),
		up: (minutes: number) => fireEvent.pointerUp(surface, event(minutes)),
		drag(from: number, to: number) {
			this.down(from);
			this.move(to);
			this.up(to);
		},
	};
}

/** Pointer positions are whole pixels, so a drag lands within a minute of where it was aimed. */
function expectZoomedTo(from: number, to: number) {
	expect(zoomTo).toHaveBeenCalledTimes(1);
	const { startTime, endTime } = zoomTo.mock.calls[0][0];
	expect(Math.abs(startTime - at(from))).toBeLessThanOrEqual(MINUTE);
	expect(Math.abs(endTime - at(to))).toBeLessThanOrEqual(MINUTE);
}

const selection = () => screen.queryByTestId('chart-zoom-selection');

describe('dragging across a chart', () => {
	it('zooms a line chart to the stretch dragged over, in either direction', async () => {
		const surface = await draw(lineChart);
		pointer(surface).drag(45, 90);
		expectZoomedTo(45, 90);
		zoomTo.mockReset();
		pointer(surface).drag(90, 45);
		expectZoomedTo(45, 90);
	});

	it('zooms a stacked area chart', async () => {
		pointer(await draw(<StackedAreaChart data={data} xDomain={WINDOW} />)).drag(45, 90);
		expectZoomedTo(45, 90);
	});

	it('zooms the table size trend', async () => {
		const derived: TableSizeDerived = {
			snapshot: { byNode: [], tableSet: ['data.Dog'], hasOther: false, otherMembers: [] },
			trend: () => [{ time: at(0), values: { n1: 100 } }, { time: at(180), values: { n1: 200 } }],
			defaultSelection: () => 'data.Dog',
			emptyCause: null,
			signature: '',
		};
		const surface = await draw(
			<TableSizeTrend
				derived={derived}
				viewMode="per-node"
				selectedTable="data.Dog"
				onChipSelect={() => {}}
				manualSelection
				range={{ startTime: WINDOW[0], endTime: WINDOW[1] }}
				clusterNodeIds={['n1']}
				rankBy="bytes"
				onRankChange={() => {}}
			/>,
		);
		pointer(surface).drag(45, 90);
		expectZoomedTo(45, 90);
	});

	it('marks the stretch while the button is down, and only then', async () => {
		const mouse = pointer(await draw(lineChart));
		mouse.move(30);
		expect(selection()).toBeNull();
		mouse.down(45);
		expect(selection()).toBeNull();
		mouse.move(90);
		expect(selection()).toBeTruthy();
		mouse.up(90);
		expect(selection()).toBeNull();
	});

	it('stops at the edge of the chart when the pointer goes past it', async () => {
		const surface = await draw(lineChart);
		const mouse = pointer(surface);
		mouse.down(120);
		mouse.move(400);
		const edge = (rect: Element) => Number(rect.getAttribute('x')) + Number(rect.getAttribute('width'));
		expect(edge(selection()!)).toBeCloseTo(edge(surface));
		mouse.up(400);
		expectZoomedTo(120, 180);
	});

	it.each<[string, Partial<PointerEventInit>]>([
		['touch, which scrolls the page', { pointerType: 'touch' }],
		['the right button', { button: 2 }],
		['a Ctrl-click, which opens the menu on a Mac', { ctrlKey: true }],
	])('ignores %s', async (_name, init) => {
		pointer(await draw(lineChart), init).drag(45, 90);
		expect(zoomTo).not.toHaveBeenCalled();
	});

	it('takes a press that barely moves for a click', async () => {
		pointer(await draw(lineChart)).drag(45, 45.5);
		expect(zoomTo).not.toHaveBeenCalled();
	});

	it('follows only the pointer that began the drag', async () => {
		const surface = await draw(lineChart);
		const mouse = pointer(surface);
		const finger = pointer(surface, { pointerId: 2, pointerType: 'touch' });
		mouse.down(45);
		finger.move(120);
		expect(selection()).toBeNull();
		finger.up(120);
		fireEvent.lostPointerCapture(surface, { pointerId: 2 });
		expect(zoomTo).not.toHaveBeenCalled();
		mouse.up(90);
		expectZoomedTo(45, 90);
	});

	describe('when a refresh moves the chart on by half an hour mid-drag', () => {
		async function dragAcrossRefresh(releaseAt: number) {
			const { rerender } = render(onPage(lineChart));
			const mouse = pointer(await screen.findByTestId('chart-zoom-surface'));
			mouse.down(45);
			rerender(onPage(<LineChart data={data} xDomain={[at(30), at(210)]} hideLegend />));
			mouse.move(releaseAt);
			const marked = selection() !== null;
			mouse.up(releaseAt);
			return marked;
		}

		it('zooms from the moment the drag began at', async () => {
			expect(await dragAcrossRefresh(90)).toBe(true);
			expectZoomedTo(45, 120);
		});

		it.each([['where it was pressed', 45], ['where its start has moved to', 15]])(
			'takes a release %s for a click',
			async (_name, minutes) => {
				expect(await dragAcrossRefresh(minutes)).toBe(false);
				expect(zoomTo).not.toHaveBeenCalled();
			},
		);
	});

	it('gives up when the pointer is taken away', async () => {
		const surface = await draw(lineChart);
		const mouse = pointer(surface);
		mouse.down(45);
		mouse.move(90);
		fireEvent.lostPointerCapture(surface, { pointerId: 1 });
		expect(selection()).toBeNull();
		mouse.up(90);
		expect(zoomTo).not.toHaveBeenCalled();
	});

	it('leaves charts alone on a page with no time range', async () => {
		render(<AnalyticsTestWrapper>{lineChart}</AnalyticsTestWrapper>);
		await act(async () => {});
		expect(document.querySelector('.recharts-line')).toBeTruthy();
		expect(screen.queryByTestId('chart-zoom-surface')).toBeNull();
	});
});

describe('dragging across a chart in a dialog', () => {
	async function expand() {
		render(
			<AnalyticsTestWrapper>
				<ChartZoomProvider zoomTo={zoomTo}>
					<ChartExpandButton exportSlug="cpu" title="CPU" renderChart={() => lineChart} />
				</ChartZoomProvider>
			</AnalyticsTestWrapper>,
		);
		fireEvent.click(screen.getByLabelText(/Expand cpu/i));
		return pointer(await screen.findByTestId('chart-zoom-surface'));
	}

	it('closes the expanded chart and zooms the page', async () => {
		(await expand()).drag(45, 90);
		expectZoomedTo(45, 90);
		expect(screen.queryByRole('dialog')).toBeNull();
	});

	it('closes the replication drilldown and zooms the page', async () => {
		const onOpenChange = vi.fn();
		const surface = await draw(
			<HeatmapDrilldownDialog source="a" target="b" open onOpenChange={onOpenChange}>
				{lineChart}
			</HeatmapDrilldownDialog>,
		);
		pointer(surface).drag(45, 90);
		expectZoomedTo(45, 90);
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});

	it('takes back the drag on Escape, and closes the dialog only on the next one', async () => {
		const mouse = await expand();
		mouse.down(45);
		mouse.move(90);
		fireEvent.keyDown(document.body, { key: 'Escape' });
		expect(selection()).toBeNull();
		expect(screen.queryByRole('dialog')).toBeTruthy();
		mouse.up(90);
		expect(zoomTo).not.toHaveBeenCalled();
		fireEvent.keyDown(document.body, { key: 'Escape' });
		expect(screen.queryByRole('dialog')).toBeNull();
	});
});
