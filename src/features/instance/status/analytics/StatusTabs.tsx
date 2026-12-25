import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { InstanceClientIdConfig, InstanceTypeConfig } from '@/config/instanceClientConfig';
import { ANALYTICS_QUERY_KEY_PREFIX } from '@/integrations/api/instance/status/getAnalytics';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { JobsTab } from '../jobs/JobsTab';
import { ShardOwnershipCard } from '../sharding/ShardOwnershipCard';
import {
	bucketChoicesOf,
	CUSTOM_RANGE,
	customRangeOf,
	type StatusSearch,
	type StatusTabId,
	validateStatusSearch,
	withCustomRange,
	withPreset,
} from '../statusSearch';
import { AnalyticsOnboardingHint } from './components/AnalyticsOnboardingHint';
import { TimeRangePicker } from './components/TimeRangePicker';
import { type AnalyticsContextValue, AnalyticsProvider } from './context/AnalyticsContext';
import { ChartZoomProvider } from './context/ChartZoomContext';
import {
	type CustomRange,
	DEFAULT_PRESET_ID,
	getPreset,
	resolveBucketMs,
	type TimePresetId,
} from './context/timePresets';
import { type AnalyticsCapability, useAnalyticsCapability } from './hooks/useAnalyticsCapability';
import { DatabaseTab } from './tabs/DatabaseTab';
import { HealthTab } from './tabs/HealthTab';
import { OverviewTab } from './tabs/OverviewTab';
import { ReplicationTab } from './tabs/ReplicationTab';
import { RequestsTab } from './tabs/RequestsTab';
import { StorageTab } from './tabs/StorageTab';
import { TrafficTab } from './tabs/TrafficTab';

interface Props {
	instanceParams: InstanceClientIdConfig & InstanceTypeConfig;
	isLocalStudio: boolean;
}

// Labels for the tab ids the route's search schema defines; `satisfies`
// keeps this list and STATUS_TAB_IDS from drifting apart.
const TAB_DEFS = [
	{ id: 'health', label: 'Health' },
	{ id: 'traffic', label: 'Traffic' },
	{ id: 'requests', label: 'Requests' },
	{ id: 'database', label: 'Database' },
	{ id: 'replication', label: 'Replication' },
	{ id: 'storage', label: 'Storage' },
	{ id: 'overview', label: 'Overview' },
	{ id: 'jobs', label: 'Jobs' },
] as const satisfies readonly { id: StatusTabId; label: string }[];

type TabId = StatusTabId;

/** Tabs that read no `get_analytics` data, so the capability probe neither gates nor redirects them. */
const ANALYTICS_FREE_TABS: ReadonlySet<TabId> = new Set(['overview', 'jobs']);

export function StatusTabs({ instanceParams, isLocalStudio }: Props) {
	// The capability probe only gates the analytics-backed chart tabs —
	// Overview reads get_status / get_system_information and must stay
	// usable even when get_analytics is failing (#1442). The tab strip
	// always renders; chart tab bodies swap to a probe / error notice.
	const capability = useAnalyticsCapability(instanceParams);

	return (
		<StatusTabsInner
			instanceParams={instanceParams}
			isLocalStudio={isLocalStudio}
			capability={capability}
		/>
	);
}

/** Explains a failed capability probe inside a chart tab's body and offers
 *  the Retry the hook promises. 401/403 get an auth-flavored message —
 *  "analytics unavailable" would misdirect the user toward the instance
 *  when their credentials are the problem. */
function AnalyticsUnavailableNotice({ capability }: { capability: AnalyticsCapability }) {
	return (
		<div role="alert" className="px-4 py-8 text-sm text-muted-foreground">
			{capability.isAuthError
				? (
					<>
						<p className="mb-1 font-medium text-foreground">Analytics request was not authorized.</p>
						<p>
							The Harper instance rejected <code>get_analytics</code>{' '}
							as unauthorized. Your credentials for this instance may have expired — re-enter them, then retry.
						</p>
					</>
				)
				: (
					<>
						<p className="mb-1 font-medium text-foreground">Analytics unavailable on this instance.</p>
						<p>
							The Harper instance returned an error from{' '}
							<code>get_analytics</code>. Check that the instance is reachable and that analytics is enabled, then
							retry.
						</p>
					</>
				)}
			<Button
				type="button"
				variant="defaultOutline"
				size="sm"
				className="mt-3"
				onClick={capability.retry}
				disabled={capability.isFetching}
			>
				{capability.isFetching ? 'Retrying…' : 'Retry'}
			</Button>
		</div>
	);
}

