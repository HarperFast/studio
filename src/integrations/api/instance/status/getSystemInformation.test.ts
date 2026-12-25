// @vitest-environment jsdom
import { getNodeVersionQueryOptions } from '@/integrations/api/instance/status/getSystemInformation';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

// jsdom: with no window, React Query keeps every query for ever, whatever its `gcTime`.
it('keeps the Node.js version for the session, long after the page that read it has closed', async () => {
	const post = vi.fn(async () => ({ data: { system: { node_version: '26.13.0' } } }));
	const client = new QueryClient();
	const options = getNodeVersionQueryOptions({
		entityId: 'ins-1' as never,
		entityType: 'instance',
		instanceClient: { post } as never,
	}, '5.4.6');
	const openPage = async () => {
		const close = new QueryObserver(client, options).subscribe(() => {});
		await vi.advanceTimersByTimeAsync(0);
		return close;
	};

	(await openPage())();
	await vi.advanceTimersByTimeAsync(12 * 60 * 60_000);
	(await openPage())();

	expect(client.getQueryData(options.queryKey)).toEqual({ nodeVersion: '26.13.0', nodeName: null });
	expect(post).toHaveBeenCalledTimes(1);
	client.clear();
});
