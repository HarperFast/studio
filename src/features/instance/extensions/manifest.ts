import type { LocalRolePermissionAction } from '@/integrations/api/api.patch';
import type { IconName } from 'lucide-react/dynamic';

/**
 * What a component declares to put itself into Studio for a cluster. It lives in the component's own
 * `config.yaml` under a `studio:` key, so it ships, versions and deploys with the component:
 *
 * ```yaml
 * studio:
 *   pages:
 *     - id: redirects
 *       name: Redirects
 *       icon: signpost
 *       placement: tab
 *       access:
 *         tables: [{ database: redirects, table: Rule, actions: [read] }]
 *       content: { kind: sections, sections: [...] }
 * ```
 *
 * `get_studio_configuration` returns every page to every signed-in role, so a declaration must hold no
 * secrets or option values. Harper passes `access` and `content` through unread but strips page keys it
 * doesn't know, so a new marker (`requires`, app context, a placement refinement) goes inside `content`.
 * Studio reads the pages with `parseStudioConfiguration`; only `demoExtensions.ts` uses this wrapper.
 */
export interface StudioExtensionManifest {
	/** The component that contributed the pages, as `get_components` names it. */
	component: string;
	pages: ExtensionPageManifest[];
}

export interface ExtensionPageManifest {
	/** Unique within the component; Studio routes to `<component>.<id>`. */
	id: string;
	name: string;
	/** Any Lucide icon name (https://lucide.dev/icons). An unknown name falls back to a puzzle piece. */
	icon: IconName | (string & {});
	/**
	 * `tab` adds a top-level tab after Applications, Databases, …, and before Config. A component's tabs
	 * sit together in the order it declares them, and components follow one another by name, a plugin's
	 * beside the app that loads it. `config` adds an entry to the Config page's side menu, in its
	 * Components group, sorted alphabetically.
	 */
	placement: 'tab' | 'config';
	description?: string;
	access?: ExtensionAccess;
	content: ExtensionContent;
}

/**
 * Who sees the page, in the instance-role terms Studio already gates on, and everything its sections
 * may send: a request it doesn't declare is never sent (access.ts). Every requirement outside
 * `optional` must hold to see the page, so Studio never offers one whose first request 403s. Omitted
 * entirely, any signed-in role sees it and its sections send nothing; declared but not fully readable (an
 * unknown key, a misspelt role) or naming one of Harper's own operations, no role does. Harper never
 * reads it.
 */
export interface ExtensionAccess {
	/**
	 * `super_user` matches the built-in admin tabs (`useInstanceManagePermission`); `structure_user`
	 * also admits roles that may run DDL (`useInstanceBrowseManagePermission`).
	 */
	role?: 'super_user' | 'structure_user';
	/**
	 * Every table action the page's sections and actions use, checked like the Databases browser checks
	 * them. `upsert` needs both insert and update.
	 */
	tables?: ExtensionTableGrant[];
	/**
	 * Operations the component registers itself (`server.registerOperation`) for its actions to send, each
	 * only when the viewer asks; naming one of Harper's own (`HARPER_OPERATIONS`), table DML included,
	 * denies the page (`refused`). They are super_user operations unless a role's `operations` allowlist
	 * names them, so a non-super role qualifies only through its allowlist.
	 */
	operations?: string[];
	/**
	 * `operation-data`: operations the component registers that its sections may send without asking, on
	 * view and on every refresh (stats, tables, charts, code). Kept apart from `operations`, so a section
	 * can never send an action's operation unasked: list here only operations that just read. Checked like
	 * `operations`, and one of Harper's own is refused the same way.
	 */
	reads?: string[];
	/**
	 * Grants the page may use without every viewer holding them: declared, so its sections may send them,
	 * but not needed to see the page. A control that needs one appears only for roles that hold it, so
	 * readers can see a table that writers edit (`tables: [{…, actions: [read]}]` plus
	 * `optional: {tables: [{…, actions: [insert, update, delete]}]}`), or an admin-only action can sit on
	 * a page every reader sees.
	 */
	optional?: { tables?: ExtensionTableGrant[]; operations?: string[]; reads?: string[] };
	/**
	 * Parser-produced, never written by a component: the Harper operations `operations` or `reads` (or
	 * their `optional` lists) name, which no page may send. Any entry denies the page to every role.
	 */
	refused?: string[];
	/**
	 * Parser-produced, never written by a component: the parts of `access` Studio couldn't read
	 * (`access.secrets`, `access.role`). Any entry denies the page to every role, since skipping a
	 * requirement it can't read would open the page to roles it was meant to exclude.
	 */
	unreadable?: string[];
}

