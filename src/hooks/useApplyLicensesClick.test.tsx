/**
 * @vitest-environment jsdom
 */
import type { SchemaLicense } from '@/integrations/api/api.gen';
import { forgetActivities, getActivities, LOST_TRACK_DETAIL, requestCancel } from '@/lib/activity/activityStore';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { PropsWithChildren } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const routeParams = vi.hoisted(() => ({ entityType: 'instance', entityId: 'ins-a' }));
vi.mock('@/config/useInstanceClient', () => {
	const instanceClient = { target: 'ins-a' };
	return {
		useInstanceClient: () => instanceClient,
		useInstanceClientIdParams: () => routeParams,
	};
});
vi.mock('@/integrations/api/instance/status/getInstanceUserInfo', () => ({ getInstanceUserInfo: vi.fn() }));
vi.mock('@/integrations/api/instance/auth/installUsageLicense', () => ({ installUsageLicense: vi.fn() }));
vi.mock('@/lib/sleep', () => ({ sleep: vi.fn(() => Promise.resolve()) }));
vi.mock('@tanstack/react-router', () => ({ useParams: () => ({ clusterId: 'clu-1', instanceId: 'ins-a' }) }));
vi.mock('@/features/cluster/queries/getClusterInfoQuery', () => ({
	getClusterInfoQueryOptions: (id: string) => ({ queryKey: [id] }),
}));

import { installUsageLicense } from '@/integrations/api/instance/auth/installUsageLicense';
import { getInstanceUserInfo } from '@/integrations/api/instance/status/getInstanceUserInfo';
import { sleep } from '@/lib/sleep';
import { useApplyLicensesClick } from './useApplyLicensesClick';

const LICENSES = [{ license: 'lic-1' }, { license: 'lic-2' }] as SchemaLicense[];
const installSent = { method: 'post', data: '{"operation":"install_usage_license"}' } as InternalAxiosRequestConfig;

function wrapper() {
	const queryClient = new QueryClient();
	queryClient.setQueryData(['clu-1'], { name: 'Production', instances: [{ id: 'ins-a', name: 'Production east' }] });
	return ({ children }: PropsWithChildren) => <QueryClientProvider client={queryClient}>{children}
	</QueryClientProvider>;
}

async function applyLicenses(licenses = LICENSES) {
	const { result } = renderHook(() => useApplyLicensesClick({ licenses }), { wrapper: wrapper() });
	await act(async () => {
		await (result.current.onApplyLicensesClick() as unknown as Promise<void>);
	});
	return result;
}

beforeEach(() => {
	vi.mocked(getInstanceUserInfo).mockResolvedValue({} as never);
	vi.mocked(installUsageLicense).mockResolvedValue({ message: 'ok' } as never);
});

afterEach(() => {
	routeParams.entityType = 'instance';
	forgetActivities();
	vi.clearAllMocks();
});

