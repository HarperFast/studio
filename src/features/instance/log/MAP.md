# Logs

- `DESIGN.md` → the URL contract: the bookmark (`?log=`), its accepted fields, what one opens and who builds them (nobody yet), and `?application=`, what it finds and misses.
- `index.tsx` → `Logs` scopes the view to the entity and validated link (a bookmark, or an application to search for); `LogsExplorer` owns filters, expanded entries, live following, and existing log-link targets.
- `LogsDataTable.tsx` → controlled expansion and compact occurrence identities, column visibility and resizing, timestamp order.
- `components/LogDetails.tsx` → selectable full message and metadata; `components/LogTimestamp.tsx` formats local timestamps with a live relative age and exact UTC on hover.
- `components/DownloadLogsMenu.tsx`, `lib/exportLogs.ts` → existing Text/JSON exports for the visible slice.
- `components/ApplicationLogNote.tsx` → what the search for an application's name finds in the file shown, and the button that searches the other file.
- `components/LogsFiltersForm.tsx` → server-side source, limit, severity and absolute-date controls.
- `logView.ts` → time-range conversion, validated link targets, the bookmark fingerprint (`logFingerprint`), an application link's search (`applicationFilters`).
- `test/logLinks.ts` → `buildLogLink`, the tests' bookmark builder; it uses `logFingerprint`, never a copy.
- `routes.ts` → logs route and search validation for local, cluster and instance layouts.
- `hooks/useLogViewport.ts` → retains reading context while live rows keep arriving, preserves a visible row anchor, and follows the live edge or jumps back to it.
- `hooks/useInstanceLogs.ts` → existing SSE transport with polling fallback; snapshots and streamed entries share deduplication.
- `hooks/mergeReadLogs.ts` → compact, exact content identities with weak ownership and occurrence-preserving snapshot/tail reconciliation.
- `hooks/streamReducer.ts`, `hooks/useSupportsLogSSE.ts` → stream buffering and direct-connection capability.
- Interaction coverage: `Logs.test.tsx`, `hooks/useLogViewport.test.tsx`, `hooks/useInstanceLogs.test.tsx`, and `e2e/tests/logs.anon.spec.ts`.

- `src/integrations/api/instance/status/getReadLog.ts` → relative tail reads with client cutoff; bounded context pagination follows Harper’s forward-scan selection and fails explicitly when its scan budget is exhausted.