export interface ExtensionTableGrant {
	database: string;
	table: string;
	actions: LocalRolePermissionAction[];
}

/**
 * The capabilities this Studio has beyond the Harper 5.4 baseline, which a `requires` list (on content, a
 * section or an action) is checked against. Studio ships inside Harper and is often never updated, so a
 * component that uses something newer names it there, and an older Studio shows a placeholder instead of
 * guessing. A name joins in the change that draws it:
 *
 * - `operation-data`: a stat item of kind `operation`, a table section's `source`, and `refreshSeconds`.
 * - `chart`: a time-series section (`type: chart`), drawn as lines or stacked areas.
 * - `markdown`: a text section written in Markdown (`type: markdown`).
 * - `code`: a block of code with a copy button (`type: code`), written in the manifest or read from an operation.
 * - `action-io`: an action's `inputs`, filled in before it is sent, and its `result`, shown after.
 * - `link`: a link to one of Studio's own pages, as a section (`type: link`), an action or a column's format.
 */
export const STUDIO_CAPABILITIES: ReadonlySet<string> = new Set<string>([
	'operation-data',
	'chart',
	'markdown',
	'code',
	'action-io',
	'link',
]);

/**
 * Parser-produced, never written by a component: what Studio shows in place of a description it can't
 * draw. `newer-studio` means it uses something this Studio doesn't know (a capability, content kind,
 * section type or input); `unreadable` means it is malformed.
 */
export interface UnsupportedNotice {
	cause: 'newer-studio' | 'unreadable';
	/** A sentence for the placeholder. It names fields and identifiers, never free-form values. */
	reason: string;
}

/**
 * How the page's body is drawn: always by Studio, from a description, so it looks and behaves like the
 * rest of Studio and runs no component code. `unsupported` is parser-produced, in place of content it
 * can't draw.
 */
export type ExtensionContent = SectionsContent | UnsupportedContent;

export interface SectionsContent {
	kind: 'sections';
	/** Capabilities beyond the 5.4 baseline (see {@link STUDIO_CAPABILITIES}). Omitted means none. */
	requires?: string[];
	sections: ExtensionSection[];
}

export interface UnsupportedContent extends UnsupportedNotice {
	kind: 'unsupported';
}

/** Every section may also carry `requires`, checked like the content's. `unsupported` is parser-produced. */
export type ExtensionSection =
	| TextSection
	| MarkdownSection
	| CodeSection
	| StatsSection
	| TableSection
	| OperationTableSection
	| ChartSection
	| FormSection
	| ActionsSection
	| LinkSection
	| UnsupportedSection;

interface RequiresCapabilities {
	/** Capabilities beyond the 5.4 baseline (see {@link STUDIO_CAPABILITIES}). Omitted means none. */
	requires?: string[];
}

export interface UnsupportedSection extends UnsupportedNotice {
	type: 'unsupported';
	title?: string;
}

/** Plain-text paragraphs (no HTML or Markdown, so nothing in it can script the page). */
export interface TextSection extends RequiresCapabilities {
	type: 'text';
	title?: string;
	body: string;
}

/** The longest Markdown body Studio draws, in characters. */
export const MAX_MARKDOWN_LENGTH = 20_000;

