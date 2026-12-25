# Logs — design notes

[`MAP.md`](MAP.md) indexes the code. This file is the contract for the route's two search parameters: `log`, the bookmark
that opens the explorer on one log entry and the minute around it, and `application`, which opens it searching for one
application's name. The bare `/logs` path, with neither, opens the default view.

## The bookmark URL

```
/#/{organizationId}/{clusterId}/logs?log=<json>                         a Fabric cluster
/#/{organizationId}/{clusterId}/instance/{instanceId}/logs?log=<json>   one instance in it
/#/logs?log=<json>                                                       the Studio a Harper serves
```

`<json>` is a URL-encoded JSON object, and all five keys are required:

```json
{
	"timestamp": "2026-11-19T21:45:00.123Z",
	"node": "node-a",
	"thread": "http/2",
	"fingerprint": "hutvc5",
	"source": "hdb.log"
}
```

- **`timestamp`**: the entry's `timestamp`, verbatim. A string of at most 64 characters that starts `YYYY-MM-DDT`,
  that `Date.parse` reads, and that falls in [1970-01-01T00:00:30Z, 9998-12-31T00:00:00Z). That range keeps
  `timestamp ± 30 s` a valid date, after the epoch, and inside four-digit years for the date inputs in every time
  zone. Harper writes UTC with a `Z`; without an offset, `Date.parse` reads the string as local time.
- **`node`**: the entry's `node`, or `''` when it has none. At most 512 characters.
- **`thread`**: the entry's `thread`, or `''` when it has none. At most 256 characters.
- **`fingerprint`**: 32-bit FNV-1a over the UTF-16 code units of `JSON.stringify([level, message])`, unsigned, in base
  36, from the entry's raw `level` and `message` (before any masking or truncation). At most 32 characters.
  `logFingerprint` in [`logView.ts`](logView.ts) computes it.
- **`source`**: the log file the entry was read from, `'hdb.log'` or `'system.log'`. It becomes `read_log`'s
  `log_name`.

The route's `validateSearch` ([`routes.ts`](routes.ts)) is `validateLogSearch` → `parseLogTarget` in
[`logView.ts`](logView.ts):

- **A `log` that fails is dropped whole.** The page opens as if the link had none (last 15 minutes, nothing selected)
  and says nothing about it.
