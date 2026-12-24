// @vitest-environment happy-dom
import { SectionsContent } from '@/features/instance/extensions/content/SectionsContent';
import type { ExtensionDataSource } from '@/features/instance/extensions/dataSource';
import type { ChartSection, ExtensionAccess } from '@/features/instance/extensions/manifest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * `chart` with the Status tab's real charts, not stand-ins: what Studio hands them from a record it
 * doesn't trust must draw, not break the section. Recharts lays nothing out in a test DOM, so this checks
 * that each chart mounts and draws its legend, as the charts' own tests do.
 */

const day = 24 * 60 * 60 * 1000;
const at = Date.UTC(2026, 11, 8, 10);

const access: ExtensionAccess = { reads: ['client_history'] };

const connections: ChartSection = {
	type: 'chart',
	title: 'Connections',
	source: { operation: 'client_history' },
	x: 'time',
	series: [{ attribute: 'live', label: 'Live' }, { attribute: 'ios', label: 'iOS' }],
	format: 'count',
};

// Two days of points, among records whose times Studio can't draw: epoch nanoseconds, a label
// `Date.parse` reads as a date, a sentinel past what a `Date` holds, and a repeated time.
const answer = [
	{ time: at, live: 10, ios: 4 },
	{ time: new Date(at + day).toISOString(), live: 20, ios: 'eight' },
	{ time: at + 2 * day, live: 30, ios: 10 },
	{ time: at + 2 * day, live: 31, ios: 11 },
	{ time: at * 1_000_000, live: 1, ios: 1 },
	{ time: 'build 7', live: 1, ios: 1 },
	{ time: Number.MAX_SAFE_INTEGER, live: 1, ios: 1 },
];

function renderChart(section: ChartSection) {
	const dataSource = {
		id: 'test',
		list: vi.fn(),
		count: vi.fn(),
		get: vi.fn(),
		insert: vi.fn(),
		update: vi.fn(),
		remove: vi.fn(),
		send: vi.fn(),
		readOperation: vi.fn(async () => answer),
	} as unknown as ExtensionDataSource;
	render(
		<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
			<SectionsContent sections={[section]} dataSource={dataSource} permission={{ super_user: true }} access={access} />
		</QueryClientProvider>,
	);
}

describe('SectionsContent charts, drawn', { timeout: 30_000 }, () => {
	afterEach(() => cleanup());

	it.each<[string, ChartSection]>([
		['lines', connections],
		['a stack', { ...connections, style: 'stacked-area', format: 'percent' }],
	])('draws %s from records it reads, leaving out those it cannot place', async (_label, section) => {
		renderChart(section);
		// Recharts loads with the first chart, which can take over a second on a busy machine.
		const chart = { name: 'Connections: Live, iOS over time' };
		expect(await screen.findByRole('img', chart, { timeout: 10_000 })).toBeTruthy();
		await waitFor(() => {
			expect(screen.getByText('Live')).toBeTruthy();
			expect(screen.getByText('iOS')).toBeTruthy();
		});
		expect(document.querySelector('.recharts-responsive-container')).toBeTruthy();
		expect(screen.getByText("3 records have no time Studio can read, so they aren't drawn.")).toBeTruthy();
		expect(screen.getByText('1 record shares its time with a later one, so only the later is drawn.')).toBeTruthy();
		expect(screen.queryByRole('note')).toBeNull();
	});
});
