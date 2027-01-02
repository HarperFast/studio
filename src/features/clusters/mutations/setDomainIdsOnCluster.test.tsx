/**
 * @vitest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import { PropsWithChildren } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { get, put } = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }));
vi.mock('@/config/apiClient', () => ({ apiClient: { get, put } }));

import { useSetDomainIdsOnCluster } from './setDomainIdsOnCluster';

function serve(failedStatus: string) {
	get.mockImplementation(async (url: string) =>
		String(url).includes('Domain')
			? { data: [] }
			: {
				data: {
					id: 'clu-1',
					status: 'RUNNING',
					domainIds: [],
					instances: [{ id: 'ins-1', status: 'RUNNING' }, { id: 'ins-2', status: failedStatus }],
				},
			}
	);
}

function mountHook() {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
	const wrapper = ({ children }: PropsWithChildren) => (
		<QueryClientProvider client={client}>{children}</QueryClientProvider>
	);
	return renderHook(() => useSetDomainIdsOnCluster(), { wrapper }).result;
}

describe('useSetDomainIdsOnCluster — repairing a domain change', () => {
	const repair = { clusterId: 'clu-1', organizationId: 'org-1', repairInstanceIds: ['ins-2'] };
	beforeEach(() => {
		get.mockReset();
		put.mockReset().mockResolvedValue({ data: {} });
	});

	it('sends the cluster’s own list again while the instance is still failed', async () => {
		serve('FAILED');
		await mountHook().current.mutateAsync(repair);
		expect(put).toHaveBeenCalledTimes(1);
		expect(put.mock.calls[0][1]).toMatchObject({ domainIds: [] });
	});

	it('sends nothing when the fresh read shows the instance already recovered', async () => {
		serve('RUNNING');
		await mountHook().current.mutateAsync(repair);
		expect(put).not.toHaveBeenCalled();
	});
});
