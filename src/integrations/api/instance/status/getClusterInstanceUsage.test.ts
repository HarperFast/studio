import { QueryClient } from '@tanstack/react-query';
import type { AxiosInstance } from 'axios';
import { describe, expect, it, vi } from 'vitest';
import {
	getClusterInstanceUsageQueryOptions,
	summarizeClusterInstanceUsage,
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

describe('summarizeClusterInstanceUsage', () => {
	it('weights CPU by each cycle’s period and keeps the newest memory sample per node', () => {
		const usage = summarizeClusterInstanceUsage(
			[
				{ id: 1, node: 'a', cpuUtilization: 0.1, period: 90_000 },
				{ id: 2, node: 'a', cpuUtilization: 0.5, period: 30_000 },
				{ id: 1, node: 'b', cpuUtilization: 1.2, period: 60_000 },
				{ id: 3, cpuUtilization: 0.9, period: 60_000 },
				{ id: 4, node: 'b' },
			],
			[
				{ id: Number.NaN, node: 'a', rss: 999 },
				{ id: 5, node: 'a', rss: 300 },
				{ id: 7, node: 'a', rss: 320 },
				{ id: 6, node: 'a', rss: 310 },
				{ id: 1, node: 'c', rss: 50 },
				{ id: 2, node: 'b' },
			],
		);
		expect(usage).toEqual({
			// (0.1 × 90 + 0.5 × 30) / 120 — a plain mean would say 0.3.
			a: { cpuCoresUsed: expect.closeTo(0.2, 10), rssBytes: 320 },
			b: { cpuCoresUsed: 1.2 },
			c: { rssBytes: 50 },
		});
	});

	it('falls back to equal weights for a row without a period', () => {
		const usage = summarizeClusterInstanceUsage(
			[{ id: 1, node: 'a', cpuUtilization: 0.2 }, { id: 2, node: 'a', cpuUtilization: 0.4, period: 0 }],
			[],
		);
		expect(usage.a.cpuCoresUsed).toBeCloseTo(0.3, 10);
	});
});

describe('getClusterInstanceUsageQueryOptions', () => {
	it('asks the whole cluster once per metric, for a window bounded at both ends', async () => {
		vi.useFakeTimers({ now: 1_000_000_000 });
		const post = vi.fn(async (_url: string, body: { metric: string }) => ({
			data: body.metric === 'resource-usage'
				? [{ id: 1, node: 'a', cpuUtilization: 0.25, period: 60_000 }]
				: [{ id: 1, node: 'a', rss: 1024 }],
		}));
		const options = getClusterInstanceUsageQueryOptions(
			{ entityId: 'clu-1', instanceClient: { post } as unknown as AxiosInstance },
			true,
		);
		const data = await new QueryClient().fetchQuery(options);
		vi.useRealTimers();

		expect(options.queryKey).toEqual(['cluster_instance_usage', 'clu-1']);
		expect(data).toEqual({ a: { cpuCoresUsed: 0.25, rssBytes: 1024 } });
		const window = { start_time: 1_000_000_000 - USAGE_WINDOW_MS, end_time: 1_000_000_000, replicated: true };
		expect(post.mock.calls.map(([, body]) => body)).toEqual([
			{
				operation: 'get_analytics',
				metric: 'resource-usage',
				get_attributes: ['id', 'node', 'cpuUtilization', 'period'],
				...window,
			},
			{
				operation: 'get_analytics',
				metric: 'main-thread-utilization',
				get_attributes: ['id', 'node', 'rss'],
				...window,
			},
		]);
	});

	it('fails only once both requests have answered, so a retry never runs beside the first fan-out', async () => {
		let answerMemory!: () => void;
		const post = vi.fn((_url: string, body: { metric: string }) =>
			body.metric === 'resource-usage'
				? Promise.reject(new Error('resource-usage failed'))
				: new Promise((resolve) => {
					answerMemory = () => resolve({ data: [] });
				})
		);
		const options = getClusterInstanceUsageQueryOptions(
			{ entityId: 'clu-1', instanceClient: { post } as unknown as AxiosInstance },
			true,
		);
		let settled = false;
		const fetched = new QueryClient().fetchQuery({ ...options, retry: false }).finally(() => {
			settled = true;
		});
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(settled).toBe(false);

		answerMemory();
		await expect(fetched).rejects.toThrow('resource-usage failed');
	});
});
