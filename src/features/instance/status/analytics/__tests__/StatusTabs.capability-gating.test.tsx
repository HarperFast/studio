// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnalyticsCapability, AnalyticsProblem } from '../hooks/useAnalyticsCapability';

// Regression coverage for #1442: a failed get_analytics capability probe used
// to blank the WHOLE Status page — including Overview, which reads
// get_status / get_system_information and doesn't need analytics. The probe
// now gates only the chart tab bodies; the tab strip and Overview always
// render, and the chart tab the user opened stays open with a notice in place
// of its charts (#1486). AnalyticsProblemNotice.test.tsx covers what each
// notice says.

vi.mock('../hooks/useAnalyticsRecords', () => ({
	useAnalyticsRecords: () => ({
		data: [],
		isLoading: false,
		isError: false,
		error: null,
		isEmpty: true,
		fieldKeys: new Set<string>(),
		missingFields: [],
		refetch: vi.fn(),
	}),
}));

// Mutable capability so each test can drive loading / error / auth states.
let mockCapability: AnalyticsCapability;
vi.mock('../hooks/useAnalyticsCapability', async (importOriginal) => ({
	...await importOriginal<typeof import('../hooks/useAnalyticsCapability')>(),
	useAnalyticsCapability: () => mockCapability,
}));

// Overview's real body suspends on get_status; stub it so these tests assert
// "Overview renders" without plumbing status fixtures.
vi.mock('../tabs/OverviewTab', () => ({
	OverviewTab: () => <div data-testid="overview-content">overview content</div>,
}));

vi.mock('../../jobs/JobsTab', () => ({
	JobsTab: () => <div data-testid="jobs-content">jobs content</div>,
}));

vi.mock('../../sharding/ShardOwnershipCard', () => ({
	ShardOwnershipCard: () => <div data-testid="shard-ownership">shard ownership</div>,
}));

let currentSearch: Record<string, unknown> = {};
const navigateMock = vi.fn(async (opts: { search?: unknown }) => {
	if (typeof opts.search === 'object' && opts.search !== null) {
		currentSearch = { ...(opts.search as Record<string, unknown>) };
	} else {
		currentSearch = {};
	}
});
vi.mock('@tanstack/react-router', () => ({
	useSearch: () => currentSearch,
	useNavigate: () => navigateMock,
	useParams: () => ({}),
	Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));
vi.mock('@/hooks/usePermissions', () => ({ useInstanceManagePermission: () => true }));

const PICKER = 'Time range';
const HINT = /Click a legend entry to isolate one node/;
const CHECK_FAILED: AnalyticsProblem = { kind: 'check-failed', error: new Error('analytics exploded') };

beforeEach(() => {
	currentSearch = {};
	navigateMock.mockClear();
	mockCapability = { supported: true, isLoading: false, isFetching: false, retry: vi.fn() };
	Object.defineProperty(window, 'matchMedia', {
		writable: true,
		configurable: true,
		value: vi.fn().mockImplementation((query: string) => ({
			matches: false,
			media: query,
			onchange: null,
			addEventListener: vi.fn(),
			removeEventListener: vi.fn(),
			addListener: vi.fn(),
			removeListener: vi.fn(),
			dispatchEvent: vi.fn(),
		})),
	});
});

import { StatusTabs } from '../StatusTabs';

const instanceParams = {
	instanceClient: { post: vi.fn(async () => ({ data: [] })) } as never,
	entityId: 'inst-A' as never,
	entityType: 'instance' as const,
};

function ui(client: QueryClient) {
	return (
		<QueryClientProvider client={client}>
			<StatusTabs instanceParams={instanceParams} isLocalStudio={false} />
		</QueryClientProvider>
	);
}

function mount() {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false, gcTime: 0 } },
	});
	const view = render(ui(client));
	// `rerenderSame` re-renders the identical tree (e.g. after mutating
	// `currentSearch` to simulate a route change) without remounting.
	return { ...view, rerenderSame: () => view.rerender(ui(client)) };
}

afterEach(() => {
	cleanup();
});

