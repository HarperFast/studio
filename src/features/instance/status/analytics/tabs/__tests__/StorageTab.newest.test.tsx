// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../hooks/useAnalyticsRecords', () => ({
	useAnalyticsRecords: vi.fn(),
}));
// The real chart only shows sizes in a hover tooltip; print the snapshot it is
// handed instead.
vi.mock('../../charts/TableSizeSnapshot', () => ({
	TableSizeSnapshot: ({ snapshot }: { snapshot: { byNode: unknown } }) => (
		<pre data-testid="snapshot">{JSON.stringify(snapshot.byNode)}</pre>
	),
}));

import { useAnalyticsRecords, type UseAnalyticsRecordsArgs } from '../../hooks/useAnalyticsRecords';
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

// AnalyticsTestWrapper's window is [0, 60 s] at 60 s buckets, so the newest
// stretch is the whole window.
const row = (id: number, size: number, extra: Record<string, unknown> = {}) => ({
	id,
	time: id,
	node: 'n1',
	database: 'main',
	table: 'orders',
	size,
	...extra,
});
const FOLDED = [row(0, 1_000_000, { bucketRows: 2 })];
const NEWEST = [row(30_000, 1_100_000), row(59_000, 1_200_000)];

function result(data: unknown[], isLoading = false) {
	return {
		data: data as AnalyticsDataPoint[],
		isLoading,
		isError: false,
		error: null,
		isEmpty: data.length === 0,
		fieldKeys: new Set<string>(),
		missingFields: [],
		isPlaceholderData: false,
		isSuccess: !isLoading,
		refetch: vi.fn(),
	};
}

/** Window queries carry bucketMs; the newest-rows query does not. */
function route(windowRows: unknown[], newest: ReturnType<typeof result>) {
	mockHook.mockImplementation((args: UseAnalyticsRecordsArgs) => {
		if (args.metric !== 'table-size') { return result([]); }
		return args.bucketMs === undefined ? newest : result(windowRows);
	});
}

function snapshotSize(): number {
	const [n1] = JSON.parse(screen.getByTestId('snapshot').textContent ?? '[]');
	return n1.stacks['main.orders'];
}

const newestCall = () =>
	mockHook.mock.calls.map(([args]) => args).find((a) => a.metric === 'table-size' && a.bucketMs === undefined);

describe('StorageTab on Harper that averages buckets', () => {
	it('sizes the snapshot from the newest raw row', () => {
		route(FOLDED, result(NEWEST));
		render(
			<AnalyticsTestWrapper>
				<StorageTab />
			</AnalyticsTestWrapper>,
		);

		expect(snapshotSize()).toBe(1_200_000);
		expect(newestCall()).toMatchObject({ startTime: 0, endTime: 60_000, enabled: true });
	});

	it('shows the loading card while the newest rows are in flight', () => {
		route(FOLDED, result([], true));
		const { container } = render(
			<AnalyticsTestWrapper>
				<StorageTab />
			</AnalyticsTestWrapper>,
		);

		expect(container.querySelector('[aria-label="Loading"]')).toBeTruthy();
		expect(screen.queryByTestId('snapshot')).toBeNull();
	});

	it('shows why a refresh failed, rather than wait for the newest rows', () => {
		route(FOLDED, result([], true));
		const ui = () => (
			<AnalyticsTestWrapper>
				<StorageTab />
			</AnalyticsTestWrapper>
		);
		const { container, rerender } = render(ui());
		mockHook.mockImplementation(({ metric, bucketMs }) => {
			if (metric !== 'table-size') { return result([]); }
			if (bucketMs === undefined) { return result([], true); }
			return { ...result([]), isError: true, isSuccess: false, error: new Error('Harper is restarting') };
		});
		rerender(ui());

		expect(container.querySelector('[aria-label="Loading"]')).toBeNull();
		expect(screen.getByText(/Harper is restarting/)).toBeTruthy();
	});

	it('leaves the newest-rows query disabled when the rows are raw', () => {
		route([row(0, 1_000_000)], result(NEWEST));
		render(
			<AnalyticsTestWrapper>
				<StorageTab />
			</AnalyticsTestWrapper>,
		);

		expect(snapshotSize()).toBe(1_000_000);
		expect(newestCall()).toMatchObject({ enabled: false });
	});
});