/**
 * `markdown`: text in GitHub-flavoured Markdown (headings, lists, tables, task lists, fenced code with a copy
 * button). Raw HTML is dropped. A link opens only an absolute `http` or `https` address, in a new tab, or a
 * `mailto` one, in the viewer's mail app, and anything else, or an address longer than
 * `MAX_MARKDOWN_URL_LENGTH` (2,048) characters, is drawn as its text; an image is never loaded, but drawn
 * as a link to it named by its alt text, or inside a link as the alt text alone. A body nesting quotes and
 * lists more than `MAX_MARKDOWN_NESTING` deep, whose tables hold more than `MAX_MARKDOWN_TABLE_CELLS` cells
 * (a row counts as wide as its header), or that takes Studio longer than `MARKDOWN_PARSE_BUDGET_MS` (300 ms)
 * to read, as long runs of `*`, `_` or `~` can, is drawn as a note saying so. The
 * body is part of the manifest, so every role that can see the page can read it: it holds no secrets.
 */
export interface MarkdownSection extends RequiresCapabilities {
	type: 'markdown';
	title?: string;
	/** At most {@link MAX_MARKDOWN_LENGTH} characters; a longer one makes the section a placeholder. */
	body: string;
}

/** The longest code a code section shows, in characters, whether written in the manifest or read. */
export const MAX_CODE_LENGTH = 50_000;

/**
 * `code`: a block of code with a copy button, such as a setup snippet. It is the manifest's `code`, which
 * every role that can see the page can read, or the text an operation the component registers answers with
 * (`source`, read as `operation-data` reads one, so the page lists the operation in `access.reads`, and the
 * section should list that capability too), for code only the cluster knows, such as its own address.
 * Either is shown as text, never run.
 */
export type CodeSection =
	& CodeBase
	& (
		| { code: string; source?: undefined }
		| { source: OperationSource; code?: undefined }
	);

interface CodeBase extends RequiresCapabilities {
	type: 'code';
	title?: string;
	description?: string;
	/** Written beside the title, such as `shell` or `TypeScript`; Studio doesn't highlight it. */
	language?: string;
}

interface Refreshes {
	/**
	 * `operation-data`: reads the section's data again this often while the page is shown, pausing while it
	 * is hidden. At least {@link REFRESH_MIN_SECONDS}; a smaller number reads as that, a larger one as at most
	 * {@link REFRESH_MAX_SECONDS}. Omitted, the section reads once, and again on Refresh or after an action.
	 */
	refreshSeconds?: number;
}

/** The fewest seconds between a section's timed reads. */
export const REFRESH_MIN_SECONDS = 10;
/** The most: a day. A timer far longer is no refresh, and past about 24 days a browser fires it at once. */
export const REFRESH_MAX_SECONDS = 86_400;

/**
 * `operation-data`: what a section reads from an operation its component registers
 * (`server.registerOperation`) and the page lists in `access.operations` (or `access.optional.operations`).
 * Studio sends `{ ...args, operation }` without asking, and again on every refresh, so the operation must
 * only read. One of Harper's own operations, table DML included, is never sent: a section reads a table
 * through `database` and `table` instead. Sections reading the same operation with the same `args` share
 * one request.
 */
export interface OperationSource {
	operation: string;
	/** The request's other keys. It can't set `operation`, or a key from the request's envelope (access.ts). */
	args?: Record<string, unknown>;
	/**
	 * Where in the answer to read, as keys separated by dots (`clients.byBuild`), a number indexing a list.
	 * Only the answer's own keys are followed. Omitted, the answer itself.
	 */
	path?: string;
}

export interface StatsSection extends RequiresCapabilities, Refreshes {
	type: 'stats';
	items: { label: string; value: StatValue; icon?: IconName | (string & {}) }[];
}

/**
 * `unsupported` is parser-produced: the item keeps its label and shows a dash, as does a `count` of a
 * table the page doesn't declare reading, or an `operation` it doesn't declare or the viewer's role can't
 * run.
 */
export type StatValue =
	| { kind: 'count'; database: string; table: string; where?: Record<string, unknown> }
	| { kind: 'static'; value: string }
	/**
	 * `operation-data`: the number, text or true/false at `path` in the operation's answer, written out as
	 * text (a number in the viewer's locale). Anything else there shows a dash saying why.
	 */
	| ({ kind: 'operation'; path: string } & Omit<OperationSource, 'path'>)
	| ({ kind: 'unsupported' } & UnsupportedNotice);

