/** @vitest-environment jsdom */
import type { Cluster, Instance } from '@/integrations/api/api.patch';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { type ReactNode, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tanstack/react-router', () => ({
	useParams: () => ({ organizationId: 'org-1', clusterId: 'clu-1' }),
}));
vi.mock('@/components/SubNavMenu', () => ({ SubNavMenu: () => null }));
vi.mock('@/features/cluster/components/ClusterPageLayout', () => ({
	ClusterPageLayout: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock('./InstanceStatusCell', () => ({ InstanceStatusCell: () => null }));
vi.mock('./InstanceLogInCell', () => ({ InstanceLogInCell: () => null }));
vi.mock('./InstanceRowContextMenu', () => ({
	InstanceRowContextMenu: ({ children }: { children?: ReactNode }) => children,
}));
// Stands in for the row menu, whose open safe-mode confirmation is component state: it records the instance
// it was mounted for, as that confirmation's pending action effectively does.
vi.mock('./InstanceActionsMenu', () => ({
	InstanceActionsMenu: ({ instance }: { instance: Instance }) => {
		const [mountedFor] = useState(instance.id);
		return <span data-testid="row-menu">{`${mountedFor}:${instance.id}`}</span>;
	},
}));

const instance = (id: string, fqdn: string) => ({ id, name: id, instanceFqdn: fqdn, status: 'STOPPED' }) as Instance;
const cluster = (instances: Instance[]) => ({ id: 'clu-1', instances }) as Cluster;
vi.mock('./queries/getClusterInfoQuery', () => ({
	getClusterInfoQueryOptions: (clusterId: string) => ({ queryKey: [clusterId], queryFn: () => new Promise(() => {}) }),
}));

import { Instances } from './Instances';

afterEach(cleanup);

describe('Instances rows', () => {
	it('keep their component state with their instance when an earlier row leaves', async () => {
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		client.setQueryData(
			['clu-1'],
			cluster([instance('ins-a', 'a.example.com'), instance('ins-b', 'b.example.com')]),
		);
		render(
			<QueryClientProvider client={client}>
				<Instances />
			</QueryClientProvider>,
		);
		expect(screen.getAllByTestId('row-menu').map(menu => menu.textContent)).toEqual(['ins-a:ins-a', 'ins-b:ins-b']);

		act(() => {
			client.setQueryData(['clu-1'], cluster([instance('ins-b', 'b.example.com')]));
		});
		await waitFor(() => expect(screen.getAllByTestId('row-menu')).toHaveLength(1));
		expect(screen.getByTestId('row-menu').textContent).toBe('ins-b:ins-b');
	});
});
