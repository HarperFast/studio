# Databases browse — design notes

## The grid's `data === undefined` means a list query is in flight

[`TableView`](components/TableView.tsx) shows its spinner for as long as `data` is `undefined`, and
the empty panel only once it's an array. It can't tell "still fetching" from "nothing will ever be
fetched", so [`DatabaseTableView`](components/DatabaseTableView.tsx) owns the other half. While the
schema is still loading, both list queries (`search_by_value` / `search_by_conditions`) are held
back and the spinner is correct. Once the schema has arrived, any gate that still withholds both
must hand the grid a settled array and an `EmptyResultSet` that explains why.

Both queries are gated on the table having a primary key. They page, sort and address records by
it. A table a component created with `ensureTable({ attributes: [] })` describes with none
(`attributes: []`, no `primary_key` / `hash_attribute`). Such tables exist in the field on 4.7, and
until #1748 they spun forever with no request behind the spinner. A new gate on those queries owes
the same settled answer. Pinned by
[`DatabaseTableView.noPrimaryKey.test.tsx`](components/DatabaseTableView.noPrimaryKey.test.tsx),
which keeps the grid and React Query real.

Adding a key later is no remedy. 4.x keeps the table's original nameless key, and 5.x refuses the
change once the table holds records (HarperFast/harper#2480). Dropping and recreating the table
deletes the records, and this view disables Export for it. So the panel's only advice is to copy the
records into a new table that has a primary key.

The grid's `hasPrimaryKey` reads true until a describe arrives, so that the spinner covers the
schema load. Add Records, Import and Export need the key itself, so they wait for a describe
that names one (`hasKnownPrimaryKey`, in the toolbar and in
[`TableContextMenuItems`](components/TableContextMenuItems.tsx), the tree and overview menus). A
table nothing has described yet gets the same answer as one without a key, rather than an Export
that then reports "no primary key found" (#1941). The menus' Drop Table waits for the map to hold
the table too: one the map no longer holds may already have been dropped. The table view needs no
such gate, because `resolveDatabasesRedirect` leaves a table the map no longer holds. Browse reads
the describe map, the schema-relationship map and the schema-file map by database and table name only through
[`describedTable.ts`](functions/describedTable.ts), which takes their own keys, so a table named like
an `Object.prototype` member (`constructor`, `toString`) is never found there by mistake.

A Radix menu item runs its `onClick` even while it is disabled, and only CSS keeps a pointer off it,
so an item that can be disabled takes its action through `onSelect`, which Radix gates.

`$id` is not a stand-in key. These are live-probe observations on `harperdb:4.7.36` and
`harper-pro:5.2.13` (2026-09), not covered by a test here:

- `search_by_value` on `$id` with `'*'` lists the rows, but only unsorted and unfiltered.
- Sorting or matching on `$id` returns 404 `$id is not a defined attribute`.
- `search_by_id` with `$id` in `get_attributes` returns a `TypeError` body.
- `update` is rejected.
- A record written with a `$id` field keeps it as ordinary data, which shadows the real key in
  reads.

## A filtered result set has no count

`search_by_conditions` answers with a bare array -- nothing says how many records the filter matched
-- and the table's own count (`describe_table`, or the exact count) describes the whole table. So
the footer must never page a filtered list by that count: under a filter it read "Page 1 of 3" for
15 matches and offered empty pages (#1253). Instead the filtered query asks for one record past the
page ([`getSearchByConditionsPage`](../../../integrations/api/instance/database/getSearchByConditions.ts))
and [`TablePagination`](components/TablePagination.tsx) pages by whether it came back. The total is
stated only once the page that ends the result set is on screen (`uncountedTotal`). The unfiltered
list keeps paging by the table count.

Past the last record of a full unfiltered page, the row editor's Next doesn't go by that count. It
probes the next page, and an empty answer proves the page it came from is the last (`knownLastPage`
in [`DatabaseTableView`](components/DatabaseTableView.tsx)). The proof is about how many records the
table holds, so it carries a count and whether that count is an estimate: the one the step set out
with, replaced by each count the proof survives. A count that grows from it retires the proof
(#1940). A count that first arrives, or shrinks, keeps it only when it is exact and leaves no room
for a record past the proven page ([`lastPageProofHolds`](functions/lastPageProof.ts), #1963): an
arriving count must equal the records through that page, which is what the probe found, and a
shrinking one must not exceed them. An exact count that replaces an estimate is judged as one that
arrives, even at the estimate's number: Harper rounds an estimate, so a match says nothing about
records past the page (#2153). Keeping it on any count that arrives or shrinks would leave Next disabled with records past the page: a count
that arrives can already include records added after the probe, and one that shrinks from a stale
count above the page's end can still be above it. Keeping the step's count instead of the latest would let that stale count shrink and then
grow back to match it. A window-focus refetch or an import's refresh reads the count
again, and Refresh retires the proof outright. Reading a page doesn't, so the read on the way back
from the probe keeps it, however slow the probe; and a probe whose count moved while it was out keeps
its answer only on the same terms. A step that turns the page first drops the table's cached pages
that aren't on screen, so it reads the next page afresh rather than trust a copy, or join a read,
older than the page on screen (the probe's empty answer among them). Where `describe_table` only
estimates the count, growth that leaves the estimate unchanged keeps the proof until Refresh, and an
estimate that moves at all, or replaces an exact count, costs one more probe.

## Export CSV writes the file itself, from JSON

The export reads every matching record as JSON in one request, with the grid's select minus its
relationships ([`buildExportGetAttributes`](functions/tableCsv.ts): each `@computed` name, then
`'*'`), and writes the CSV in the browser ([`tableCsvColumns`](functions/tableCsv.ts),
[`tableCsvBlob`](functions/tableCsv.ts)). The columns are what describe lists, in describe order,
minus relationships, then every property an exported record carries that describe doesn't list,
most common first as the grid orders its extra columns. They are counted over the whole result, not
the loaded page, and not capped at `MAX_EXTRA_COLUMNS`: a column left out of a file is data lost
from it. A `@sealed` table refuses undeclared properties, so its file is its described attributes.
Cells are written as harper 5.3.2's own CSV writer writes them (`escapeCsvRow`), except that a `Date`
holds its ISO text, where 5.3.2 put a second pair of quotes around it (#1932). 4.7.40's writer left
booleans unquoted, which Import reads the same: Harper's CSV load parses every cell as text and casts
it afterwards (`dataLayer/bulkLoad.ts:62-67`, `590-594`).

Harper's own `text/csv` answer can't carry undeclared properties, whatever the select. Its writer
takes the header from the result's `getColumns()`, or failing that from the first record's keys,
and fixes it before the first row (harper `v5.3.2`, `server/serverHelpers/contentTypes.ts:106-116`
and `858-868`). `search_by_conditions` keeps `getColumns`, which lists only declared attributes and
expands a `'*'` in the select to all of them, so a name ahead of the `'*'` shows up twice
(`resources/Table.ts:5531-5544`). `search_by_value` collects its results into a plain array first
(`dataLayer/search.ts:21-31`), so its header is the first record's keys: a property that record
lacks, declared or not, is no column. With `Thing` records `a1 {tags, color, owners, size}`,
`a2 {note, color}` and `a3 {weight}`, every form of the request lost columns on 5.3.2 (and the same
ones, in another order, on harperdb 4.7.40):

| Request (`Accept: text/csv`)                  | Header                                                   |
| --------------------------------------------- | -------------------------------------------------------- |
| `search_by_value`, `['*']`                    | `id, price, taxRate, tags, color, owners, size`          |
| `search_by_value`, the declared names (#1836) | `id, note, price, tags, taxRate, totalPrice`             |
| `search_by_conditions`, `['*']`               | `id, note, price, tags, taxRate`                         |
| `search_by_conditions`, `['totalPrice', '*']` | `totalPrice, id, note, price, tags, taxRate, totalPrice` |

Naming the undeclared properties doesn't help either: 5.3.2 refuses an undeclared name in
`get_attributes` (`unknown attribute 'bigs'`).

The JSON answer to the grid's select carries everything: Harper resolves each name, then copies
every key of the stored record for the `'*'` (`resources/Table.ts:6569-6583`). The computed names
go first because a select that starts with `'*'` is dropped on a schema-defined table
(`dataLayer/harperBridge/ResourceBridge.ts:735-750`). On both versions it returned `note`, `color`,
`owners`, `size` and `weight` with `totalPrice`, and the export wrote them all.

The JSON is read as text and parsed with [`parseJsonKeepingLargeIntegers`](functions/tableCsv.ts).
Harper writes a `BigInt` as bare digits, which `JSON.parse` rounds and Harper's CSV didn't. So before
the parse, each integer literal outside a string whose digits a double would change is quoted, and
it reads as a string of its digits. Its cell is then quoted, as 5.3.2's writer quotes a `BigInt`. A
double Harper wrote as integer digits (`1e17` as `100000000000000000`) parses back to the same digits,
so it stays a number. Inside an array or object cell a quoted integer is a JSON string. Import can't
do better with bare digits there: it reads such a cell with `JSON.parse` (`autoCastJSON`,
`utility/common_utils.ts:190-203`), which would round them. This needs nothing of the browser, unlike
a `JSON.parse` reviver reading the source text.

The export costs more memory than the `text/csv` answer did, which was one string the size of the
file. The header can't be written until every record has been read, so the whole result is parsed at
once: one request of up to 1,000,000 records. The response text is dropped once parsed (a body with
such an integer is copied once more to quote it), and the file is written into `Blob` parts of
10,000 rows, or fewer once a part passes 16M characters, each part's records let go as it's
written. So the peak is the JSON text plus the parsed records. For 500,000 records of `Thing`'s
ten columns that was about 355MB of heap (78M characters of JSON, 277MB of records), for a 46MB file,
in Node 24. The JSON text is also one string, and longer than the CSV was, so the largest result that
can be exported is smaller than before. Paging the read would bound both, at the cost of two reads
(one for the columns, one for the rows) that no longer see one snapshot.

Export JSON makes the same read and writes Harper's answer as it came
([`tableJsonBlob`](functions/tableJson.ts)), so a `BigInt` keeps its digits with no quoting. Only its
outer brackets are checked: parsing it would hold every record beside the text, so a malformed body that is
still bracketed downloads as it came. Its peak is the text plus the `Blob`'s copy of it.

The grid's own rows don't go through `parseJsonKeepingLargeIntegers`, so on a page read as JSON an integer key, or an
integer part of a composite key, past `Number.MAX_SAFE_INTEGER` arrives rounded, or as `Infinity`, and may be another
record's key. `isImprecisePrimaryKey` keeps such a row out of that page's selection (`exactKeys` lifts it on a page read
as CBOR), and the editor shows it read-only without looking it up.
A `Float` key is exempt, since it is stored as the double it parses to, unless it overflowed to `Infinity`, which
would be sent as `null`.

## Columns for undeclared properties come from the rows on screen

`describe_table` lists only what a schema declares, and a table that isn't `@sealed` stores whatever
else a record brings. So [`DatabaseTableView`](components/DatabaseTableView.tsx) adds a column for
each property the loaded page carries that no column covers
([`extraRecordAttributes`](functions/extraRecordAttributes.ts)), most common first and capped at
`MAX_EXTRA_COLUMNS` (#1314). Those columns only display. On harperdb 4.7.40, Harper refuses an
undeclared attribute in a condition (`unknown attribute 'color'`) and in a sort
(`color is not a defined attribute`), so they offer neither a filter nor a sort.

They describe one page, so they can change when the page does. Neither list query keeps the previous
page's rows, so while the next page loads, the view keeps the last page's extra columns instead of
dropping them from the header and putting them back.

## A filter no index can answer runs only after the user agrees

Every described column takes a filter, indexed or not (except binary ones). Harper's operations API
answers a condition on an unindexed attribute by reading every record. It needs no flag for that:
Harper 5's `ResourceBridge` passes `allowFullScan: true` itself, and 4.7.40 runs it unasked. So the
safeguard is Studio's. [`fullScanAttributes`](functions/fullScanFilter.ts) decides whether a filter
needs a scan of the whole table: it does when no condition can be served by an index. Harper runs an
`and` search from its narrowest condition and filters the rest (`resources/Table.ts`
`orderConditions`), so one indexed condition is enough. An `or` group, which the Advanced Filter
dialog sends, reads the union of its branches' searches (`resources/search.ts` `executeConditions`), so
it needs every branch served. `ne`, and the `*hn` (ends with) and `*oh*`
(contains) wildcards (#1549), scan even on an indexed attribute (`resources/search.ts`
`searchByIndex`). A relationship filter is a join that Harper answers by searching the related table,
so it is judged by that table's attribute. A longer path, or one into a plain column's value, is
filtered record by record (`searchByIndex`), so it counts as a scan. Typed, deep-linked and Advanced Filter conditions all reach the server only through `applySearchConditions` in
[`DatabaseTableView`](components/DatabaseTableView.tsx), which asks first (#1285). The request then
carries `allowFullScan: true`, and so does an export of that filter. A new way to apply a filter
has to go through that function.

A header's hover text ([`describeColumn`](functions/columnInfo.ts)) states which filters and sorts the
column offers. [`columnOffer`](functions/columnInfo.ts) decides both that text and the column's
`enableSorting` and `enableColumnFilter` in
[`formatBrowseDataTableHeader`](functions/formatBrowseDataTableHeader.ts), so they can't disagree.

## A schema file's table is changed in that file

A table a component's `schema.graphql` declares links to that file in the Applications editor, from
the toolbar and the table menus alike ([`useSchemaFileLinks`](hooks/useSchemaFileLinks.ts)). The link
is withheld where the cluster hides Applications: its index then sends the user to the landing page
and drops `?open=`. So it also waits for the cluster's Studio configuration, which says whether it does. One read of every component's schema files, parsed once
(`getComponentSchemasQueryOptions` in [`schemaRelationships.ts`](functions/schemaRelationships.ts)),
serves both the relationship map and the schema-file map.

That read counts as fresh for a minute, so a write to component files marks it stale with
`invalidateComponentSchemas` (#2222): the editor's save of a `.graphql` file, every reload of the
Applications tree (which uploads, new files, deletes, renames, templates and imports end with), a
redeploy, activating a release, the assistant's file tools, and dropping a preview. A new write path
calls it too, also when the write fails, since a write whose answer was lost may still have landed.
It marks every instance's and cluster's read stale, because a replicated write changes each member's
files and the write site doesn't know which cached entities those are. Invalidating a map alone does
nothing, because the map rebuilds from the schemas `fetchQuery` still counts as fresh. It cancels a
read in flight, so a caller awaiting a map outside a query (the CSV export) reads through
`fetchSchemaRelationships`, which asks again while schema changes overlap its read, and only in
the same session: a sign-out also cancels by clearing the cache, and asking again then would cache
the old session's schemas.

## Browse asks in a Studio dialog, and a question belongs to where it was asked

The full-scan question, Cleanup Orphan Blobs, Delete Selected, the cache actions and the row editor's discard all
ask in an `AlertDialog`, not `window.confirm()` (#1924). Nothing blocks while it is open, so each question
is a pending request that carries what it would act on: the filter's conditions, the selected keys.
`DatabaseTableView` stays mounted when the route moves to another table, so its request also carries
the view's context (instance, database, table, deep-link filters) and is cleared, not answered, once
that changes. The editor's discard question is cleared once its draft is gone. A draft is the editor's until the user
saves, reloads or leaves the record: a new stored copy of the same record (a cache action, a focus refetch, another
writer) keeps the draft and the text it was typed over, and Save waits until the user reloads or keeps their changes
(`storedRecordChanged`). A filter an index can
answer never asks and applies at once, as before.

## An import refreshes Browse from the mutation, not from the modal

Every Browse read has a 60s `staleTime`, so an import into the open table shows nothing new until
something invalidates `[entityId, database, table]`. Navigating to a table that is already on screen
doesn't invalidate it. That refresh lives in `useImportDataMutation`'s own `onSettled`
([`importData.ts`](../../../integrations/api/instance/database/importData.ts)), because React Query
skips a `mutate` call's callbacks once the component that made it has unmounted. It used to live in
the table view, and #1471 lost it when the modal moved into `DatabaseActionModals`.

It is not awaited. The import settles at the job's verdict, and the modal closes then. The modal's
`onImported` waits for the `describe_all` refetch before it navigates
(`awaitDatabaseMapRefresh`, which joins the refetch rather than starting another), or
`resolveDatabasesRedirect` would send a table the import just created back to the overview. If that
refetch fails, the old map stays and the redirect still happens, as it did before.

A failed import refreshes too, because any outcome can have written. `csv_url_load` inserts chunk by
chunk (harper `dataLayer/bulkLoad.ts`, `insertChunk`), so a load that fails partway keeps its earlier
chunks, and a refused load can follow the `create_table` that made its table. A submission with no
verdict is the strongest case: its toast says "Outcome unknown" and asks the user to check whether the
import took effect (`isUnansweredWrite`). A central-manager 504 on a long insert that Harper went on to apply is one
example, and only a re-read shows the answer. When the instance is really down, the re-reads fail
too and add their own error toasts. That noise is cheaper than a stale grid inviting a retry that
duplicates every record without an id.

## A key from a page read as JSON may be rounded; one read as CBOR is exact

JSON rounds an integer past 2^53, so a key taken from a JSON page can name another record. On a direct
connection the grid reads its pages over CBOR ([`listEncodingFor`](functions/listEncodingFor.ts)). It reads
JSON behind the central manager's proxy, which forwards JSON, and for a table that declares a Blob, which
Harper can't write as CBOR (HarperFast/harper#127). A table can hold one it doesn't declare, so a CBOR read Harper
fails on a Blob (a 500 naming it, or a dropped connection) is read again as JSON on the same connection
(`readListFallingBackToJson`), and every page carries the encoding that read it.

Opening or deleting by a key past 2^53 is refused only when the key came from a JSON page. Delete and invalidate send
a BigInt key over CBOR, and Browse matches the records a request names by `keyIdentity`, which a BigInt can't break.
The editor checks the encoding of the page its key was taken from (`selectedIdsEncoding` in
[`DatabaseTableView`](components/DatabaseTableView.tsx)), not the page on screen now, because the list
can switch encodings while the editor is open. Harper's `search_by_id` refuses a BigInt, so one is opened
with a `search_by_conditions` equality that fails on anything but exactly that record (`searchByBigIntKey` in
[`getSearchById.ts`](../../../integrations/api/instance/database/getSearchById.ts)). A read-back after a write
with no verdict uses it only for a single BigInt key on a key type that can hold one (`readStored` in
[`readBackWrite.ts`](../../../integrations/api/instance/database/readBackWrite.ts)), and skips any other key past
2^53: a number typed into Add Record may already be rounded.

A filter value past 2^53 is searched exactly or not at all, because the rounded value is another record's key.
Typed and deep-linked filters go through `castFilterValue` in
[`getSearchByConditions.ts`](../../../integrations/api/instance/database/getSearchByConditions.ts), the JSON tab
through `parseConditionsJson` in [`filterTree.ts`](functions/filterTree.ts), and each refuses a value the connection
can't carry exactly. One refused
value stops the whole filter (`translateFilterValues`), since the rest alone would match other records. A
relationship link carries its key's exact digits, so it isn't offered for a key past 2^53 from a JSON page, which may
already be its neighbour's (`RelationshipCell`).

## A record write with no verdict refetches the open record only when it changed

When a record write's outcome stays unknown or fails after a read-back (root DESIGN.md, "A write with no
verdict never reads as failed"), the grid refreshes, but the open record refetches only for a
`ReadBackInconclusiveError` that found it changed (`refreshesOpenRecordAfter` in
[`readBackWrite.ts`](../../../integrations/api/instance/database/readBackWrite.ts)). The editor resets its
draft whenever the refetched record is a new object, and structural sharing never reuses one holding a Date,
Map or binary value. A refetch that fails swaps the editor for the grid's copy of the row. Either way the
draft the failure toast just promised is gone.

## An import job Studio stopped following is not a failed import

Once Harper accepts a CSV load, which answers with a `job_id`, only an `ERROR` Studio reads from the job is a
failure (`ImportJobError`). [`waitForJob`](../../../integrations/api/instance/database/getJob.ts) also stops
after five failed `get_job` polls in a row, after `get_job` has answered `[]` for 20 seconds straight, and at its
10-minute deadline whatever the last poll read. All three reject with `ImportJobUnconfirmedError`, which
`describeError` shows as "Outcome unknown": the load may still be running or may have finished, so check the
table (and, for a role that can list jobs, the job on a Jobs tab). That holds even for a job that failed after the
last poll Studio could read: Studio can't report an outcome it never observed. A retry is the thing to avoid: a
CSV row with no primary key gets a new id on every load (harper `resources/Table.ts`, `getNewId`), so a second
load duplicates it. Any new way to stop following rejects the same way.

The `[]` case is a cluster reached through its own address, which can send a poll to a node other than the one
that ran the job. Studio can't poll the right node, because nothing names it: the load answers only `message` and
`job_id` (harper v5.3.2 `server/serverHelpers/serverUtilities.ts:581-584`), the job row records no node
(`server/jobs/JobObject.ts:10-19`), `get_job` reads only the local `hdb_job` (`server/jobs/jobs.ts:38-54`, `:280-290`),
and `hdb_job` does not replicate (`resources/databases.ts:330-339`). Central manager's proxy sends every request
to the first running instance (central-manager `src/resources/cluster/Cluster.js:375-380`), so it reaches the same
node unless instance states change. The 20-second grace (`JOB_NOT_FOUND_GRACE_MS`) is the one the rolling-deploy
follower uses for the same reason.

## A vector search starts from a stored vector or from text, never a pasted vector

Find Similar ([`SimilarRecordsDialog`](components/SimilarRecordsDialog.tsx)) sorts by an HNSW attribute with a
record's own stored vector as the target, and nothing offers a box to paste one. Harper doesn't check a target's
length: it pads the shorter vector with zeros and ranks by that (harper `resources/indexes/vector.ts`), so a wrong
length returns a confident, meaningless order. A stored vector has the table's length. A row the editor couldn't
load by its key isn't stored under it, so it offers no search (`editorSeed` in
[`DatabaseTableView`](components/DatabaseTableView.tsx)).

Vector Search sends text instead, and Harper embeds it with the field's own `@embed` model as a query
(HarperFast/harper#4498, from 5.4.2). Studio never embeds it itself: the `/v1/embeddings` API takes no `inputType`
and leaves text unchanged (harper `resources/models/DESIGN.md`), so Studio would have to know each model's query
prefix, which models like nomic-embed-text need for good recall. Every search by text calls the model, so it runs
only on a submit, one at a time.

The grid offers no sort or filter on an HNSW column (`isHnswIndexed`): Harper refuses both without a target. Nor does a relationship filter offer a related table's vector as a sub-property. A deep link can still name either, so `applySearchConditions` refuses it with a toast (`vectorFilterAttribute`) rather than send a search Harper would refuse.

## Invalidating cached records is offered on every table

Invalidate Cache and Refresh from Source send Harper's `invalidate` operation (HarperFast/harper#5296) for the
selected rows, without and with `refresh`. Only a caching table (one with a source) accepts it, but Studio can't tell
one apart: `describe_table` and `describe_all` name no source, so the actions are offered on every table and Harper's
400 says when a table has none. The gate is the role (`checkTableInvalidatePermission`: table `read` and `update`
plus an `invalidate` allowlist entry, which `checkSchemaTablePermission('update')` does not check) and the version
(`offersInvalidate`). A version Harper won't tell still offers them, as for `put`: an older Harper refuses the
operation name unless a component registered one by that name.

With a filter applied and no row checked, the same two actions are offered for every record the filter matches
(`invalidateConditionsFor`): Browse sends the filter as `invalidate`'s `conditions` rather than the ids on screen, since
a page holds only some of the matches and Harper selects them itself, with no limit. An Advanced Filter's groups go as
Harper's nested groups, except an `or` of one condition, which the JSON tab accepts and Harper refuses. Harper's conditions test only the
table's own stored attributes, so a filter on a relationship path, a computed attribute or an attribute `describe_table`
doesn't list offers neither action rather than draw a 400. Nor does a number Harper would not get as typed: one past
`Number.MAX_SAFE_INTEGER` (a BigInt, read exactly over CBOR, is offered), one not finite, -0, or one parsing changed: other text such as `0x10` (0), anything but
digits on an integer column, or a Float that underflowed to 0. The grid filters on that number, but the confirmation
would print it in place of what was typed (`isReparsedOperand`). The Advanced Filter's builder marks its values by the same rule, a value read back into it keeps its mark until its text is edited, and the JSON tab marks its conditions when a nonzero number underflowed to 0. A Float rounded to the nearest double is not marked: Harper parses those digits to the same number. A filter with a value
that fails to parse is not applied at all, so no action reaches what the rest alone would match. A role that scopes
attributes must also be able to read, and see, each condition attribute and the primary key, which Harper checks for a
selection by conditions (`checkInvalidateSelectionPermission`).

The answer is read by `describeInvalidateResult`. A skipped record is not a failure, since Harper skips one it holds
no cached copy of (for a refresh, no record), whose next read (other than an Only If Cached one) reaches the source
anyway. A record Harper failed to refresh, or (after an earlier batch committed) to invalidate, is one, because it may
still serve the copy the user asked to replace. Harper names each selected id in exactly one list, so for named ids an
answer that accounts for a different number is reported as unconfirmed; a request by conditions has no count to check
it against. While one runs, any record opens read-only, since it may reach any of them.
`useInvalidateTableRecords` reports the answer and refetches the grid and the open record itself, the refetch after a
failure too: a caller's `mutate` callbacks don't run after Browse unmounts, which a long refresh makes likely, and a
refresh that timed out may have stored some reloads. The request stays pending until the open records' lookups are
read again, a read paused offline included, and only while their editors stay open (`whileShown`); until then a record
it names opens read-only (`useRecordsBeingInvalidated`), since the reread would change the record under a draft. So it
rereads only the lookups of the records it names, since another record's editor stays writable; a request by
conditions rereads every lookup of the table. Lookups are keyed under an object, not a string
(`searchByIdInvalidationKey`), so no database name puts a table's reads under their prefix, nor a lookup under a
table's. Browse learns of a settle from the mutation cache (`useInvalidationSettled`), not its `mutate` callbacks, which
the observer drops once a request on another table starts. The refetch cancels the open record's lookup first, since a
lookup with no data yet is joined rather than repeated, and one begun before the request would unlock the editor with
the old copy. A lookup no editor shows is dropped rather than marked stale, since it isn't refetched and a row reopened
offline would offer its old copy for editing. A failed lookup, or an answer that isn't a list of records, stays
read-only while it is retried (`recordReadError`), since its retry shows the copy from before it; it says nothing of how the
record is stored, so it is not told as one missing under its key. A request Harper didn't answer may still be running,
so each record it named, or every record for a request by conditions, opens read-only until the user rereads it
(`UnconfirmedRecords`): the reread made at once may predate the write. The mutation keeps the hold in the query cache
under the table, so it outlives the view that sent the request, and a visit to another table. A reread releases a
record only when it began after the latest unanswered settle (`generation`) and read a valid copy: a cancelled read
keeps the copy from before it. The table's
other reads are each read again once its own running read has finished: that read may predate the request, and Harper
finishes a read the client abandons. The request does not wait for them, since a stalled grid read, or an abandoned
filter's that may never time out, would keep every record read-only. The exact count is reset instead, its running
scan cancelled: it is a full scan the user asked for once, so Browse turns it off when it sends the request, holds a
new one while the request runs, and turns it off again when it settles (`onCacheActionSettled`); the footer shows the
estimate, not the old total, until they ask again. Delete Selected, the editor's Delete and the cache actions each wait for the
other, since a delete and a reload of the same rows would race; they read the mutation cache (`useTableDeletePending`
for deletes), so a request sent before Browse remounted still holds the others, and a confirmed cache action checks
again before it is sent.
