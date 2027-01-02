/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Stub the TanStack Router hooks so we can drive search state in tests
// without spinning up a full RouterProvider.
let currentSearch: Record<string, unknown> = {};
vi.mock('@tanstack/react-router', () => ({
	useParams: () => ({ organizationId: 'org-1', clusterId: 'clu-1' }),
	useSearch: () => currentSearch,
	useRouteContext: () => ({ organization: { id: 'org-1' } }),
	Link: ({ children, to }: { children?: React.ReactNode; to: string }) => <a href={to}>{children}</a>,
}));

// The page's chrome and progress widgets pull in nav/auth machinery that is
// irrelevant here — we're testing the status copy, not the layout.
vi.mock('@/features/cluster/components/ClusterContentWithSubNavMenu', () => ({
	ClusterContentWithSubNavMenu: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/features/clusters/components/ClusterProgress', () => ({
	ClusterProgress: ({ expectedInstances }: { expectedInstances?: number }) => (
		<meter aria-label="progress" data-expected={String(expectedInstances)} />
	),
}));
vi.mock('@/features/clusters/queries/getRegionLocationsQuery', () => ({
	getRegionLocationsOptions: () => ({
		queryKey: ['regions'],
		queryFn: async () => [{ id: 'us-1', region: 'US', latencyDescription: 'Low', instanceCount: 2 }],
	}),
}));
let organizationRegionsFail = false;
vi.mock('@/features/admin/organizationRegions/queries/getOrganizationRegions', () => ({
	getOrganizationRegionsQueryOptions: (organizationId: string | undefined) => ({
		queryKey: ['organizationRegions', organizationId],
		queryFn: async () => {
			if (organizationRegionsFail) { throw new Error('503'); }
			return [{ id: 'oreg-1', name: '2-tokyo', placement: { gcp: ['asia-northeast1-a', 'asia-northeast1-a'] } }];
		},
		enabled: !!organizationId,
	}),
}));
vi.mock('@/features/clusters/components/ClusterCardAction', () => ({
	ClusterCardAction: () => null,
}));

let clusterStatus = 'UPDATING';
let clusterWorkflowId: string | null = null;
let lastWorkflow: Record<string, unknown> | null = null;
let workflowReadFails = false;
vi.mock('./queries/clusterWorkflow', () => ({
	latestClusterWorkflowQueryOptions: (clusterId: string, heldBy: string | null | undefined) => ({
		queryKey: ['cluster-workflow', clusterId, heldBy ?? '', lastWorkflow?.id, lastWorkflow?.status],
		queryFn: async () => {
			if (workflowReadFails) { throw new Error('500'); }
			return lastWorkflow;
		},
		retry: false,
	}),
}));
// The grant matters: a trial->paid conversion reaches RUNNING before the server applies the plan, so
// completion is RUNNING *plus* a grant that is no longer `conversion-pending`. Mocking the cluster
// without one made every assertion here collapse to `status === 'RUNNING'`.
// The real projection always sends isActive; the belt predicate rightly demands it true, since a
// LAPSED provisional grant must read as ended, not as still applying.
let clusterGrant: { expiryPolicy: string | null; isActive?: boolean } | null = null;
let conversionState: 'APPLYING' | 'FAILED' | null = null;
let clusterInstances: Record<string, unknown>[] = [];
let clusterPlans: Record<string, unknown>[] = [];
vi.mock('./queries/getClusterInfoQuery', () => ({
	getClusterInfoQueryOptions: (clusterId: string) => ({
		queryKey: [clusterId, clusterStatus, clusterGrant?.expiryPolicy, conversionState, clusterWorkflowId],
		queryFn: async () => ({
			id: clusterId,
			organizationId: 'org-1',
			status: clusterStatus,
			workflowId: clusterWorkflowId,
			grant: clusterGrant,
			conversionState,
			plans: clusterPlans,
			instances: clusterInstances,
		}),
		retry: false,
		enabled: !!clusterId,
	}),
}));

import { Scaling } from './Scaling';

