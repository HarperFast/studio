# Component pages and focused clusters

Harper-maintained components deployed to a cluster add their own pages to Studio, and a cluster can
focus Studio on one job by hiding or tucking away built-in tabs. Both ship apart from Studio: the pages
with their components, the focus with the cluster's config.

## Where it comes from

`get_studio_configuration` (HarperFast/harper#3656, Harper 5.4: any signed-in role, and in the `read_only`,
`standard_user` and `admin_read` groups) returns:

- `navigation`: each built-in tab key (`applications`, `databases`, `apis`, `operations`, `status`,
  `logs`, `config`) or page key (`<component>.<id>`) is `visible`, `tucked` (into the nav's More menu)
  or `hidden`. With HarperFast/harper#4079, apps and the plugins they load set it too: the root config's
  `studio` block beats an app, an app beats its plugins, and between peers the more visible state wins.
  `rootNavigation` is the root config's alone, and `landing` comes only from the root config.
- `pages` from the `studio.pages` of each app's own `config.yaml` and, with harper#4079, of each plugin
  an app loads (shape: `manifest.ts`). A plugin is loaded once per app that uses it, so its page is
  `component: <app>.<plugin>` (nested plugins chain), with `application` and `plugins` naming the parts.
  Two apps using one plugin give two pages.

Harper checks a page's id, name and placement, strips page keys it doesn't know, and never validates or
strips `access` or `content` (harper `config/studioConfiguration.ts`). So every check is Studio's, and a
new marker (`content.requires`, app context, a placement refinement) goes inside `content`, never beside
it. Every signed-in role gets the whole declaration, so it must hold no secrets or option values.

`parseStudioConfiguration` drops a page only when its component, id, name or placement is unusable: the
Studio bundled into Harper reads pages written long after it shipped. Past that, only an action without
a label, or with neither an operation nor a link, a column without an attribute or label, and a stat
without a label are left out. Anything else it can't draw, including whatever `requires` a capability missing from
`STUDIO_CAPABILITIES`, becomes a placeholder that says why; an action is drawn disabled, and a table
loses its editor. Access it can't fully read denies the page to every role, super users included, since
skipping a requirement would open the page to roles it was meant to exclude. An action with keys Studio
doesn't know is kept. A 4xx (an older Harper, or an allowlisted role without the operation) means plain
Studio, not an error, and below `STUDIO_CONFIGURATION_MIN_HARPER_VERSION` Studio doesn't ask. A 200 that
isn't an object leaves the root config's placements unknown, so preset setup won't write over them.

Hiding is focus, not security: a hidden tab still opens from a link, and the server's permissions are
unchanged.

## Pages

- **Placement**: `tab` (after the built-in tabs, before Config) or `config` (the Components group in
  the Config navigation). Tabs are grouped by app and then by component, each in name order, and each
  component's tabs keep the order its manifest declares them in, so a component decides how its own
  tabs read. The app comes first because a plugin's component is `<app>.<plugin>`, and by name alone
  `shop-admin` sorts before `shop.cache`. Config entries are sorted by name. A lesser role with a Config
  entry gets Config with just those entries.
- **Identity**: a key may hold `@` and `/` (a plugin's scoped npm name) and is at most 128 characters,
  so a navigation entry can always name it. A link encodes it as one route segment
  (`extensionPagePath`). Pages that would share a name in one placement get their app's name after it,
  or their component's when one app holds both.
- **App and plugin**: a page's header names its app, or for a plugin's page the plugin chain and the app
  that loads it, linked to that app in Applications; the Applications editor's Application menu lists the
  pages an app adds under the app or plugin declaring each, a lock on those the role can't open (disabled on
  a Config page without manage permission, since Config only admits pages the role can open). `application`
  is kept only when the component starts with it, and `plugins` only when the two spell out the component
  (`parsePlugins`), so a label never names an app or plugin the key doesn't. Without `application` (a Harper
  before 5.4.0-beta.4), the component is the app (`pageApplication`). The link back needs `get_components`
  and a cluster that doesn't hide Applications (`useApplicationsEditorPath`), or it would land on Databases
  or the landing page.