/**
 * A browsable table bound to a Harper table. It reads just its key and the attributes its columns and
 * fields name. The browser searches and sorts a table of up to `EXTENSION_ROW_LIMIT` rows; Harper pages, sorts
 * and searches a larger one, which sorts by indexed attributes only. Add/edit/delete appear only when the page declares them and the viewer's role grants them.
 * They are raw `insert`/`update`/`delete` on the table, so the component's own Resource logic doesn't run.
 */
export interface TableSection extends RequiresCapabilities, Refreshes {
	type: 'table';
	title?: string;
	description?: string;
	database: string;
	table: string;
	/** Never set here: a table with a `source` is an {@link OperationTableSection}. */
	source?: undefined;
	/** Defaults to `id`. */
	primaryKey?: string;
	columns: ExtensionColumn[];
	/** The editor's fields. Omitted, the table is read-only whatever the role may do. */
	fields?: ExtensionField[];
	/**
	 * Parser-produced: a field Studio couldn't draw, so `fields` was dropped and the table is read-only
	 * rather than an editor that silently leaves an attribute out.
	 */
	editingUnsupported?: UnsupportedNotice;
	/** Noun for buttons and dialogs ("Add redirect"). */
	itemName?: string;
}

/**
 * `operation-data`: a table whose rows are the list of records at the source's `path` in a registered
 * operation's answer, in place of `database` and `table`. It is always read-only, with no editor, so it takes
 * no `fields`. It shows at most `EXTENSION_ROW_LIMIT` rows, saying so when there are more, and every value
 * as text in its column's format. An answer that isn't a list of records is shown as an error.
 */
export interface OperationTableSection extends RequiresCapabilities, Refreshes {
	type: 'table';
	title?: string;
	description?: string;
	source: OperationSource;
	columns: ExtensionColumn[];
}

/** The most series a chart draws, one per colour of Studio's chart palette. */
export const MAX_CHART_SERIES = 10;

/**
 * `chart`: values over time, drawn with the Status tab's charts. Its points are the records a registered
 * operation answers with (`source`, read as `operation-data` reads one, so the page lists the operation in
 * `access.reads`, and the section should list that capability too), or the rows of a table the page
 * declares reading (`database` and `table`). Each record is a point: `x` names the attribute holding its
 * time, and each of `series` a number to plot. A record without a time Studio can read is left out, and
 * the chart says how many were; so is one sharing its time with a later record, and a series value that
 * isn't a number is a gap. A chart draws at most `EXTENSION_ROW_LIMIT` points: from an operation the latest
 * by time, in whatever order it answers, from a table the first rows it reads in primary key
 * order, which with random keys such as UUIDs is a sample across time. History is better charted through
 * an operation that answers with the window to show.
 */
export type ChartSection =
	& ChartBase
	& (
		| { source: OperationSource; database?: undefined; table?: undefined; primaryKey?: undefined }
		| { database: string; table: string; primaryKey?: string; source?: undefined }
	);

interface ChartBase extends RequiresCapabilities, Refreshes {
	type: 'chart';
	title?: string;
	description?: string;
	/** `line` (the default) draws each series on its own; `stacked-area` stacks them, as parts of a whole. */
	style?: 'line' | 'stacked-area';
	/**
	 * The attribute holding each point's time: epoch milliseconds, or a string in ECMAScript's Date Time
	 * String Format, which every browser reads alike: `2026-12-08`, `2026-12-08T10:00Z`,
	 * `2026-12-08T10:00:00.000+01:00` (`Date.toISOString()` writes it). One to nine digits of a second
	 * (Python's `isoformat()` and Postgres write six, Go nine) are read to the millisecond, and an offset
	 * may be written `+0100`. As ECMAScript reads them, a time without an offset is in the viewer's own time
	 * zone, so write `Z` or an offset (Python's `isoformat()` of a naive `datetime` writes none), while a date
	 * alone is midnight UTC. Anything else is no time and is left out: a space before the time, a date that
	 * doesn't exist (`2026-02-30`), `toUTCString()`'s form, or a label like "build 7". Epoch seconds aren't recognised: a
	 * number is read as milliseconds, so they draw in January 1970. Nothing past what a `Date` holds, such
	 * as epoch nanoseconds, is a time either.
	 */
	x: string;
	/** What to plot, each a number attribute of the records; at most {@link MAX_CHART_SERIES}. */
	series: { attribute: string; label: string }[];
	/**
	 * How the axis and tooltip write a value: `number` (the default) as it is, `count` shortened (`1.2k`),
	 * `percent` a fraction as a percentage (0.25 as `25%`), `bytes` in B, KB, MB…, `duration` milliseconds as
	 * a duration. One this Studio doesn't know is drawn as `number`; a chart only displays, so that's safe.
	 */
	format?: 'number' | 'count' | 'percent' | 'bytes' | 'duration';
	/** Written after each value, as in `/s`. */
	unit?: string;
}

