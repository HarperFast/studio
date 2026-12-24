// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { wrapperMetrics } from '../../pipeline/wrapperMetrics';
import { LineChart } from '../../primitives/LineChart';
import type { AnalyticsDataPoint, SeriesPoint } from '../../types/analytics';

const MINUTE = 60_000;
const START = 1_700_000_040_000;
const timeRange = { startTime: START, endTime: START + 10 * MINUTE };

function rows(node: string, path = '/orders', scale = 1): AnalyticsDataPoint[] {
	return Array.from({ length: 10 }, (_, i) => ({
		time: START + i * MINUTE,
		node,
		path,
		median: 4 * scale,
		p90: 12 * scale,
		p95: 20 * scale,
		p99: 80 * scale,
		count: 100,
		period: MINUTE,
	}));
}

function renderDuration(
	records: AnalyticsDataPoint[],
	nodes: string[],
	metric: keyof typeof wrapperMetrics = 'duration',
) {
	const { Renderer } = wrapperMetrics[metric];
	return render(<Renderer records={records} timeRange={timeRange} nodes={nodes} />);
}

const picker = () => screen.queryByRole('radiogroup', { name: 'Quantile' });
const areas = () => document.querySelectorAll('.recharts-area');
const lines = () => document.querySelectorAll('.recharts-line');

async function tooltipRows(): Promise<string[]> {
	const gate = screen.getByRole('img');
	fireEvent.mouseOver(gate, { relatedTarget: document.body });
	fireEvent.mouseMove(gate.querySelector('.recharts-wrapper')!, { clientX: 400, clientY: 100 });
	const box = () => gate.querySelector('.recharts-tooltip-wrapper > div');
	await waitFor(() => expect(box()).toBeTruthy());
	const [, ...rowsBelowTheTime] = box()!.children;
	return rowsBelowTheTime.map((row) => row.textContent ?? '');
}

describe('percentile band', () => {
	afterEach(() => cleanup());

	it('shades p50 to p99 around the p95 line on a one-node instance, and lists all three on hover', async () => {
		renderDuration(rows('n1'), ['n1']);
		await waitFor(() => expect(areas().length).toBe(1));
		expect(lines().length).toBe(3);
		expect(picker()).toBeNull();
		expect(screen.getByText('p50 to p99')).toBeTruthy();
		expect(screen.getByRole('img').getAttribute('aria-label')).toBe(
			'Chart of n1: p95 line over a band from p50 to p99',
		);
		expect(await tooltipRows()).toEqual(['p50 · n14 ms', 'p95 · n120 ms', 'p99 · n180 ms']);
	});

	it('keeps the picker and one line per node with several lines, and draws the band for the node picked', async () => {
		renderDuration([...rows('n1'), ...rows('n2', '/orders', 2)], ['n1', 'n2']);
		await waitFor(() => expect(lines().length).toBe(2));
		expect(areas().length).toBe(0);
		fireEvent.click(within(picker()!).getByRole('radio', { name: 'p90' }));

		fireEvent.click(screen.getByRole('button', { name: 'n2' }));
		await waitFor(() => expect(areas().length).toBe(1));
		expect(picker()).toBeNull();
		expect(await tooltipRows()).toEqual(['p50 · n28 ms', 'p95 · n240 ms', 'p99 · n2160 ms']);

		fireEvent.click(screen.getByRole('button', { name: 'n2' }));
		await waitFor(() => expect(areas().length).toBe(0));
		expect(within(picker()!).getByRole('radio', { name: 'p90' }).getAttribute('aria-checked')).toBe('true');
		expect(lines().length).toBe(2);
	});

	it('draws the band for a path only one node served', async () => {
		renderDuration([...rows('n1'), ...rows('n1', '/carts'), ...rows('n2', '/carts')], ['n1', 'n2']);
		fireEvent.click(await screen.findByRole('radio', { name: '/carts' }));
		await waitFor(() => expect(lines().length).toBe(2));
		fireEvent.click(screen.getByRole('radio', { name: '/orders' }));
		await waitFor(() => expect(areas().length).toBe(1));
	});

	it('keeps the picker when the percentile picked is what leaves one line', async () => {
		const noP90 = rows('n2').map(({ p90: _p90, ...rest }) => rest as AnalyticsDataPoint);
		renderDuration([...rows('n1'), ...noP90], ['n1', 'n2']);
		await waitFor(() => expect(lines().length).toBe(2));
		fireEvent.click(within(picker()!).getByRole('radio', { name: 'p90' }));
		await waitFor(() => expect(lines().length).toBe(1));
		expect(areas().length).toBe(0);
		expect(picker()).toBeTruthy();
	});

	it('breaks the shading at a gap, and fits the axis to p99', async () => {
		const points = rows('n1').map(({ time }, i): SeriesPoint => (
			i === 5 ? { x: time, y: null, band: null } : { x: time, y: 20, band: [4, 80] }
		));
		const series = [{ key: 'a', label: 'A', points, band: { lower: 'p50', line: 'p95', upper: 'p99' } }];
		render(<LineChart data={{ series }} yAxis={{ unit: '', formatter: 'ms' }} hideLegend />);
		await waitFor(() => {
			const shape = document.querySelector('.recharts-area-area')?.getAttribute('d') ?? '';
			expect(shape.match(/M/g)?.length).toBe(2);
		});
		const ticks = [...document.querySelectorAll('.recharts-cartesian-axis-tick-value')].map((t) => t.textContent);
		expect(ticks).toContain('80ms');
	});

	it('keeps the picker and the plain line when the rows have no p50 or p99', async () => {
		renderDuration(rows('n1').map(({ median: _median, ...rest }) => rest as AnalyticsDataPoint), ['n1']);
		await waitFor(() => expect(lines().length).toBe(1));
		expect(areas().length).toBe(0);
		expect(picker()).toBeTruthy();
	});

	it('leaves a panel that declares no band with its picker', async () => {
		renderDuration(rows('n1'), ['n1'], 'cache-resolution');
		await waitFor(() => expect(lines().length).toBe(1));
		expect(areas().length).toBe(0);
		expect(picker()).toBeTruthy();
	});

	it('draws a chart of one plain series as a line alone', async () => {
		const points = [{ x: 1, y: 1 }, { x: 2, y: 2 }];
		render(<LineChart data={{ series: [{ key: 'a', label: 'A', points }] }} hideLegend />);
		await waitFor(() => expect(lines().length).toBe(1));
		expect(areas().length).toBe(0);
		expect(screen.getByRole('img').getAttribute('aria-label')).toBe('Chart of A');
	});
});
