/** @vitest-environment jsdom */
import { useSessionStorage } from '@/hooks/useSessionStorage';
import { clearSessionStorage } from '@/lib/storage/clearSessionStorage';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExecuteParams } from '../../types/executeParams';
import { execute } from './execute';

const params = {
	instanceClientParams: { entityId: 'instance-1' },
	params: {},
} as unknown as ExecuteParams;

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	clearSessionStorage();
	location.hash = '';
});

describe('getUserContext', () => {
	it('reports the file the editor shows even when sessionStorage refused to store it', async () => {
		const { result } = renderHook(() =>
			useSessionStorage('FileFocused/instance-1' as 'FileFocused/{entityId}', 'app' as string | undefined)
		);
		vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
			throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
		});
		vi.spyOn(console, 'warn').mockImplementation(() => undefined);
		act(() => result.current[1]('app/resources.js'));

		const context = await execute(params);

		expect(context).toMatchObject({ data: { openedPath: 'app/resources.js' } });
	});

	it.each([
		['#/org/clu/logs?application=shop-admin', 'viewing the logs'],
		['#/org/clu/status?range=1h', 'viewing the status graphs'],
		['#/org/clu/apis?tag=shop', 'viewing the APIs'],
		['#/org/clu/operations?name=read_log', 'sending raw requests from the operations API console'],
		['#/org/clu/ext/shop-admin.links?from=/databases/config/', 'editing application files'],
	])('goes by the page, not what follows its address, with a file open since: %s', async (hash, description) => {
		const { result } = renderHook(() =>
			useSessionStorage('FileFocused/instance-1' as 'FileFocused/{entityId}', undefined as string | undefined)
		);
		act(() => result.current[1]('app/resources.js'));
		location.hash = hash;

		expect(await execute(params)).toMatchObject({ description });
	});
});