describe('StatusTabs capability gating (#1442)', () => {
	it('still renders the Overview tab content when the capability probe errors', () => {
		mockCapability = {
			supported: false,
			problem: CHECK_FAILED,
			isLoading: false,
			isFetching: false,
			retry: vi.fn(),
		};
		currentSearch = { tab: 'overview' };
		mount();

		expect(screen.getByTestId('overview-content')).toBeTruthy();
		// The tab strip stays usable — all 8 tabs are present, not an error wall.
		expect(screen.getAllByRole('tab')).toHaveLength(8);
		expect(navigateMock).not.toHaveBeenCalled();
	});

	it.each(['health', 'traffic', 'storage'])(
		'stays on the %s tab when the probe fails, with the notice in place of its charts',
		async (tab) => {
			mockCapability = {
				supported: false,
				problem: CHECK_FAILED,
				isLoading: false,
				isFetching: false,
				retry: vi.fn(),
			};
			currentSearch = { tab };
			await act(async () => {
				mount();
			});

			expect(navigateMock).not.toHaveBeenCalled();
			expect(screen.getByRole('alert').textContent).toContain("Couldn't check analytics");
			expect(screen.queryByLabelText(PICKER)).toBeNull();
			expect(screen.queryByText(HINT)).toBeNull();
		},
	);

	it('opens Overview from the notice, keeping the other choices in the URL', () => {
		mockCapability = {
			supported: false,
			problem: CHECK_FAILED,
			isLoading: false,
			isFetching: false,
			retry: vi.fn(),
		};
		currentSearch = { tab: 'health', refresh: 300_000, jobsRefresh: 30_000 };
		mount();

		fireEvent.click(screen.getByRole('button', { name: 'Open Overview' }));
		expect(currentSearch).toMatchObject({ tab: 'overview', refresh: 300_000, jobsRefresh: 30_000 });
	});

	it('puts the notice above the charts when Harper still answers, so older recordings stay in reach', () => {
		mockCapability = {
			supported: true,
			problem: { kind: 'off', aggregatePeriod: -1 },
			isLoading: false,
			isFetching: false,
			retry: vi.fn(),
		};
		currentSearch = { tab: 'health' };
		mount();

		expect(screen.getByText('Analytics is turned off')).toBeTruthy();
		expect(screen.getByLabelText(PICKER)).toBeTruthy();
		expect(screen.queryByText(HINT)).toBeNull();
	});

	it('shows the charts and the hint alone when there is no problem', () => {
		currentSearch = { tab: 'health' };
		mount();

		expect(screen.queryByRole('alert')).toBeNull();
		expect(screen.getByLabelText(PICKER)).toBeTruthy();
		expect(screen.getByText(HINT)).toBeTruthy();
	});

	it('disables the Retry button and shows progress while the probe refetch is in flight', () => {
		mockCapability = {
			supported: false,
			problem: CHECK_FAILED,
			isLoading: false,
			isFetching: true,
			retry: vi.fn(),
		};
		currentSearch = { tab: 'health' };
		mount();

		const button = screen.getByRole('button', { name: 'Checking…' }) as HTMLButtonElement;
		expect(button.disabled).toBe(true);
	});

	it('shows the unavailable notice in a chart tab and the Retry button invokes retry()', () => {
		const retry = vi.fn();
		mockCapability = {
			supported: false,
			problem: CHECK_FAILED,
			isLoading: false,
			isFetching: false,
			retry,
		};
		currentSearch = { tab: 'health' };
		mount();

		expect(screen.getByText("Couldn't check analytics")).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
		expect(retry).toHaveBeenCalledTimes(1);
	});

	it('shows shard ownership on Replication beside the unavailable notice, since it reads no analytics', async () => {
		mockCapability = {
			supported: false,
			problem: CHECK_FAILED,
			isLoading: false,
			isFetching: false,
			retry: vi.fn(),
		};
		currentSearch = { tab: 'overview' };
		const view = mount();
		await act(async () => {});

		currentSearch = { tab: 'replication' };
		await act(async () => {
			view.rerenderSame();
		});
		expect(screen.getByText("Couldn't check analytics")).toBeTruthy();
		expect(screen.getByTestId('shard-ownership')).toBeTruthy();
	});

	it('keeps a Jobs deep link on Jobs when the probe fails, since Jobs reads no analytics', async () => {
		mockCapability = {
			supported: false,
			problem: CHECK_FAILED,
			isLoading: false,
			isFetching: false,
			retry: vi.fn(),
		};
		currentSearch = { tab: 'jobs' };
		await act(async () => {
			mount();
		});

		expect(screen.getByTestId('jobs-content')).toBeTruthy();
		expect(screen.queryByText("Couldn't check analytics")).toBeNull();
		expect(navigateMock).not.toHaveBeenCalled();
	});

	it('renders Jobs immediately while the probe is still loading', () => {
		mockCapability = { supported: false, isLoading: true, isFetching: true, retry: vi.fn() };
		currentSearch = { tab: 'jobs' };
		mount();

		expect(screen.getByTestId('jobs-content')).toBeTruthy();
		expect(screen.queryByText('Checking analytics availability…')).toBeNull();
	});

	it('renders Overview immediately while the probe is still loading', () => {
		mockCapability = { supported: false, isLoading: true, isFetching: true, retry: vi.fn() };
		currentSearch = { tab: 'overview' };
		mount();

		expect(screen.getByTestId('overview-content')).toBeTruthy();
	});

	it('shows a probe-pending placeholder in chart tabs while loading', () => {
		mockCapability = { supported: false, isLoading: true, isFetching: true, retry: vi.fn() };
		currentSearch = { tab: 'health' };
		mount();

		expect(screen.getByText('Checking analytics availability…')).toBeTruthy();
		expect(navigateMock).not.toHaveBeenCalled();
	});
});