/**
 * A settings form bound to a single record, saved like a table's edits. Any field Studio can't draw makes
 * the whole form a placeholder.
 */
export interface FormSection extends RequiresCapabilities {
	type: 'form';
	title?: string;
	description?: string;
	database: string;
	table: string;
	recordId: string;
	primaryKey?: string;
	fields: ExtensionField[];
}

/**
 * `link`: one of Studio's own pages, on the instance or cluster the component page is on. It names a page,
 * never an address, so a component can't send anyone out of Studio, and a route can change without breaking
 * it. A viewer whose role can't open the page gets a disabled button saying so, or in a table plain text.
 * - `databases`: a table, a database's overview, or with neither the whole Databases page. Studio opens the
 *   first database in place of one that doesn't exist, and the database's overview in place of a table.
 * - `logs`: the log lines that contain the name of the application the page belongs to. That is a text
 *   search, and by default Harper names the application only on lines written with the `logger` imported
 *   from `harper` or a plugin's `scope.logger`. Those two can be in separate files, as on Fabric: the search
 *   starts in the first one's, and the page offers the other. The global `logger` doesn't add the name, nor does
 *   `console.log`, which reaches the log only when `logging.console` is on.
 * - `roles` and `secrets`: those Config pages, which only super users can open.
 *
 * Keys Studio doesn't know are ignored. `unsupported` is parser-produced, for a link it can't read.
 */
export type StudioLink =
	| { page: 'databases'; database?: string; table?: string }
	| { page: 'logs' }
	| { page: 'roles' }
	| { page: 'secrets' }
	| ({ page: 'unsupported' } & UnsupportedNotice);

/** `link`: a button that opens one of Studio's own pages, under a title and description saying why to go there. */
export interface LinkSection extends RequiresCapabilities {
	type: 'link';
	title?: string;
	description?: string;
	label: string;
	icon?: IconName | (string & {});
	link: Exclude<StudioLink, { page: 'unsupported' }>;
}

export interface ActionsSection extends RequiresCapabilities {
	type: 'actions';
	title?: string;
	description?: string;
	actions: (ExtensionAction | LinkAction)[];
}

/**
 * `link`: an action that opens one of Studio's own pages in place of sending a request; one with both is
 * refused. The section or the content must list the capability, since a Studio without it leaves out an action
 * that has no request before it reads the action's own `requires`. Keys that shape a request (`confirm`,
 * `inputs`, `result`, `variant`, `successMessage`) mean nothing here and are ignored.
 */
export interface LinkAction extends RequiresCapabilities {
	label: string;
	icon?: IconName | (string & {});
	link: StudioLink;
	request?: undefined;
}

/** Keys Studio doesn't know are ignored, so an optional key added later doesn't remove the action. */
export interface ExtensionAction extends RequiresCapabilities {
	label: string;
	icon?: IconName | (string & {});
	variant?: 'default' | 'destructive';
	/**
	 * Shown above the literal request in the confirmation dialog, which opens without it too for a table
	 * write or a destructive action.
	 */
	confirm?: string;
	request: ExtensionRequest;
	link?: undefined;
	successMessage?: string;
	/**
	 * `action-io`: filled in a dialog, beside the request they make, before it is sent. Each is a form
	 * field whose value is sent as the request's key named by its `attribute`, which can't be `operation`,
	 * one the request already sets, or one of Harper's envelope keys; one left empty isn't sent. At most
	 * {@link MAX_ACTION_INPUTS}.
	 */
	inputs?: ExtensionField[];
	/** `action-io`: what Studio shows of the answer, in the action's dialog. */
	result?: ActionResult;
	/** Parser-produced: why this Studio can't run the action, shown beside its disabled button. */
	unsupported?: UnsupportedNotice;
}