function mount() {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false, gcTime: 0 } },
	});
	return render(
		<QueryClientProvider client={client}>
			<Scaling />
		</QueryClientProvider>,
	);
}

beforeEach(() => {
	currentSearch = {};
	clusterStatus = 'UPDATING';
	clusterWorkflowId = null;
	lastWorkflow = null;
	workflowReadFails = false;
	clusterGrant = null;
	conversionState = null;
	clusterInstances = [];
	clusterPlans = [];
	organizationRegionsFail = false;
});

afterEach(() => {
	cleanup();
});

describe('Scaling status copy', () => {
	it('describes the traffic-drain wait for a standard (GTM-wait) update', async () => {
		mount();
		await waitFor(() => screen.getByText('Here we go!'));
		expect(screen.getByText(/waiting several minutes to let traffic drain/)).toBeTruthy();
		expect(screen.queryByText(/immediately/)).toBeNull();
	});

	it('describes an immediate apply when the user skipped the GTM wait', async () => {
		currentSearch = { immediate: true };
		mount();
		await waitFor(() => screen.getByText('Here we go!'));
		expect(screen.getByText(/applying the latest changes immediately/)).toBeTruthy();
		expect(screen.queryByText(/traffic drain/)).toBeNull();
	});

	it('treats a stray truthy string like ?immediate=false as a standard update', async () => {
		// A hand-edited URL can leave `immediate` as a string; only an explicit true counts.
		currentSearch = { immediate: 'false' };
		mount();
		await waitFor(() => screen.getByText('Here we go!'));
		expect(screen.getByText(/waiting several minutes to let traffic drain/)).toBeTruthy();
	});

	it('accepts the string form ?immediate=true', async () => {
		currentSearch = { immediate: 'true' };
		mount();
		await waitFor(() => screen.getByText('Here we go!'));
		expect(screen.getByText(/applying the latest changes immediately/)).toBeTruthy();
	});

	it('still shows the completion state once the cluster is active again', async () => {
		clusterStatus = 'RUNNING';
		currentSearch = { immediate: true };
		mount();
		await waitFor(() => screen.getByText('All done!'));
		expect(screen.getByText(/finished updating/)).toBeTruthy();
	});

	// The server starts the cluster BEFORE applying the owed plan change, so RUNNING alone is
	// reached while the conversion is still in flight. Announcing completion there told a customer
	// their upgrade had landed when it had not.
	it('does not announce completion while a conversion is still applying', async () => {
		clusterStatus = 'RUNNING';
		clusterGrant = { expiryPolicy: 'conversion-pending', isActive: true };
		mount();
		await waitFor(() => screen.getByText('Here we go!'));
		expect(screen.queryByText('All done!')).toBeNull();
	});

	// The server's single failure catch marks this; the screen must not dress it as progress.
	it('shows the failure, not progress or completion, when the conversion is marked FAILED', async () => {
		clusterStatus = 'RUNNING';
		conversionState = 'FAILED';
		mount();
		await waitFor(() => screen.getByText(/did not go through/));
		expect(screen.getByText(/nothing was charged/)).toBeTruthy();
		expect(screen.queryByText('All done!')).toBeNull();
		expect(screen.queryByText('Here we go!')).toBeNull();
	});

	it('announces completion once the provisional grant has been replaced', async () => {
		clusterStatus = 'RUNNING';
		clusterGrant = { expiryPolicy: null };
		mount();
		await waitFor(() => screen.getByText('All done!'));
		expect(screen.getByText(/finished updating/)).toBeTruthy();
	});
});