- **Access**: `role`, `tables`, `operations`, `reads`, checked like the built-in pages check. The
  viewer's role must meet all of it to see the page, and it bounds everything the page's sections send.
  `operations` are what actions send, only when the viewer asks; `reads` (`operation-data`, below) are
  what sections send unasked. Grants under `optional` (`tables`, `operations`, `reads`) are declared but
  not required, and a key there Studio doesn't know is ignored (it never decides who sees the page, and a
  Studio that doesn't know it can't send what it grants), except `role` and `optional`, which can never
  mean anything there and close the page as they always have; one directly under `access` closes the
  page, since it might have been required. So readers can see a table that
  only writers edit, or an admin-only action can sit on a page every reader sees; a table control that
  needs one appears only for roles that hold it, and an action is drawn disabled, saying what the role
  lacks (`checkPageRequest`). A page naming one of Harper's own operations (`HARPER_OPERATIONS`,
  `get_studio_configuration` too), or with access Studio can't fully read, is shown to no role,
  with the reason in place of "not available to your role".
- **Body**: always `sections` drawn by Studio (text, stats, CRUD table, settings form, actions, and the
  capabilities below), so every page looks like Studio and gains whatever Studio's own components gain.
  No component code runs in Studio, and a component that wants its own UI serves it on the application
  port instead.
- **Requests**: every one goes to the operations API, the same channel and credential as the rest of
  Studio, so isolating the operations port from the application port loses nothing. Every one also goes
  through the page's declaration (`declaredDataSource`): an undeclared read sends nothing and says so,
  and Add, Edit, Delete and Save need their action declared and granted. An action may send table DML on
  a declared table with every grant Harper asks for (`upsert` needs insert and update), and an operations
  allowlist entry for that operation itself, as Harper's gate reads one, or an operation
  its component registered (`server.registerOperation`) and listed in `access.operations`
  (`checkPageRequest`); a section reads one listed in `access.reads` instead (`operation-data`, below),
  and neither list serves the other. Every other Harper
  operation, `sql`, `search` and `put` included, is refused even
  to a super user, and so are envelope keys such as `impersonate` and `replicated`. An action that
  writes, is destructive or has `confirm` asks first, in a dialog showing the literal request. This
  guards against a careless manifest, not a hostile component: whoever can deploy a component already
  runs code with full rights on the cluster.
- **Reads are bounded**: a table section loads a whole table only up to `EXTENSION_ROW_LIMIT` rows, which the
  browser searches and sorts. It asks first whether a row lies past the limit (`exceedsRowLimit`, one key), and
  not again once one does, so a search outlives an action that shrinks its table. It reads a larger table a page
  at a time (`PagedTable`), as Browse does without a count: one row past the page says whether another follows. Harper sorts those, by an indexed attribute only, since any other sort reads
  every record for each page. An index sort leaves out records with no value (harper v5.4.6
  `resources/search.ts:1264`), so the section says so. A search there runs on Enter, as an `or` of `contains`
  over the columns `contains` can match (`searchedColumns`), and only after Browse's full-scan question. The
  section says it is case-sensitive and names the columns it skips. A search isn't repeated on a timer, on
  focus or on a failure, and a write doesn't wait for its reread (`rereadTable`). Until it is read
  again, a page that a write or Refresh marked out of date (`isOutOfDate`) is dimmed and its rows don't open. Every page is keyed by its search, sort and place, so a late
  answer can't replace a newer one. Charts and operation tables still stop at
  the limit, and say so. A table section and a settings form ask for the key and the attributes their columns
  or fields name (`*` again if Harper refuses one). A count is `describe_table`'s (Harper's estimate on a large table), or,
  with `where`, a `search_by_conditions` reading primary keys up to the same limit, so its attributes
  should be indexed. An answer that isn't a list of records is an error, as is a `describe_table` answer
  with no `record_count`, which Harper sends when its count fails.