/** The most inputs an action asks for. */
export const MAX_ACTION_INPUTS = 20;

/**
 * `action-io`: how an action's answer is shown, all of it or the value at `path` (keys separated by dots,
 * own keys only). It is the component's, trusted no further than an `operation-data` read:
 * - `json`: the value as indented JSON, with a copy button; past {@link MAX_CODE_LENGTH} characters, its
 *   first ones, without one, since cut short it isn't JSON.
 * - `table`: a list of records, read-only in `columns`, at most `EXTENSION_ROW_LIMIT` rows.
 * - `code`: text, as a code section shows it.
 * - `download`: text, or anything else as JSON, saved as `filename` when the viewer asks.
 */
export type ActionResult =
	| { kind: 'json'; path?: string }
	| { kind: 'table'; path?: string; columns: ExtensionColumn[] }
	| { kind: 'code'; path?: string; language?: string }
	| { kind: 'download'; path?: string; filename: string };

/**
 * A request a page makes, always to the operations API and only as its access declares
 * (`checkPageRequest`): table DML on a declared table, or an operation its component registers
 * (`server.registerOperation`) and lists in `access.operations`. Harper's other operations, and envelope
 * keys such as `impersonate`, are refused. A write that needs the component's own logic goes through such
 * an operation, since DML skips it.
 */
export interface ExtensionRequest {
	operation: string;
	[key: string]: unknown;
}

export interface ExtensionColumn {
	attribute: string;
	label: string;
	/** A format this Studio doesn't know draws as plain text; a column only displays, so that's safe. */
	format?: 'text' | 'code' | 'badge' | 'boolean' | 'number' | 'datetime' | 'link';
	/**
	 * `link`: with `format: link`, the page every value in the column opens, the same one on each row. One
	 * Studio can't read leaves plain text and a note above the table.
	 */
	link?: StudioLink;
}

export interface ExtensionField {
	attribute: string;
	label: string;
	input: 'text' | 'url' | 'number' | 'textarea' | 'select' | 'switch';
	description?: string;
	placeholder?: string;
	required?: boolean;
	options?: { value: string | number; label: string }[];
	/**
	 * Used when adding a record, as written. An action's input keeps it only if the input holds it (one of a
	 * select's options, matched as text and sent as that option's value, a number for `number`, true or false
	 * for `switch`, and text for the rest, a number written out as text), and otherwise starts empty, as the
	 * request shown before Send says.
	 */
	defaultValue?: unknown;
}

/** A page placed in Studio, carrying which component it came from. */
export interface ResolvedExtensionPage extends ExtensionPageManifest {
	/** `<component>.<id>`, the route segment (encoded, since a plugin's npm scope holds a `/`). */
	key: string;
	/**
	 * The app that declared the page, or for a plugin's page `<app>.<plugin>` (nested plugins chain), so
	 * one plugin used by two apps gives two pages.
	 */
	component: string;
	/** The top-level app the page belongs to, whether it declared the page or loads the plugin that did. */
	application?: string;
	/**
	 * For a plugin's page, the plugins from the app down to the one that declared it (a plugin can load
	 * plugins), so `component` is `application` and these joined by dots. Absent for the app's own pages.
	 */
	plugins?: string[];
	/** PROTOTYPE: served by the in-memory demo data source rather than the cluster. */
	demo?: boolean;
}

/** Without `application` (a Harper from before plugin pages, or the dev prototype), a page's component is its app. */
export function pageApplication(page: Pick<ResolvedExtensionPage, 'application' | 'component'>): string {
	return page.application ?? page.component;
}

export function resolveExtensionPages(manifests: StudioExtensionManifest[], demo = false): ResolvedExtensionPage[] {
	return manifests.flatMap((manifest) =>
		manifest.pages.map((page) => ({
			...page,
			key: `${manifest.component}.${page.id}`,
			component: manifest.component,
			demo,
		}))
	);
}