describe('Scaling completion', () => {
	const runningMember = { id: 'ins-1', name: 'member-1', instanceFqdn: 'a.example.com', status: 'RUNNING' };
	const cloningMember = {
		id: 'ins-2',
		name: 'member-2',
		instanceFqdn: 'b.example.com',
		status: 'CLONING',
		cloneExpectedGb: 40,
		cloneProgressGb: 10,
	};

	it('is not done while a new member is still cloning, even though the cluster reports RUNNING', async () => {
		clusterStatus = 'RUNNING';
		clusterInstances = [runningMember, cloningMember];
		mount();
		await waitFor(() => screen.getByText('Here we go!'));
		expect(screen.queryByText('All done!')).toBeNull();
		const syncing = screen.getByRole('list', { name: 'Instances syncing data' });
		expect(syncing.textContent).toContain('member-2');
		expect(syncing.textContent).toContain('~10 of ~40 GB (25%)');
		expect(syncing.textContent).not.toContain('member-1');
	});

	it('is done once every member is running or at rest', async () => {
		clusterStatus = 'RUNNING';
		clusterInstances = [runningMember, { ...cloningMember, status: 'RUNNING' }, {
			id: 'ins-3',
			instanceFqdn: 'c.example.com',
			status: 'STOPPED',
		}];
		mount();
		await waitFor(() => screen.getByText('All done!'));
		expect(screen.queryByRole('list', { name: 'Instances syncing data' })).toBeNull();
	});
});