- **Writes say what they mean**: Add inserts, so a taken key fails rather than overwriting that row.
  Edit (table or settings form) updates only the key, shown but locked, and the fields the user
  changed from the record they opened, so attributes the form doesn't show (a server-kept hit count),
  nulls a projected read returned for attributes the record lacks, and another writer's change to a field
  left alone are never written back. Every table and form write is raw DML that Harper runs on the table
  itself (`getTable` in harper `ResourceBridge.ts`), so a Resource the component exports, with its
  validation and `put`/`patch` overrides, doesn't run; a component whose writes need it registers an
  operation and offers it as an action.
- **Writes are proven**: an insert, update or delete succeeds only when Harper's answer lists its key as
  written and skips nothing (harper `dataLayer/insert.ts:283-301`, `ResourceBridge.ts:362-373`), or for
  a keyless insert, whose key Harper makes up (`resources/Resource.ts:297`), any entry. One listing
  nothing written is a plain failure; one Studio can't read, or naming another key, is an
  `UnconfirmedWriteError`, handled like a write with no answer: Studio says it couldn't confirm it, asks
  the user to check before retrying, and refetches. An action's table write succeeds only when Harper
  lists as many records written as it sent and skips none; one that wrote some is a `PartialWriteError`,
  warned as having partly taken effect, with a refetch, and one that wrote none fails. Writes and actions
  report failures themselves, inline or as a toast, never through the global one.
- **A settings form keeps unsaved edits** when a newer read changes what it shows, unless that read holds
  them (their own save read back): a note says the record changed or was removed, with a button to
  discard them and load it. They never follow the form elsewhere: another page, cluster or record starts
  it over, since Save would write them to whatever record it had opened instead.

## Capabilities beyond the 5.4 baseline

Studio ships inside Harper and is often never updated, so content, a section or an action that uses
something newer names it in `requires`, and a Studio without it draws a placeholder saying a newer Studio
is needed. A `requires` on the content covers its sections, and one on a section covers its actions.
`STUDIO_CAPABILITIES` lists what this one has; a name joins in the change that draws it, and a
component in another repo is written against these names, so they don't change.

