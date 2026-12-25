# Status Tab — Analytics Architecture

The instance Status tab is a spec-driven analytics dashboard built on top of Harper's `get_analytics` operation. This doc covers the shipped architecture; consult the linked source files for current code.

## Tabs

`Health → Traffic → Requests → Database → Replication → Storage → Overview → Jobs` (Health is the default landing tab).

Tab, time range and resolution are mirrored to `?tab=&range=&bucket=&refresh=&jobsRefresh=` so URLs are shareable; `bucket` is left out at the range's default and resets when the range changes. `range=custom&start=<ms>&end=<ms>` is a fixed window of up to 30 days (`isCustomRange` in `timePresets.ts`; anything else falls back to the default preset). It never slides and pauses both refresh intervals without changing them. One that is still running is drawn up to now, and only a refresh or a change of resolution moves that cut-off. Below `md` the tab strip collapses to a `Select`. The time-range picker is a sticky sub-toolbar inside each chart tab (hidden on Overview and Jobs, which has its own toolbar).

## Data Path

All analytics data flows through one query:

- **Transport:** `instanceClient.post('/', { operation: 'get_analytics', metric, start_time, end_time, conditions?, bucket_ms? })`. **No SQL, no new endpoints.**
- **Query options:** `getRawAnalyticsQueryOptions` in `src/integrations/api/instance/status/getAnalytics.ts`. Query key is instance-scoped: `[ANALYTICS_QUERY_KEY_PREFIX, instanceId, metric, startTime, endTime, bucketMs, conditions]`.
- **Resolution:** the time-range picker offers each range the bucket sizes that draw 24 to 720 points (`resolutions` in `timePresets.ts`), sent as `bucket_ms`. Harper 5.5 and later fold rows to it (HarperFast/harper#5181): one mean row per bucket, node and series, with `bucketRows` counting the rows folded. `getRawAnalytics` places those rows at their bucket's start, and `foldedRowCount` turns a mean `count` back into a total wherever a count weighs something. Headlines that read "now" (KPI tiles, the table-size snapshot) fetch the newest stretch raw (`useNewestRows`), since the newest bucket is an average. A per-second rate (the `rate` transform, request rate) is a chart point's total over the time that point covers, per stored series, not each row's rate while its series was active (`pipeline/ratePoints.ts`). Where the window cuts a point, a series one row short of the cut span still reads as active throughout, since the newest row may not be written yet; a series idle in that time reads up to one row high there.
- **Adapter:** `useAnalyticsRecords` in `src/features/instance/status/analytics/hooks/`. Passes rows through as the adapter returns them (each spec's `timestamp:` field decides which column drives the x-axis), surfaces a `missingFields` schema-drift signal, and applies per-spec startup jitter so concurrent specs don't refire in lockstep.
- **Capability probe:** `useAnalyticsCapability` runs one cheap probe per instance on mount. While loading, the Status tab shows an inline message; on error, it surfaces an "analytics unavailable" message (no legacy fallback).
- **Cap:** a bucketed response over 50 000 rows is fetched again at a coarser bucket; a raw one (Harper before 5.5) keeps its newest 50 000 rows. Both log a console warning.

## Jobs tab

Jobs lists Harper's background jobs (CSV/S3 loads, exports, bulk deletes, backups) from `search_jobs_by_start_date` — `src/features/instance/status/jobs/` plus `src/integrations/api/instance/status/searchJobs.ts`. It reads no `get_analytics`, so like Overview it sits in `ANALYTICS_FREE_TABS` in `StatusTabs.tsx`: the capability probe neither gates its body nor redirects a `?tab=jobs` deep link.

- **Its own poll, not the window tick.** The analytics tick bakes `[start, end]` into every key; Jobs keys on a preset's _width_ and computes the bounds in the query function, polling with `pollUnlessForbidden(jobsRefresh)` so a 403 stops the timer. It shares the `range` search param and the option lists, but not `TimeRangePicker`, whose resolution picker and freshness stamp describe analytics queries only. The StatusTabs tick keeps running on Jobs on purpose: stopping it would leave the charts on a stale window when the user switches back.
- **Auto-refresh off by default, in its own param.** Each poll makes Harper run an unlimited `select * from system.hdb_job` over the window (harper `server/jobs/jobs.ts`), so Jobs fetches when it opens and on Refresh now, and polls only on an interval picked for it — not on refocus or reconnect either while off. That interval is `jobsRefresh`, not the charts' `refresh`: one value cannot default to 60s on the charts and to off on Jobs without a tab switch either starting Jobs polling or resetting the charts' choice. Every navigation carries both unchanged. Push updates are HarperFast/harper#3179.
- **Unbounded by the server.** The operation takes no limit or cursor, so every poll fetches the whole window. Jobs therefore offers windows up to 7 days (a `range=30d` link reads as 7 days there) and lists a custom range whole, since that one is never polled, and renders at most `MAX_RENDERED_JOBS` of the newest rows, saying how many it held back.
- **Per node.** `hdb_job` is a non-replicating system table (harper `resources/databases.ts`), so a cluster route lists the jobs of whichever node its request reached, and says so.
- **Super user only, by the role catalog's rule.** The operation is `requires_su`; `canListJobs` honours an allowlist grant only where the role editor's `gateVerdict` says a listing grants it for the instance's version band (5.3.0-beta.3 on), so the tab and the role editor never disagree. The version comes from the `registration_info` the instance route already loaded; if a refetch of it fails, a listed grant is tried rather than refused, and a 403 shows the same explanation.

The import modal's CSV progress toast uses the same job records: `waitForJob` reports each poll through `onUpdate`, and the toast is settled from `useImportDataMutation`'s own callbacks, which still run after the modal unmounts. Harper writes nothing to a job between starting and finishing it, so the toast shows state and elapsed time, never a percentage.

## Pipeline + Primitives

Ported from the analytics-viz project. Key directories under `src/features/instance/status/analytics/`:

- `pipeline/` — declarative `MetricSpec` definitions per metric (`cpu-usage`, `bytes-sent`, `replication-latency`, `connections`, …) plus the runner (`pipeline.ts`) that buckets records by `(dimension, time, node)`, applies temporal/cross-node aggregators, and emits `SeriesData`. Derived metrics (`error-rate`, `request-rate`, `transaction-log-growth`, `mqtt-traffic-*`) live in `pipeline/derived/`.
- `primitives/` — Recharts wrappers (`LineChart`, `StackedAreaChart`, `SmallMultiples`, `HeatmapMatrix`, `DimensionChipRow`, `DimensionCombobox`) plus the dispatcher `MetricRenderer`. Tooltip surfaces use the shared `tooltipStyle.ts` so every chart matches Studio's `--popover` surface.
- `primitives/DragToZoom.tsx` — goes inside each time chart, in any order (it has its own z-index layer), and turns a drag into a custom range. The page's `ChartZoomProvider` supplies what a zoom does; without one, as on a component's page (`extensions/content/SectionsContent.tsx`), a chart has no drag. A chart in a dialog sits in `CloseOnChartZoom`, so zooming shows the page's new range.
- `tabs/` — one file per tab. Most cards go through `MetricPanel`, which wraps `MetricRenderer` in a `<PanelErrorBoundary>` so a single broken spec can't tank the whole tab. Storage and Connections use bespoke panels.

## Styling

Studio's `--background` is brand-purple, so chart-surface tokens (`--chart-bg`, `--chart-grid`, `--chart-axis`, `--chart-tooltip-bg`, `--chart-tooltip-fg`) resolve against `--card` instead, and chart tooltips share the `--popover` surface used by Studio's `HoverCard` / `Tooltip`. The ported analytics-viz primitives reference semantic aliases (`--color-text-secondary`, `--color-error`, `--color-warning`, …) which are mapped onto Studio tokens in the `@theme inline` block of `src/index.css`.

Series colors use analytics-viz's stable node/type palettes (`lib/nodeColors.ts`, `lib/colorAllocators/`), keyed so a node keeps the same hue across tabs.

## Reliability + Performance

- **Error isolation:** every panel is wrapped in `PanelErrorBoundary` with a `resetKey` keyed to the time-range stamp, so changing the window automatically retries panels that errored on stale data.
- **Refetch discipline:** a window is a fixed snapshot in every panel's query key, so `staleTime: Infinity`, `refetchOnWindowFocus: false` and `refetchOnReconnect: false`; refresh slides the window to a new key instead of refetching. While a new window loads, a panel keeps the previous window's rows if they cover at least half of it, and otherwise shows its loading skeleton (`hooks/useAnalyticsRecords.ts`).
- **Aggregator safety:** `Math.max/min` on per-bucket samples uses a reducer instead of argument spread (the spread form `RangeError`s past ~125 k values on V8).
- **PNG export:** `lib/chartExport.ts` captures only the chart body (not the title-bar action buttons) via `html-to-image`; backgrounds are resolved by walking up the DOM so dark-mode panels export as dark, not white.

## Testing

- Ported pipeline tests live in `__tests__/pipeline/` (per-spec correctness, time bucketing, transforms, confidence gating).
- Adapter tests cover schema-drift detection, missing-field empty states, instance-scoped cache keys, and conditions-in-key.
- Per-tab RTL smoke tests in `__tests__/tabs/` mount each tab against fixture data and assert no thrown errors plus at least one `<svg>` per spec.

## Out of Scope

- Server-side Harper changes
- New transports or SQL
- Playwright E2E (follow-up)
