import { QueryClient } from '@tanstack/react-query';
import type { AxiosInstance } from 'axios';
import { describe, expect, it, vi } from 'vitest';
import {
	getClusterInstanceUsageQueryOptions,
	summarizeCpuUsage,
	summarizeMemoryUsage,
	supportsClusterInstanceUsage,
	USAGE_WINDOW_MS,
} from './getClusterInstanceUsage';

describe('supportsClusterInstanceUsage', () => {
	it.each([
		['5.1.20', true],
		['5.1.30', true],
		['5.2.0', true],
		['5.4.3', true],
		['6.0.0', true],
		['5.1.19', false],
		['5.1.20-beta.1', false],
		['5.2.0-alpha.1', false],
		['5.0.9', false],
		['4.7.3', false],
		['', false],
		[undefined, false],
		['not-a-version', false],
	])('%j → %s', (version, expected) => {
		expect(supportsClusterInstanceUsage(version)).toBe(expected);
	});
});

describe('summarizeCpuUsage', () => {
	it('weights each cycle by its period', () => {
		const usage = summarizeCpuUsage([
			{ id: 1, node: 'a', cpuUtilization: 0.1, period: 90_000 },
			{ id: 2, node: 'a', cpuUtilization: 0.5, period: 30_000 },
			{ id: 1, node: 'b', cpuUtilization: 1.2, period: 60_000 },
			{ id: 3, cpuUtilization: 0.9, period: 60_000 },
			{ id: 4, node: 'b' },
		]);
		// (0.1 × 90 + 0.5 × 30) / 120; a plain mean would say 0.3.
		expect(usage).toEqual({ a: expect.closeTo(0.2, 10), b: 1.2 });
	});

	it('falls back to equal weights for a row without a period', () => {
		const usage = summarizeCpuUsage([
			{ id: 1, node: 'a', cpuUtilization: 0.2 },
			{ id: 2, node: 'a', cpuUtilization: 0.4, period: 0 },
		]);
		expect(usage.a).toBeCloseTo(0.3, 10);
	});
});

describe('summarizeMemoryUsage', () => {
	it('keeps each node 19s newest sample, ignoring rows without a usable id', () => {
		const usage = summarizeMemoryUsage([
			{ id: Number.NaN, node: 'a', rss: 999 },
			{ id: 5, node: 'a', rss: 300 },
			{ id: 7, node: 'a', rss: 320 },
			{ id: 6, node: 'a', rss: 310 },
			{ id: 1, node: 'c', rss: 50 },
			{ id: 2, node: 'b' },
		]);
		expect(usage).toEqual({ a: 320, c: 50 });
	});
});

describe('getClusterInstanceUsageQueryOptions', () => {
	it.each(
		[
			['cpu', 'resource-usage', ['id', 'node', 'cpuUtilization', 'period'], [{
				id: 1,
				node: 'a',
				cpuUtilization: 0.25,
				period: 60_000,
			}], 0.25],
			['memory', 'main-thread-utilization', ['id', 'node', 'rss'], [{ id: 1, node: 'a', rss: 1024 }], 1024],
		] as const,
	)(
		'asks the whole cluster for %s once, over a window bounded at both ends',
		async (usageMetric, metric, get_attributes, rows, reading) => {
			vi.useFakeTimers({ now: 1_000_000_000 });
			const post = vi.fn(async () => ({ data: rows }));
			const options = getClusterInstanceUsageQueryOptions(
				{ entityId: 'clu-1', instanceClient: { post } as unknown as AxiosInstance },
				usageMetric,
				true,
			);
			const data = await new QueryClient().fetchQuery(options);
			vi.useRealTimers();

			expect(options.queryKey).toEqual(['cluster_instance_usage', 'clu-1', usageMetric]);
			expect(data).toEqual({ a: reading });
			expect(post.mock.calls.map((call) => (call as unknown[])[1])).toEqual([{
				operation: 'get_analytics',
				metric,
				get_attributes,
				start_time: 1_000_000_000 - USAGE_WINDOW_MS,
				end_time: 1_000_000_000,
				replicated: true,
			}]);
			// A gateway replay would fan out to every peer again; the query retries once on its own.
			expect(post.mock.calls.map((call) => (call as unknown[])[2])).toEqual([
				expect.objectContaining({ skipGatewayRetry: true }),
			]);
		},
	);
});