- **`operation-data`**: a section reads from an operation its component registers and the page lists in
  `access.reads` or `optional.reads`: a stat item `{ kind: operation, operation, args?, path }`, or a
  table section's `source: { operation, args?, path? }` in place of `database` and `table`. Studio sends
  `{ ...args, operation }` without asking, on view and again on every refresh, so it sends only what
  `checkOperationRead` allows: an operation in `reads`, never one listed only in `operations` (an action's,
  which may write and is sent only when asked) and never one of Harper's own, not even table DML the page
  declares (a table section reads a table). Envelope keys and the viewer's role are checked as for an
  action, and a required read counts toward seeing the page as a required operation does. Studio can't
  tell whether an operation only reads, so a component lists only reads in `reads`. A Studio without this
  change can't read `access.reads`, or `optional.reads` (one before unknown optional keys were ignored),
  so it shows such a page to no role, saying it may need a newer Studio. Sections reading the same request share one read, and an action's success reads it again. The answer is the component's and trusted no further than a table's: `path`
  follows only its own keys, a stat shows only a number, text or true/false there, and a table only a list
  of records, at most `EXTENSION_ROW_LIMIT` (saying so), each value as text in its column's format.
  Anything else is an error in the section's place, never rows. A source table never edits, so `fields`
  beside a `source` makes the section a placeholder rather than an editor that looks like it saves.
  `refreshSeconds` (stats and table sections) reads everything the section reads again, at least 10 and at
  most 86,400 seconds apart: a tick is skipped while the page is hidden, and a read older than the
  interval is sent as soon as it is shown again (React Query's `refetchIntervalInBackground: false`). A 403
  stops the timer and a 400 or 5xx slows it (`pollUnlessForbidden`). Every section read shows its
  failures itself instead of toasting, every tick for a refreshing one: a table or chart above its last
  rows, and a stat whose later reads fail keeps its last value only muted, marked out of date with why.
  A malformed `refreshSeconds` makes the section a placeholder, so it never reads once while looking live,
  and so does one on a section that doesn't require `operation-data` (itself or through its content),
  since a Studio without it would ignore `refreshSeconds` and read once.
- **`chart`**: a `type: chart` section draws values over time with the Status tab's `LineChart`, or with
  `style: stacked-area` its `StackedAreaChart` for parts of a whole, loaded with the first chart a page
  draws. Its points are the records of a registered operation (`source`, read and bounded as
  `operation-data` reads one, from `access.reads`; the section should list `operation-data` too, though
  every Studio with `chart` has it) or the rows of a table the page declares reading (`database`,
  `table`, `primaryKey?`, asking only for the key, `x` and the series' attributes). Each record is one
  point: `x` names its time, epoch milliseconds or a string in ECMAScript's Date Time String Format
  (`YYYY-MM-DD`, then optionally `THH:mm`, `:ss`, `.sss`, and `Z` or `±HH:mm`), the one form every
  engine parses alike, also read with one to nine digits of a second (Python's `isoformat()`, Postgres
  and Go write six or nine), cut or padded to three, or an offset written `+HHMM`, both rewritten into
  that form before `Date.parse`. As ECMAScript reads that form, a time without `Z` or an offset is in the
  viewer's own time zone (as Python's `isoformat()` writes a naive `datetime`, so the same answer draws
  at different times for viewers in different zones), and a date alone is midnight UTC; the manifest
  docs say to write an offset. And `series` (one to ten, each with its own palette colour, kept as a stack
  reorders its bands by size) each a number attribute to plot with its label. A record without such a
  time is left out and counted: one past the range a `Date` holds (epoch nanoseconds, say), a string that
  merely parses (`Date.parse` reads "build 7" as 2001, and a space before the time differently in each
  engine), a date that doesn't exist (`2026-02-30`, which `Date` rolls into
  March, is caught by reading its parts back), or `toUTCString()`'s form. Epoch seconds aren't
  recognised: a number is milliseconds, so they draw in January 1970. Of records sharing a time only the
  last in the answer is drawn, so a line and a stack agree, and those it replaced are counted, for the
  times drawn only. A series value that isn't a
  finite number is a gap, so nothing from a record reaches the page except as a number. A chart draws at
  most `EXTENSION_ROW_LIMIT` points: an operation's latest by time, whatever order it answers in, found in
  one pass with a heap of that many so no answer is sorted whole, or a table's first in primary key order,
  which with random keys such as UUIDs is a sample across time. Either says so in text under the chart,
  and a component keeping history answers through an operation with the window to
  show. The axis labels the time of day under a day, the date and time up to a week, and the date
  past that. `format` (`number`, `count`, `percent`, `bytes`, `duration`) and `unit` write the axis and
  tooltip, an unknown format drawn plainly as a column's is; an unknown `style` waits for a newer Studio,
  since lines would misdraw a stack. `refreshSeconds` works as on a table, without requiring
  `operation-data`: every Studio that draws a chart refreshes it, and one without `chart` draws a
  placeholder rather than reading it once.
