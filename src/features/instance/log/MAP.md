# Logs

- `DESIGN.md` → the bookmark URL contract (`?log=`): accepted fields, what a link opens, and who builds links (nobody yet).
- `index.tsx` → `Logs` scopes the view to the entity and validated link; `LogsExplorer` owns filters, expanded entries, live following, and existing log-link targets.
- `components/LogResults.tsx`, `hooks/useLogResults.ts` → the table with the gestures that hold a reader's place, and the expanded entries behind it. The Logs page and the Applications log panel both render through these.
- `LogsDataTable.tsx` → controlled expansion and compact occurrence identities, column visibility and resizing, timestamp order; `compact` is its form for the Applications log panel.
- `components/LogDetails.tsx` → selectable full message and metadata; `components/LogTimestamp.tsx` formats local timestamps with a live relative age and exact UTC on hover.
- `components/DownloadLogsMenu.tsx`, `lib/exportLogs.ts` → existing Text/JSON exports for the visible slice.
- `components/LogsFiltersForm.tsx` → server-side source, limit, severity and absolute-date controls.
- `logView.ts` → time-range conversion, validated link targets, the bookmark fingerprint (`logFingerprint`).
- `test/logLinks.ts` → `buildLogLink`, the tests' bookmark builder; it uses `logFingerprint`, never a copy.
- `routes.ts` → logs route and search validation for local, cluster and instance layouts.
- `hooks/useLogViewport.ts` → retains reading context while live rows keep arriving, preserves a visible row anchor, and follows the live edge or jumps back to it.
- `hooks/useInstanceLogs.ts` → existing SSE transport with polling fallback; snapshots and streamed entries share deduplication. Options for the Applications log panel: never stream, read beside the stream, report its own failures.
- `hooks/mergeReadLogs.ts` → compact, exact content identities with weak ownership and occurrence-preserving snapshot/tail reconciliation.
- `hooks/streamReducer.ts`, `hooks/useSupportsLogSSE.ts` → stream buffering and direct-connection capability.
- Interaction coverage: `Logs.test.tsx`, `hooks/useLogViewport.test.tsx`, `hooks/useInstanceLogs.test.tsx`, and `e2e/tests/logs.anon.spec.ts`.

- `src/integrations/api/instance/status/getReadLog.ts` → relative tail reads with client cutoff; bounded context pagination follows Harper’s forward-scan selection and fails explicitly when its scan budget is exhausted.