- The router's default `parseSearch` JSON-parses the value before `validateSearch` sees it
  (`defaultParseSearch` in `@tanstack/router-core`'s `searchParams.js`), so it usually arrives as an object; a JSON
  string is accepted too. A string longer than 2,048 characters, or one that isn't JSON, fails before the schema. A
  repeated `log` arrives as an array and fails.
- Keys the schema doesn't name are stripped, not rejected. They were still in the URL, though: see the last section.
- **`log` and `application` (below) are the route's only search parameters.** There is no filter, level, range or limit
  parameter, and anything else in the query is ignored. A valid `log` wins over `application`.

`logView.test.ts` pins every accepted and rejected case above.

## What a valid bookmark opens

- **Its own explorer.** `Logs` keys `LogsExplorer` on the entity and the parsed target, so another link starts over.
- **A fixed window.** `surroundingFilters`: the file from `source`, every level, no text filter, limit 1,000, and a
  custom range from 30 s before `timestamp` to 30 s after it. The Node facet starts on `node`; Thread stays on All.
- **No tailing.** `useInstanceLogs` neither streams nor polls while it has a `contextTimestamp`, and the query never
  retries or refetches on focus or reconnect. The Live switch is disabled because the range has an end, and the
  summary says "Fixed time range (Live unavailable)". Refresh repeats the same read.
- **A bounded read** (`getContextLogs` in
  [`getReadLog.ts`](../../../integrations/api/instance/status/getReadLog.ts)). The limit of 1,000 splits into 500
  before and 500 after.
  - Before: `read_log` in ascending order over [t − 30 s, t], in pages of 500 (`start` 0, 500, …), keeping the 500
    nearest t and stopping at the first page that comes back short. It pages because Harper scans a bounded read
    forward from the start of the file and stops at `start + limit` matches (harper
    `utility/logging/readLog.ts:61`, `:83-85` and `:218-223` at `9e6cc451e`), so one ascending read returns the
    oldest matches, not the nearest. After eight full pages (4,000 entries in 30 s) it gives up with
    `LogContextLimitError`: the alert says "Too many logs in this context window. Use Filters to choose a smaller
    time range." and has a button that opens Filters.
  - After: one ascending read over [t + 1 ms, t + 30 s], limit 500.
  - On a cluster each read is `replicated`, so Harper sends it to every node (`readLog.ts:40`).
- **Cancellable.** The query's abort signal and an internal controller are merged (`anySignal`). Each page checks it
  before it starts, and a failure on either side aborts the other side's request in flight. Leaving the page or
  opening another link cancels the query.
- **One selected entry.** An entry matches when `Date.parse(timestamp)`, `node`, `thread` and the fingerprint all
  agree (`logMatchesTarget`). A single match is expanded and scrolled into view once, takes focus if nothing else
  has it, and the view holds its place there.
- **Until the user moves on.** Apply Filters, Search, a time range or Reset drops the target, and reads are normal
  from then on. The URL is not rewritten, so a reload opens the bookmark again.

## When the entry isn't there

- More than one match: "Multiple logs match this link. Expand an entry to inspect it." Nothing is expanded.
- No match once the window has loaded, for example because the file rotated or the limit left the entry out: "The
  linked log was not found in this loaded window. It may have expired or been excluded by the result limit." The
  window's rows still load, under the Node facet the link set.
- `source` names a file the instance doesn't have: Harper refuses the read (`'log_name' '…' does not exist.`, harper
  `validation/readLogValidator.ts:62`), and the page shows "Could not load logs." with Retry.

## Who builds bookmarks

Nobody yet. Checked on 2026-11-25:

- **Studio has no production builder.** The only one is the test fixture [`test/logLinks.ts`](test/logLinks.ts),
  used by `logView.test.ts` and `Logs.test.tsx`; `e2e/tests/logs.anon.spec.ts` writes two by hand. Studio's own
  links to the page (the nav in `useInstanceNavLinks.tsx`, a README's `./logs`) carry no `log`.
- **No Studio build ever made one.** A Copy link control existed only on #2136's branch: added in `799b869b8`,
  removed in `1cc0afabc` before the merge. The reader and its tests were kept on purpose, and #2135 asked for this
  note.
- **central-manager** `main` (`f0b44a2b0`) links nowhere into Logs. The draft MCP connector (central-manager#1206,
  `clusterRuntimeLinks` in `src/lib/studioLinks.js`) links its log-reading tool's result to the bare
  `/{organizationId}/{clusterId}/logs`, which is why that path is in
  [`stableRoutes.ts`](../../../router/stableRoutes.ts). That tool already holds the raw entries a bookmark is built
  from, so it is the nearest candidate producer. It would have to fingerprint a message before masking it.
- **harper** `main` (`9e6cc451e`) has no link to the route, and neither do local checkouts of host-manager,
  documentation, harper-pro, skills and skills-internal. GitHub code search across HarperFast for `logs?log=` finds
  only the e2e spec.

Anything that holds a `read_log` entry exactly as Harper returned it, and knows the file it came from, can build one.
Inside Studio, call `logFingerprint` the way `test/logLinks.ts` does. Outside Studio, reproduce `logFingerprint` and
check it against the fixed entries in `logView.test.ts`: it hashes JavaScript's `JSON.stringify` output by UTF-16
code unit, which another language would have to reproduce exactly.

Changing the format:

- **The five keys, what they mean, and the fingerprint are the format.** Changing any of them breaks every link
  already built. `logMatchesTarget` and `test/logLinks.ts` both call `logFingerprint`, and a producer inside Studio
  should import it too rather than keep a copy. `logView.test.ts` pins its output for fixed entries, the two the e2e
  spec writes by hand among them, so a change to the hash fails there before it reaches a bookmark.
- `stableRoutes.ts` pins the bare path, not the `log` parameter, because no system outside Studio sends it. When one
  does, pin that producer's output with a test the way `stableRoutes.test.ts` pins the paths.

## Logs for one application

`?application=<name>` opens the explorer searching for that name, over any time ("Latest"). A component page's Logs
link builds it (`resolveStudioLink` in `../extensions/studioLink.ts`) with the application the page belongs to, never
a name from the manifest. `parseLogApplication` takes the names Harper gives a page's component (letters, digits and
`_ @ . / -`, at most 128), and drops anything else as if it weren't there. The router keeps it as text, so `2026` and
`true` are names too (`src/router/searchParams.ts`).