- **`markdown`**: a `type: markdown` section draws its `body` as GitHub-flavoured Markdown (remark-parse
  and remark-gfm, as react-markdown reads a README on the Applications tab) in Studio's own type, its
  headings starting below the section's title. Raw HTML is dropped, and every address passes
  `safeLinkUrl`: a link opens only an absolute `http` or `https` address, in a new tab with
  `noopener noreferrer` and visually hidden "(opens in a new tab)", or a `mailto` one, in the mail app;
  anything else, a relative address included since it would open a Studio route, is drawn as its text, as
  is one longer than 2,048 characters (`MAX_MARKDOWN_URL_LENGTH`). That bounds each address, not their
  total: 20,000 characters can use one 2,048-character reference about 4,500 times, which writes some
  9 MB of addresses into the page (Chrome drew it in about 60 ms), where an address of 15,000 characters
  could have been written as often. An image is never loaded, so viewing a page
  fetches nothing from elsewhere: it is a link to the image named by its alt text, or, inside a link (a
  badge), the alt text alone, so a link never holds a link. A fenced block is a `CodeBlock` whose copy
  button names its section and place ("Copy Setup, code block 2 (sh)"). A body over 20,000 characters
  makes the section a placeholder rather than being cut inside a table or a fence.

  Length doesn't bound how long a body takes to parse, and its text can't say either: runs of `*`, `_` or
  `~`, and images nested in images, each take time that grows with the square of their length, a few
  seconds at 20,000 characters, and limits read from the text before parsing refused ordinary READMEs and
  C or Python code while missing inputs nobody had listed. So a body is parsed off the page's thread, in a
  module worker (`markdownWorker.ts`), which `markdownParser` stops when a body has taken 300 ms
  (`MARKDOWN_PARSE_BUDGET_MS`), counted from when the worker starts on it, so loading the worker and
  waiting its turn don't count; the section draws a note saying it took too long, and the next body gets a
  fresh worker. Bodies take turns in one worker; sections showing the same body share one read, and a
  read no section waits for any longer (each went, or changed its body) is dropped from the queue, or its
  worker stopped, and when a page of sections closes, the bodies still waiting their turn are dropped
  without each getting a worker only to have it stopped. A worker that fails to load draws a note in its
  sections. The page is reloaded only if the browser is online and a `HEAD` of the worker's script
  answers 404, as when a deploy has removed it (`reloadIfWorkerGone`): offline, a reload would swap
  Studio for the browser's offline page, and for a network error or a content security policy it fixes
  nothing. A browser that won't make the worker at all (it throws, as for a script from another origin)
  gets the same note for every body. Where there are no workers, as in a test DOM, a body is parsed in
  place, behind the same interface.

  The worker returns the elements to draw (hast). It and `MarkdownBody` both pass them through
  `sanitizeMarkdownTree`, so neither trusts the other: an allowlist of the elements GFM writes, each with
  only the properties it may have, as strings, numbers or true and false. Addresses pass `safeLinkUrl`, a
  `style` may only align a table cell, a class must be one GFM writes (Studio's own could cover the
  page), an id one its footnotes write, an ordered list's `start` a whole number of up to nine digits as
  CommonMark writes (`0.` included), and a checkbox is disabled. So a tree that didn't come from Markdown
  still can't put a script, a frame, a style sheet, a refresh or raw HTML on the page. `MarkdownBody`
  draws them with `hast-util-to-jsx-runtime` and the overrides above, each read into an element of its
  own (keyed to the read, laid out with `display: contents`) so it is added to the page whole: placed
  into the section one block at a time, each block looked past every new block after it, and 9,990 empty
  headings took a 400 ms task. An ordered list's numbers sit in its left padding, which fits one digit,
  so `MarkdownBody` widens it for a list that reaches a longer number (`numberRoom`): one starting at
  1000 drew its numbers outside the section.

  Nor does length bound what is drawn: GFM pads every row to its header's width, and a line without pipes
  is a row, so 20,000 characters made half a million cells, and thousands of nested quotes overflowed the
  stack. So, from the parsed tree, without recursion, a body is refused with a note saying why if it
  nests quotes and lists more than 24 deep (`MAX_MARKDOWN_NESTING`) or any part more than 96 deep, if its
  tables hold more than 5,000 cells counted at the header's width, or if it has more than 20,000 parts, a
  backstop. One check reads the text first, as a cheap fast path only: a line opening more than 24 quote
  or list markers (`deepestLineNesting`, splitting at any line break, a bare `\r` too, and skipping fenced
  and indented code and rules such as `- - -`) is refused without being parsed. The body is in the
  manifest, which every role that sees the page can read, so it holds no secrets.