describe('useApplyLicensesClick', () => {
	it('installs every license and reports success', async () => {
		const result = await applyLicenses();

		expect(vi.mocked(installUsageLicense).mock.calls.map(([body]) => body.license)).toEqual(['lic-1', 'lic-2']);
		expect(result.current.isApplyLicensesPending).toBe(false);
		expect(getActivities()).toHaveLength(1);
		expect(getActivities()[0]).toMatchObject({
			title: 'Applying 2 licenses to Production east',
			state: 'succeeded',
			detail: '2 licenses applied.',
		});
	});

	it("names the cluster on a cluster's page", async () => {
		routeParams.entityType = 'cluster';

		await applyLicenses();

		expect(getActivities()[0].title).toBe('Applying 2 licenses to Production');
	});

	it('cuts the pause after a failure short when Cancel is clicked during it', async () => {
		vi.mocked(installUsageLicense).mockRejectedValueOnce(new Error('License is expired'));
		let aborted: boolean | undefined;
		let detail: string | undefined;
		vi.mocked(sleep).mockImplementationOnce(async (_, signal) => {
			cancel();
			aborted = signal?.aborted;
			detail = getActivities()[0].detail;
		});

		await applyLicenses();

		expect(aborted).toBe(true);
		expect(detail).toBe('No other license will be applied.');
		expect(installUsageLicense).toHaveBeenCalledTimes(1);
	});

	it('ends as failed, not cancelled, when a license failed before the Cancel', async () => {
		vi.mocked(installUsageLicense).mockImplementationOnce(async () => {
			cancel();
			throw new Error('License is expired');
		});

		await applyLicenses();

		expect(getActivities()[0]).toMatchObject({
			state: 'failed',
			label: 'Cancelled after a failure',
			detail: '0 of 2 licenses applied. 1 license failed to apply. 1 license was left alone.',
		});
	});

	it('does not call a run cancelled when the Cancel had nothing left to stop', async () => {
		vi.mocked(installUsageLicense).mockResolvedValueOnce({} as never).mockImplementationOnce(async () => {
			cancel();
			throw new Error('License is expired');
		});

		await applyLicenses();

		expect(getActivities()[0]).toMatchObject({
			state: 'failed',
			label: undefined,
			detail: '1 of 2 licenses applied.',
		});
	});

	it('does not install a license when Cancel is clicked while the instance is being checked', async () => {
		vi.mocked(getInstanceUserInfo).mockImplementation(async () => {
			cancel();
			return {} as never;
		});

		await applyLicenses();

		expect(installUsageLicense).not.toHaveBeenCalled();
		expect(getActivities()[0]).toMatchObject({
			state: 'cancelled',
			detail: '0 of 2 licenses applied. 2 licenses were left alone.',
		});
	});

	it('warns of a license that got no answer even when Cancel lands while it is being applied', async () => {
		vi.mocked(installUsageLicense).mockImplementationOnce(async () => {
			cancel();
			throw new AxiosError('timeout of 60000ms exceeded', AxiosError.ECONNABORTED, installSent);
		});

		await applyLicenses();

		expect(installUsageLicense).toHaveBeenCalledTimes(1);
		expect(getActivities()[0]).toMatchObject({
			state: 'unknown',
			detail: "0 of 2 licenses confirmed applied. 1 request couldn't be confirmed, so it may have gone through. "
				+ 'Check before you try again, or it may run twice. 1 license was left alone.',
		});
	});

	it('does not leave the activity running when something unexpected is thrown', async () => {
		vi.spyOn(QueryClient.prototype, 'invalidateQueries').mockRejectedValueOnce(new Error('refresh broke'));
		const { result } = renderHook(() => useApplyLicensesClick({ licenses: LICENSES }), { wrapper: wrapper() });

		await act(async () => {
			await expect(result.current.onApplyLicensesClick() as unknown as Promise<void>).rejects.toThrow('refresh broke');
		});

		expect(getActivities()[0]).toMatchObject({ state: 'unknown', detail: LOST_TRACK_DETAIL });
		expect(result.current.isApplyLicensesPending).toBe(false);
	});

	it('counts a license that got no answer apart from one that failed', async () => {
		vi.mocked(installUsageLicense)
			.mockResolvedValueOnce({} as never)
			.mockRejectedValueOnce(new AxiosError('timeout of 60000ms exceeded', AxiosError.ECONNABORTED, installSent));

		await applyLicenses();

		expect(getActivities()[0].state).toBe('unknown');
		expect(getActivities()[0].detail).toBe(
			"1 of 2 licenses confirmed applied. 1 request couldn't be confirmed, so it may have gone through. "
				+ 'Check before you try again, or it may run twice.',
		);
	});

	it('still counts a refused license when another got no answer', async () => {
		vi.mocked(installUsageLicense)
			.mockResolvedValueOnce({} as never)
			.mockRejectedValueOnce(new AxiosError('timeout of 60000ms exceeded', AxiosError.ECONNABORTED, installSent))
			.mockRejectedValueOnce(new Error('License is expired'));

		await applyLicenses([...LICENSES, { license: 'lic-3' }] as SchemaLicense[]);

		expect(getActivities()[0].state).toBe('unknown');
		expect(getActivities()[0].detail).toBe(
			"1 of 3 licenses confirmed applied. 1 request couldn't be confirmed, so it may have gone through. "
				+ 'Check before you try again, or it may run twice. 1 license failed to apply.',
		);
	});

	it('still says a refused license was not applied', async () => {
		vi.mocked(installUsageLicense)
			.mockResolvedValueOnce({} as never)
			.mockRejectedValueOnce(new Error('License is expired'));

		await applyLicenses();

		expect(getActivities()[0]).toMatchObject({ state: 'failed', detail: '1 of 2 licenses applied.' });
	});
});

function cancel() {
	requestCancel(getActivities()[0].id);
}