**It is a text search, because `read_log` has no tag parameter.** Its `filter` keeps a line that contains the text
anywhere, case included. Checked on Harper 5.4.6 with an application and a plugin of its own:

- **Found**: lines from the `logger` an application imports from `harper`, and from a plugin's `scope.logger`. Harper
  tags both with the application's name (harper v5.4.6 `components/ApplicationScope.ts:43`, `components/Scope.ts:145`), a
  plugin's own name appearing nowhere. An error Harper logs itself, such as one a request threw, is found only when its
  stack trace holds the application's path.
- **Missed**: lines from the global `logger`, which has no tag under the default module loader, and `console.log`, which
  isn't written to a log unless `logging.console` is on. Then it has no tag or level either, so `read_log` returns it as
  the end of the entry above it.
- **Found by accident**: any other line holding the name, another application's included.

**Harper can write these to two files, as on Fabric, where the page's own picker lists both.** Its own log is at `logging.path` and
applications' at `logging.external.path`. Checked on 5.4.6 with `system.log` and `hdb.log`: `scope.logger` and the errors
Harper logs itself are in `system.log`, both forms of `logger` and `console.log` in `hdb.log`. `read_log` reads one file, so
where the page offers a choice of file, the link's search starts in `hdb.log` and `ApplicationLogNote` says what the file
shown holds and has a button that searches the other. Local Studio offers no choice, so there the note takes both
loggers to share a file, which is Harper's default. On a Harper set up with two it doesn't know better.

The note is there while that search is the one shown. The parameter names the application rather than the
text searched for, so it can become a tag filter once `read_log` has one, with the same links.

The limit is 1,000, `read_log`'s own default. For the newest lines Harper reads only the last `(limit + 5) * 200` bytes
of the log (v5.4.6 `utility/logging/readLog.ts`): the page's usual 100 would search 21 KB, which a busy instance fills
without the application writing a line.

## No address or credential in the URL

AGENTS.md's "Never put an address or a credential in a URL" applies here: Datadog RUM and every third-party pixel read
the page URL. `redactSensitiveParams` doesn't redact `log` by name. It rewrites only address-shaped text anywhere in
the URL (`name@host.tld`), so RUM's copy of a link matches the link unless a value holds one, and the pixels get the
URL unredacted. The contract complies. It holds no e-mail address, no
credential, no message text and no search text: `buildLogLink` deletes `filter`, and `logView.test.ts` asserts that
neither reaches the link. What it does hand those parties:

- `node`, the Harper node's hostname on a cluster read (harper `readLog.ts:294`) and empty otherwise. That names
  infrastructure, not a person.
- `thread`, `timestamp` and `source`, which are Harper's own identifiers.
- `fingerprint`, 32 bits for matching and not a cryptographic hash: anyone who can guess a message can check the
  guess against it.

`application` is an application's directory name, already in the path of every page a component adds.

A producer must not add keys. Studio strips unknown keys only after the URL has been read, so they reach RUM and the
pixels anyway.