- **`code`**: a `type: code` section is a `CodeBlock` (the API explorer's, with a copy button named by its
  title, else its language) under its `title`, `language` (a label: nothing is highlighted) and
  `description`. Its text is the manifest's `code`, without the blank lines around it, or what a
  registered operation answers with (`source`, read as `operation-data` reads one, from `access.reads`;
  the section should list `operation-data`, though every Studio with `code` has it), for a snippet only
  the cluster can write, such as one holding its own address. An answer that isn't text at `path`, is
  empty, or is over 50,000 characters is an error in place, and written code over that is a placeholder:
  a snippet is copied, so it is never cut short. Either is drawn as text, never run.
- **`action-io`** (#2035): an action may take `inputs` and show a `result`. Inputs are form fields
  (`ExtensionFields`, as a table's dialog and a settings form draw them), each sending its value as the
  request's key named by its `attribute`; one left empty isn't sent. An input's `defaultValue` is kept
  only if its input holds it (one of a select's options, matched as text, `3` or `"3"`, and sent as the
  option's value; a finite number; true or false; or text, a finite number written out as text, since
  YAML reads `8080` as a number), and otherwise dropped, `null` included, so the input starts empty and
  the request shown before Send says what is sent. A table's or form's field keeps its default as
  written, `null` included, as Studio always has, since changing it would quietly change what Add
  writes. An input can't name `operation`, a key the request already sets, or an envelope key, so what
  the manifest fixes stays fixed and the request is still bounded by `checkPageRequest`, which runs on the
  filled-in request when it is drawn (disabling Send, saying why) and again in `declaredDataSource` when
  it is sent. Such an action always opens a dialog: the author's `confirm`, the inputs, and the literal
  request redrawn as they change, so the viewer confirms exactly what is sent (`actionRequest` builds
  both). Enter in an input sends it, unless it asks first as a plain action would (`confirm`, destructive,
  or a table write): then only a click on Send does, and Enter says so ("Press Purge to run it."). A
  `result` is shown in that dialog, which stays open with the inputs kept so the action can run again,
  and a live region tells a screen reader it arrived, once: an answer Studio can't show is a note, not a
  second live region. One without a result closes once it succeeds. The dialog holds no `<form>`, since
  a table result's pagination holds one (a test draws the real table), so Send does what a browser does
  for a form: a `url` input must hold a full address, and a `number` one a number (the input's
  `badInput`), or Send says why in place. A fraction is sent as typed, as Studio's forms send one. The request, its inputs and its outcome live with the button, not the dialog, so
  closing the dialog mid-request neither drops the outcome nor allows a second send: reopened, it shows
  the request still running, and one that settles while it's closed is a toast, with "Show result" for a
  result. A success shows first and then reads again what component pages show (`extension-table` and
  `extension-operation` queries) without waiting, marking the cluster's other queries stale rather than
  reading them all at once. Results are the component's, trusted no further than an `operation-data`
  read, from the whole answer or its `path`: `json` as indented JSON with a copy button, written only as
  far as the 50,000 characters it shows (`boundedJson`), and past that shown without a copy button, since
  cut short it isn't JSON; `table` read-only in its `columns` (at most `EXTENSION_ROW_LIMIT` rows); `code`
  as a code section shows it; and `download` text, or anything else as JSON, whole and uncapped, its size
  shown in bytes (counted without encoding a copy) and saved under `filename` (no folders or characters a file system refuses) only when the viewer
  asks, as `application/octet-stream` so Studio's origin never renders it. An answer Studio can't show
  says the action ran. The dialog is 720px, as inputs and the request need; a `table` result gets the
  room a table section has, as wide as the page lets it be to 72rem, from the moment its dialog opens, and
  so does `json` or `code` once its answer has a line longer than 720px holds (80 characters). It stays
  that wide until it opens afresh: sending again clears the last answer until the next arrives, and
  narrowing meanwhile would move the button just pressed. A long line scrolls its own block, never the
  dialog and its buttons. An action with `inputs` or a `result` must list `action-io` in its `requires`, its
  section's or its content's: a Studio without it ignores both keys and would send the bare request, so one
  that doesn't is refused here, where its author sees it, and an older Studio shows it disabled instead of
  running it without its inputs. Its request goes to `access.operations`, never `access.reads`.
- **`link`** (#2036): a `type: link` section, an action with a `link` in place of a `request`, or a column with
  `format: link` opens one of Studio's own pages. `link.page` is `databases` (with a `database`, and a `table`
  in it, if it names them), `logs`, `roles` or `secrets`: the key `studio.navigation` or Config's own route uses. It
  names a page and never holds an address. `resolveStudioLink` picks a route template for the cluster or
  instance the component page is on, and a database or table name is only ever that route's own param, so
  `/`, `%`, `?` or `#` in one stays in the name (`studioLink.test.ts` checks it on the real route tree). `.`
  and `..` are refused all the same.

  A link goes nowhere Studio would refuse the viewer: `resolveStudioLink` judges the role with the check the
  page itself uses: `checkInstanceManageAllowed` for Roles and Secrets, `read_log` for Logs, and for Databases
  `describe_all` with anything granted in the database, or for a table its read grant and either describe
  operation. For a role it refuses, a section or action is a disabled button saying why, and a column plain text,
  since the value still belongs to the table. It doesn't check that a database or table exists: Databases handles a
  missing one, as for an old bookmark. A tab that `studio.navigation` hides still opens.

  A link it can't read is never dropped in silence: a section becomes a placeholder, an action a disabled
  button with the reason, and a table is marked "Links unavailable". An action with both a `request` and a
  `link` is refused rather than guessing which was meant. Every row of a column opens the same page: a name
  taken from a row would let data choose where a link leads. Logs opens searching for the application the
  page belongs to, which is a text match (`../log/DESIGN.md`). An action's section or content must list
  `link` in its `requires`, and the action's own doesn't count: a Studio without it drops an action that has
  no request before it reads what the action requires, so one listed nowhere else is refused here, where its
  author sees it.

## Presets (cluster creation)

`src/features/clusters/presets`: the create form offers a job (`CLUSTER_PRESETS`), only in a build
with `VITE_CLUSTER_PRESETS=true` and from Harper 5.4 (`PRESET_MIN_HARPER_VERSION`); without the flag
`findClusterPreset` finds none, so nothing offers, badges or resumes a preset, or reads this browser's
record of one. Once the new cluster's admin signs in, FinishSetup sends them to `/setup`, which deploys
the preset's components, merges its `studio_navigation` and `studio_landing` into the cluster's with
`set_configuration` (replicated; flattened because harper refuses a nested `studio` object, which would
clobber an app deployed under that name; no restart), and lands on `/start`. It merges into
`rootNavigation`, never the merged `navigation`, so it doesn't copy an app's or a plugin's placements into
the root config, where they would outrank that app from then on. Central-manager records the
job as `Cluster.preset` (HarperFast/central-manager#1047), so any browser can offer "Finish setting up"
to a super user, whom every step needs. It outranks this browser's record (`pendingPresetSetup`, one key
per cluster and one `storage` listener per page), which is forgotten when they disagree.

- **Done** (`isPresetApplied`): a landing is set, the root config places every tab the preset places,
  and the components declare the preset's landing page. So neither a landing set by hand nor one kept
  from before a setup that stopped short of its last step is enough, and moving the landing or changing
  a placement later doesn't offer setup again. A `rootNavigation` that isn't a map stops setup before it
  writes anything, and `/setup` then waits for a click.
- **Owed** (`owedPreset`): the cluster's loaded config decides. This browser's record counts only while
  the config is unknown or `unavailable`, and is forgotten once the config shows the setup done.
- **Merged, never overwritten**: the configure step reads the settings first, keeps the cluster's own
  tab placements and landing, never writes a null landing, and writes nothing if the read fails or is
  `unavailable`. `/setup` starts by itself only on a loaded, available config holding no landing and no
  placements; otherwise it says what it will change and waits for a click. In a browser without Web
  Locks it doesn't run at all (`PresetSetupUnsupportedError`), since nothing would keep two tabs from
  both deploying.
- **`/start`** lands on the landing when it is a visible or tucked tab, or a Config page the viewer's
  role may open (`config/ext/<key>`, the key encoded as one segment, a route of its own); otherwise on the nav's first tab. Never on a
  hidden tab, which would loop back through the index it hides. With nothing to open it says so: a super
  user gets links to Config and Operations, anyone else is told to ask an admin.

Setup never sends a deploy twice by itself, nor beside one still running (applications/DESIGN.md, "A live
deploy is sent once"). `presetDeployMarks`, in this browser's storage, marks each deploy `unconfirmed`
before sending it. Only a 4xx proves Harper never started it and clears the mark; no verdict keeps it,
and any other failure marks it `partial`. A missing component goes out again on Retry when `partial`,
and under `unconfirmed` only on "Install again", which marks it `partial`. A listed one (on a single
instance, only a marked one) is decided by its latest `hdb_deployment` record. A `rolling_out` one's
restart job is followed to its end; one Studio can't follow, like any other still running (outside
harper's `TERMINAL_STATUSES`, `components/deploymentOperations.ts:22`), stops setup, with Retry but no
"Install again". One every node took (`success` or `rolling_out`, no failed peer, any restart job
complete on every node) is skipped, its mark cleared; a failed staging peer, which
`ignore_replication_errors` lets through to `rolling_out` (harper `components/operations.ts:1224-1246`),
is waited out first. With no record, an unmarked one was installed some other way and is left alone.
Anything else goes out again.

A redeploy resends the private-database setting and install command read from `get_configuration`, as a
package deploy rebuilds its root-config entry from the request alone (harper
`components/operations.ts:966-979`); a failed read stops the step, and what Studio's request can't carry
(`urlPath`, `host`, credentials, other `install` options) is dropped. A Web Lock per cluster keeps
tabs' runs from overlapping (and setup refuses to run without one), an abort stops a run before its next request, a failed `get_components` or
deploy-record read stops setup, and a node that refuses the settings fails that step. Another browser
sees neither the lock nor the marks; the deploy record catches its partial and running deploys.

## Open

1. **Until central-manager#1047 is deployed**, the job lives only in the creating browser's localStorage
   (`pendingPresetSetup.ts`). harper#3656 shipped in Harper 5.4.0-beta.3 and #4079 in 5.4.0-beta.4; a Harper
   older than both reads as plain Studio.
2. **The preset packages are placeholders** (`@harperfast/redirects`, `@harperfast/prerender`), which
   is why `VITE_CLUSTER_PRESETS` is off by default.
3. **Content's shape lives only in `manifest.ts`.** Harper's app schema (`config-app.schema.json`) leaves
   `content` to Studio, so `requires` is how a newer shape reaches an older Studio; a versioned schema
   owned by Harper would let components validate against it.
4. **No Studio UI changes a cluster's preset after creation**, though central-manager allows it.
5. **An unfinished deploy record can block setup.** Harper's boot sweep ends only `rolling_out` ones (harper
   `components/deploymentRecorder.ts:800`), so one a node left mid-install never ends. The stop says so:
   Skip, or redeploy the package from Applications, whose newer record is the one Retry reads.

`prototype/` is dev-server only (inert in tests, absent from builds): demo components on an in-memory
cluster, a simulated role, and focus presets, switched from the panel at the bottom left.