describe('Scaling after a failed update', () => {
	it('says the update did not finish, links the instances, and points at support rather than another update', async () => {
		clusterStatus = 'FAILED';
		mount();
		await waitFor(() => screen.getByText("Your cluster's update didn't finish"));
		expect(screen.queryByText('Here we go!')).toBeNull();
		expect(screen.getByRole('link', { name: 'View Instances' }).getAttribute('href')).toBe('/org-1/clu-1/instances');
		expect(screen.queryByRole('link', { name: /Edit/ })).toBeNull();
		expect(screen.getByText(/can't take another update/)).toBeTruthy();
	});
});

describe('Scaling an update central manager runs in the background', () => {
	const settled = [{ id: 'ins-1', status: 'RUNNING' }, { id: 'ins-2', status: 'RUNNING' }];
	const scale = (status: string, extra: Record<string, unknown> = {}) => ({
		id: 'wf-1',
		type: 'SCALE_CLUSTER',
		status,
		failedInstanceIds: [],
		...extra,
	});

	it('is not done while the update still holds the cluster, even with every instance running', async () => {
		clusterStatus = 'RUNNING';
		clusterInstances = settled;
		clusterWorkflowId = 'wf-1';
		lastWorkflow = scale('RUNNING');
		mount();
		await waitFor(() => screen.getByText('Here we go!'));
		expect(screen.queryByText('All done!')).toBeNull();
	});

	it('says an undone update left the cluster as it was and charged nothing, with a way back to the editor', async () => {
		clusterStatus = 'RUNNING';
		clusterInstances = settled;
		currentSearch = { workflow: 'wf-1' };
		lastWorkflow = scale('UNDONE', { message: 'Instance ins-3 did not come back in time after the update.' });
		mount();
		await waitFor(() => screen.getByText("Your cluster's update didn't complete"));
		expect(screen.queryByText('All done!')).toBeNull();
		expect(screen.getByText(/Instance ins-3 did not come back.*on the plans it had, and nothing was charged/))
			.toBeTruthy();
		expect(screen.getByRole('link', { name: 'Edit Cluster' }).getAttribute('href')).toBe('/org-1/clu-1/edit');
	});

	it('reports completion when the update it was opened for succeeded', async () => {
		clusterStatus = 'RUNNING';
		clusterInstances = settled;
		currentSearch = { workflow: 'wf-1' };
		lastWorkflow = scale('SUCCEEDED');
		mount();
		await waitFor(() => screen.getByText('All done!'));
	});

	it('reports neither success nor an earlier update’s failure when the read names another update', async () => {
		clusterStatus = 'RUNNING';
		clusterInstances = settled;
		currentSearch = { workflow: 'wf-2' };
		lastWorkflow = scale('UNDONE');
		mount();
		await waitFor(() => screen.getByText("We couldn't check how your update ended"));
		expect(screen.queryByText("Your cluster's update didn't complete")).toBeNull();
		expect(screen.queryByText('All done!')).toBeNull();
	});

	it('does not call it done when the outcome of the update it was opened for can’t be read', async () => {
		clusterStatus = 'RUNNING';
		clusterInstances = settled;
		currentSearch = { workflow: 'wf-1' };
		workflowReadFails = true;
		mount();
		await waitFor(() => screen.getByText("We couldn't check how your update ended"));
		expect(screen.queryByText('All done!')).toBeNull();
	});

	it('is not done while the update it was opened for still runs, before the cluster shows the hold', async () => {
		clusterStatus = 'RUNNING';
		clusterInstances = settled;
		currentSearch = { workflow: 'wf-1' };
		lastWorkflow = scale('RUNNING');
		mount();
		await waitFor(() => screen.getByText('Here we go!'));
		expect(screen.queryByText('All done!')).toBeNull();
	});

	it('does not call it done when the last outcome can’t be read, whatever opened the page', async () => {
		clusterStatus = 'RUNNING';
		clusterInstances = settled;
		workflowReadFails = true;
		mount();
		await waitFor(() => screen.getByText("We couldn't check how your update ended"));
	});

	it.each(['SCALE_CLUSTER', 'UPDATE_HARPER_VERSION'])('says our team stopped an abandoned %s job', async (type) => {
		clusterStatus = 'RUNNING';
		clusterInstances = settled;
		lastWorkflow = { ...scale('ABANDONED'), type };
		mount();
		await waitFor(() => screen.getByText("Your cluster's update was stopped"));
		expect(screen.queryByText('All done!')).toBeNull();
	});

	it('shows the failed cluster’s own screen, not its last update’s outcome', async () => {
		clusterStatus = 'FAILED';
		clusterInstances = settled;
		lastWorkflow = scale('UNDONE');
		mount();
		await waitFor(() => screen.getByText("Your cluster's update didn't finish"));
		// The outcome read lands after the first paint, and must not replace the screen.
		await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
		expect(screen.queryByText("Your cluster's update didn't complete")).toBeNull();
		expect(screen.getByText("Your cluster's update didn't finish")).toBeTruthy();
	});

	it('says an upgrade that was undone didn’t finish, and points at Version', async () => {
		clusterStatus = 'RUNNING';
		clusterInstances = settled;
		lastWorkflow = { ...scale('UNDONE'), type: 'UPDATE_HARPER_VERSION' };
		mount();
		await waitFor(() => screen.getByText("Your cluster's upgrade didn't finish"));
		expect(screen.getByRole('link', { name: 'Open Version' }).getAttribute('href')).toBe('/org-1/clu-1/edit/version');
	});

	it('says a paused update needs our team, not that it is still going', async () => {
		clusterWorkflowId = 'wf-1';
		lastWorkflow = scale('PAUSED', { pause: { reason: 'failed' } });
		mount();
		await waitFor(() => screen.getByText("Your cluster's update has stopped"));
		expect(screen.queryByText('Here we go!')).toBeNull();
	});

	it('keeps the old completion rule on a central manager that reports no workflow', async () => {
		clusterStatus = 'RUNNING';
		clusterInstances = settled;
		mount();
		await waitFor(() => screen.getByText('All done!'));
	});
});

describe('Scaling progress', () => {
	it("tells the progress bar how many instances the cluster's plans add up to", async () => {
		clusterPlans = [{ planId: 'p', regionId: 'oreg-1', quantity: 3 }, { planId: 'p', regionId: 'us-1' }];
		mount();
		await waitFor(() =>
			expect(screen.getByRole('meter', { name: 'progress' }).getAttribute('data-expected')).toBe(String(2 * 3 + 2))
		);
	});

	it('counts a catalog-only cluster without waiting on custom regions, even when that read fails', async () => {
		clusterPlans = [{ planId: 'p', regionId: 'us-1' }];
		organizationRegionsFail = true;
		mount();
		await waitFor(() =>
			expect(screen.getByRole('meter', { name: 'progress' }).getAttribute('data-expected')).toBe('2')
		);
	});
});
