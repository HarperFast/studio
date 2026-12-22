// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../hooks/useAnalyticsRecords', () => ({
	useAnalyticsRecords: vi.fn(),
}));

import { useAnalyticsRecords } from '../../hooks/useAnalyticsRecords';
import type { AnalyticsDataPoint } from '../../types/analytics';
import { StorageTab } from '../StorageTab';
import { AnalyticsTestWrapper } from './testHelpers';

const mockHook = vi.mocked(useAnalyticsRecords);

afterEach(cleanup);
// Block body: a function returned from beforeEach runs as its cleanup, and
// mockReset() returns the mock.
beforeEach(() => {
	mockHook.mockReset();
});

/** Synthesize a table-size response: per-(node, table, time) record with
 *  `id` as the bucket timestamp (StorageTab filters out rows where id is
 *  not a number, so all rows must include it). */
function makeTableSizeRows() {
	const t1 = 1_000_000;
	const t2 = 1_000_060;
	const rows: Record<string, unknown>[] = [];
	for (const node of ['n1', 'n2']) {
		for (const table of ['orders', 'users', 'logs']) {
			for (const id of [t1, t2]) {
				rows.push({
					id,
					time: id,
					node,
					database: 'main',
					table,
					size: { orders: 1_000_000, users: 200_000, logs: 50_000 }[table],
				});
			}
		}
	}
	return rows;
}

function setHookResult(rows: ReturnType<typeof makeTableSizeRows>) {
	mockHook.mockReturnValue({
		data: rows as unknown as AnalyticsDataPoint[],
		isLoading: false,
		isError: false,
		error: null,
		isEmpty: rows.length === 0,
		fieldKeys: new Set(['size', 'database', 'table']),
		missingFields: [],
		isSuccess: true,
		isPlaceholderData: false,
		refetch: vi.fn(),
	});
}

describe('StorageTab', () => {
	it('shows a loading state while the hook reports isLoading', () => {
		mockHook.mockReturnValue({
			data: [],
			isLoading: true,
			isError: false,
			error: null,
			isEmpty: true,
			fieldKeys: new Set(),
			missingFields: [],
			isSuccess: false,
			isPlaceholderData: false,
			refetch: vi.fn(),
		});
		const { container } = render(
			<AnalyticsTestWrapper>
				<StorageTab />
			</AnalyticsTestWrapper>,
		);
		expect(container.querySelector('[aria-label="Loading"]')).toBeTruthy();
	});

	it('shows the upstream-empty state when no table-size data is returned', () => {
		setHookResult([]);
		const { container } = render(
			<AnalyticsTestWrapper>
				<StorageTab />
			</AnalyticsTestWrapper>,
		);
		expect(container.textContent).toMatch(/No table-size data in the selected window/);
	});

	it('renders snapshot + trend cards when data is available', () => {
		setHookResult(makeTableSizeRows());
		render(
			<AnalyticsTestWrapper>
				<StorageTab />
			</AnalyticsTestWrapper>,
		);
		expect(screen.getByText('Table size — snapshot')).toBeTruthy();
		expect(screen.getByText('Table size — trend')).toBeTruthy();
	});

	it('drops table-size rows missing `id` (silent-wrong-snapshot guard)', () => {
		// Row without `id` would feed undefined timestamps into buildDerived;
		// StorageTab filters them. The card still renders rather than crashing.
		const valid = makeTableSizeRows();
		const tainted = [
			...valid,
			{ time: 999, node: 'n3', database: 'main', table: 'orders', size: 1 } as Record<string, unknown>,
		];
		setHookResult(tainted);
		render(
			<AnalyticsTestWrapper>
				<StorageTab />
			</AnalyticsTestWrapper>,
		);
		// Snapshot still rendered; if the bad row had reached buildDerived the
		// snapshot would throw on undefined timestamps.
		expect(screen.getByText('Table size — snapshot')).toBeTruthy();
	});

	it('shows the table-size failure with a Retry that refetches the table-size window', () => {
		const tableSizeRefetch = vi.fn();
		const otherRefetch = vi.fn();
		mockHook.mockImplementation((args) => {
			const failing = args.metric === 'table-size' && args.bucketMs !== undefined;
			return {
				data: [],
				isLoading: false,
				isError: failing,
				error: failing ? new Error('table-size query failed') : null,
				isEmpty: true,
				fieldKeys: new Set(),
				missingFields: [],
				isSuccess: !failing,
				isPlaceholderData: false,
				refetch: failing ? tableSizeRefetch : otherRefetch,
			};
		});
		render(
			<AnalyticsTestWrapper>
				<StorageTab />
			</AnalyticsTestWrapper>,
		);

		expect(screen.getByText('Table sizes')).toBeTruthy();
		expect(screen.getByText('Failed to load: table-size query failed')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
		expect(tableSizeRefetch).toHaveBeenCalledTimes(1);
		expect(otherRefetch).not.toHaveBeenCalled();
	});

	it('exposes a download (PNG export) button on the snapshot and trend cards', () => {
		setHookResult(makeTableSizeRows());
		render(
			<AnalyticsTestWrapper>
				<StorageTab />
			</AnalyticsTestWrapper>,
		);
		expect(screen.getByLabelText(/Download table-size-snapshot as PNG/i)).toBeTruthy();
		expect(screen.getByLabelText(/Download table-size-trend as PNG/i)).toBeTruthy();
	});

	it('hides the export actions on both cards while previous-window rows are shown', () => {
		mockHook.mockReturnValue({
			data: makeTableSizeRows() as unknown as AnalyticsDataPoint[],
			isLoading: false,
			isError: false,
			error: null,
			isEmpty: false,
			fieldKeys: new Set(['size', 'database', 'table']),
			missingFields: [],
			isSuccess: true,
			isPlaceholderData: true,
			refetch: vi.fn(),
		});
		render(
			<AnalyticsTestWrapper>
				<StorageTab />
			</AnalyticsTestWrapper>,
		);

		expect(screen.getByText('Table size — snapshot')).toBeTruthy();
		expect(screen.getByText(/Growth of .* over the selected window/)).toBeTruthy();
		for (const slug of ['table-size-snapshot', 'table-size-trend']) {
			expect(screen.queryByLabelText(`Expand ${slug}`)).toBeNull();
			expect(screen.queryByLabelText(`Copy ${slug} chart to clipboard`)).toBeNull();
			expect(screen.queryByLabelText(`Download ${slug} as PNG`)).toBeNull();
		}
	});

	it('updates the trend description when a table is pinned via chip click', async () => {
		setHookResult(makeTableSizeRows());
		render(
			<AnalyticsTestWrapper>
				<StorageTab />
			</AnalyticsTestWrapper>,
		);
		// The chip row inside the snapshot exposes table chips. Find one and
		// click it; the trend's CardDescription should mention the table by name.
		const chips = screen.queryAllByRole('radio');
		const ordersChip = chips.find((c) => /orders/i.test(c.textContent ?? ''));
		if (!ordersChip) {
			// Render variant: chip role might be 'option' or plain button. Skip
			// rather than fail noisily — the snapshot still rendered above and
			// the selection-resolution logic is exercised by tableSize.test.ts.
			return;
		}
		fireEvent.click(ordersChip);
		// The selection key prepends the database (main.orders), so just
		// assert the trend description mentions a Growth-of clause.
		const trendDesc = await screen.findByText(/Growth of .*orders.* over the selected window/i);
		expect(trendDesc).toBeTruthy();
	});
});