interface InnerProps extends Props {
	capability: AnalyticsCapability;
}

function StatusTabsInner({ instanceParams, isLocalStudio, capability }: InnerProps) {
	const navigate = useNavigate();
	// The route's validateSearch already normalized these; re-validating here
	// only narrows the `strict: false` typing to the same single source of
	// truth (statusSearch.ts) instead of hand-rolled casts.
	const raw = useSearch({ strict: false });
	// `jobsRefresh` is only Jobs' own interval; every navigation here passes it through unchanged.
	const search = useMemo(() => validateStatusSearch(raw as Record<string, unknown>), [raw]);
	const { tab, range, start, end, bucket } = search;
	const customRange = customRangeOf(search);
	const bucketMs = resolveBucketMs(bucketChoicesOf(search), bucket);
	// A custom range is a fixed piece of history: nothing may move it on a timer.
	const refreshMs = customRange ? 0 : search.refresh;

	// Where "Back to …" leads from a custom range. A link opened straight onto one has no preset to
	// remember, so it leads to the default.
	const [lastPreset, setLastPreset] = useState<{ id: TimePresetId; bucket: number }>(
		range === CUSTOM_RANGE ? { id: DEFAULT_PRESET_ID, bucket: 0 } : { id: range, bucket },
	);
	if (range !== CUSTOM_RANGE && (range !== lastPreset.id || bucket !== lastPreset.bucket)) {
		setLastPreset({ id: range, bucket });
	}

	// The analytics window is a fixed [start, end] snapshot baked into every
	// panel's query key, so "refresh" means sliding the window forward to a
	// new snapshot — re-fetching the old one could only return the same data.
	// `tick` bumps recompute the window below; the interval drives it when
	// auto-refresh is on, and the manual refresh button shares the same path.
	const [tick, setTick] = useState(0);
	const queryClient = useQueryClient();
	const lastRefreshRef = useRef(Date.now());
	const refresh = useCallback(() => {
		lastRefreshRef.current = Date.now();
		setTick((t) => t + 1);
	}, []);

	useEffect(() => {
		if (refreshMs <= 0) { return; }
		// `tick` in the deps restarts the interval on EVERY refresh (scheduled,
		// manual, or visibility catch-up), so the next scheduled tick is always
		// exactly refreshMs after the last actual refresh — no elapsed-time
		// bookkeeping and no double-fetch when refresh sources land close
		// together.
		void tick;
		// Tick guards:
		//  - hidden tab: fetching for an invisible dashboard is pure load on
		//    the customer's Harper; the visibility handler below catches up
		//    once on return if at least one full period elapsed.
		//  - in-flight: when Harper is slower than the cadence, sliding the
		//    window again would key a fresh POST batch on top of the running
		//    one (new key = no dedupe); skip until the current batch settles.
		//    Scoped to this instance so another instance's open Status page
		//    can't starve our refresh cadence.
		const canTick = () =>
			!document.hidden
			&& queryClient.isFetching({ queryKey: [ANALYTICS_QUERY_KEY_PREFIX, instanceParams.entityId] }) === 0;
		const intervalId = setInterval(() => {
			if (canTick()) { refresh(); }
		}, refreshMs);
		const onVisibilityChange = () => {
			if (canTick() && Date.now() - lastRefreshRef.current >= refreshMs) { refresh(); }
		};
		document.addEventListener('visibilitychange', onVisibilityChange);
		return () => {
			clearInterval(intervalId);
			document.removeEventListener('visibilitychange', onVisibilityChange);
		};
	}, [refreshMs, refresh, queryClient, tick, instanceParams.entityId]);

	const updateSearch = useCallback((next: StatusSearch) => void navigate({ to: '.', search: next }), [navigate]);

	const updateCustomRange = useCallback((next: CustomRange) => {
		updateSearch(withCustomRange(search, next));
	}, [updateSearch, search]);

	const updatePreset = useCallback((id: TimePresetId) => {
		const goingBack = search.range === CUSTOM_RANGE && id === lastPreset.id;
		updateSearch(withPreset(search, id, goingBack ? lastPreset.bucket : 0));
	}, [updateSearch, search, lastPreset]);

	// The range's default is stored as 0 so it stays out of the URL.
	const updateBucketMs = useCallback((ms: number) => {
		updateSearch({ ...search, bucket: ms === bucketChoicesOf(search).bucketMs ? 0 : ms });
	}, [updateSearch, search]);

	const updateTab = useCallback((id: TabId) => updateSearch({ ...search, tab: id }), [updateSearch, search]);

	const updateRefreshMs = useCallback((ms: number) => updateSearch({ ...search, refresh: ms }), [updateSearch, search]);

	// When the probe fails while a chart tab is selected, land on Overview so
	// the page opens on live data instead of an error. One-shot per failure —
	// mark the error handled even when already on Overview, or the first
	// click into a chart tab would bounce straight back; the user can always
	// visit chart tabs to see the unavailable notice and its Retry button.
	const landedOnOverviewRef = useRef(false);
	useEffect(() => {
		if (!capability.error) {
			landedOnOverviewRef.current = false;
			return;
		}
		if (landedOnOverviewRef.current) { return; }
		landedOnOverviewRef.current = true;
		if (!ANALYTICS_FREE_TABS.has(tab)) {
			void navigate({
				to: '.',
				search: { ...search, tab: 'overview' },
				replace: true,
			});
		}
	}, [capability.error, tab, navigate, search]);

	// The window snapshot lives in its own memo keyed ONLY on the range, the
	// resolution and the refresh tick. Nothing else may mint a new window: it is
	// baked into every panel's query key, so an extra dep (e.g. `tab`) would
	// re-key every query on that dep's changes and defeat useAnalyticsRecords'
	// staleTime-Infinity cache that makes tab flips instant. A resolution change
	// re-keys every query anyway, so it slides the window to now like a refresh.
	// The window carries its resolution so the pipeline folds onto the same
	// lattice Harper bucketed to (`renderBucketMs`).
	const timeRange = useMemo(() => {
		// `tick` participates in memo deps so every refresh (interval or manual)
		// produces a fresh window even if the user did not change presets.
		void tick;
		const now = Date.now();
		if (range !== CUSTOM_RANGE) {
			return { startTime: now - getPreset(range).durationMs, endTime: now, bucketMs };
		}
		return { startTime: start, endTime: customRangeCutOff(start, end, now), bucketMs };
	}, [range, start, end, bucketMs, tick]);

	// A custom range whose cut-off no longer moves gives the same window and so the same cached queries.
	// Reading those again picks up rows Harper stored late.
	const refreshNow = useCallback(() => {
		if (range === CUSTOM_RANGE && timeRange.endTime === customRangeCutOff(start, end, Date.now())) {
			void queryClient.invalidateQueries({ queryKey: [ANALYTICS_QUERY_KEY_PREFIX, instanceParams.entityId] });
		} else {
			refresh();
		}
	}, [range, start, end, timeRange.endTime, queryClient, instanceParams.entityId, refresh]);

	const ctxValue = useMemo<AnalyticsContextValue>(() => ({
		timeRange,
		bucketMs,
		instanceParams,
		// Crosshair/tooltip sync is scoped to one instance's current tab —
		// panels on a tab share an x-domain, other tabs/instances don't.
		// Tab switches change only this syncId; the window above stays put.
		syncId: `${instanceParams.entityId}:${tab}`,
	}), [timeRange, bucketMs, instanceParams, tab]);

	const showTimePicker = !ANALYTICS_FREE_TABS.has(tab);
	const picker = showTimePicker
		? (
			<TimeRangePicker
				presetId={range === CUSTOM_RANGE ? lastPreset.id : range}
				onPresetChange={updatePreset}
				customRange={customRange}
				onCustomRangeChange={updateCustomRange}
				bucketMs={bucketMs}
				onBucketChange={updateBucketMs}
				refreshMs={refreshMs}
				onRefreshChange={updateRefreshMs}
				onManualRefresh={refreshNow}
			/>
		)
		: null;

	// Chart tabs need get_analytics; substitute their bodies while the probe
	// is pending / failed. Overview renders unconditionally below.
	const chartBody = (content: ReactNode) => {
		if (capability.isLoading) {
			return (
				<div role="status" aria-live="polite" className="px-4 py-8 text-sm text-muted-foreground">
					Checking analytics availability…
				</div>
			);
		}
		if (capability.error) {
			return <AnalyticsUnavailableNotice capability={capability} />;
		}
		return (
			<ChartZoomProvider zoomTo={updateCustomRange}>
				<TabBody picker={picker}>{content}</TabBody>
			</ChartZoomProvider>
		);
	};

	return (
		<AnalyticsProvider value={ctxValue}>
			<Tabs value={tab} onValueChange={(v) => updateTab(v as TabId)} className="px-4 py-2">
				{
					/* Hint applies to chart interactions; hide it on the tabs that
				    have none of those affordances. */
				}
				{!ANALYTICS_FREE_TABS.has(tab) && !capability.isLoading && !capability.error && <AnalyticsOnboardingHint />}
				{
					/*
					 * Tab strip layout:
					 *   md+   →  horizontal Radix tab strip (no wrap, scrolls horizontally
					 *            if cramped) on the left; sub-toolbar inside each tab
					 *            renders the time-range picker so it stays sticky with
					 *            the chart it controls.
					 *   <md   →  Radix Tabs cannot collapse, so we render a Select for
					 *            tab navigation; the Tabs.List remains hidden but kept
					 *            mounted so TabsContent stays bound to value.
					 */
				}
				<div className="md:hidden mb-3">
					<Select value={tab} onValueChange={(v) => updateTab(v as TabId)}>
						<SelectTrigger className="w-full" aria-label="Select status tab">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{TAB_DEFS.map((t) => <SelectItem key={t.id} value={t.id}>{t.label}</SelectItem>)}
						</SelectContent>
					</Select>
				</div>
				<TabsList className="hidden md:inline-flex max-w-full overflow-x-auto mb-4">
					{TAB_DEFS.map((t) => <TabsTrigger key={t.id} value={t.id}>{t.label}</TabsTrigger>)}
				</TabsList>

				<TabsContent value="health">
					{chartBody(<HealthTab />)}
				</TabsContent>
				<TabsContent value="traffic">
					{chartBody(<TrafficTab />)}
				</TabsContent>
				<TabsContent value="requests">
					{chartBody(<RequestsTab />)}
				</TabsContent>
				<TabsContent value="database">
					{chartBody(<DatabaseTab />)}
				</TabsContent>
				<TabsContent value="replication">
					{chartBody(<ReplicationTab />)}
					{/* Outside chartBody: it reads cluster_status, not get_analytics, and the time picker doesn't apply to it. */}
					<ShardOwnershipCard instanceParams={instanceParams} className="mt-4" />
				</TabsContent>
				<TabsContent value="storage">
					{chartBody(<StorageTab />)}
				</TabsContent>
				<TabsContent value="overview">
					<OverviewTab instanceParams={instanceParams} isLocalStudio={isLocalStudio} />
				</TabsContent>
				<TabsContent value="jobs">
					<JobsTab instanceParams={instanceParams} />
				</TabsContent>
			</Tabs>
		</AnalyticsProvider>
	);
}

/** A custom range that is still running is drawn up to now: past that there is nothing to draw, and the KPI
 *  deltas would compare the part that has passed with a whole earlier window. */
function customRangeCutOff(start: number, end: number, now: number): number {
	return start < now ? Math.min(end, now) : end;
}

/** Wrap each chart-bearing tab with a sticky sub-toolbar so the time-range
 *  picker stays in view as the user scrolls past long panel grids. The
 *  picker is colocated with the data it controls instead of the tab strip
 *  so its scope is unambiguous. */
function TabBody({ picker, children }: { picker: React.ReactNode; children: React.ReactNode }) {
	return (
		<>
			{picker && (
				<div className="sticky top-0 z-10 -mx-4 px-4 py-2 mb-3 bg-background border-b border-border shadow-sm flex items-center justify-end gap-2">
					{picker}
				</div>
			)}
			{children}
		</>
	);
}
