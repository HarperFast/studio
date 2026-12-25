import { isEnvelopeKey } from '@/features/instance/extensions/access';
import { safeFilename } from '@/features/instance/extensions/actionResult';
import { HARPER_OPERATIONS } from '@/features/instance/extensions/harperOperations';
import {
	type ActionResult,
	type ActionsSection,
	type ChartSection,
	type CodeSection,
	type ExtensionAccess,
	type ExtensionAction,
	type ExtensionColumn,
	type ExtensionContent,
	type ExtensionField,
	type ExtensionRequest,
	type ExtensionSection,
	type ExtensionTableGrant,
	type FormSection,
	type LinkAction,
	type LinkSection,
	type MarkdownSection,
	MAX_ACTION_INPUTS,
	MAX_CHART_SERIES,
	MAX_CODE_LENGTH,
	MAX_MARKDOWN_LENGTH,
	type OperationSource,
	type OperationTableSection,
	pageApplication,
	REFRESH_MAX_SECONDS,
	REFRESH_MIN_SECONDS,
	type ResolvedExtensionPage,
	type StatsSection,
	type StatValue,
	STUDIO_CAPABILITIES,
	type StudioLink,
	type TableSection,
	type UnsupportedNotice,
} from '@/features/instance/extensions/manifest';
import type { LocalRolePermissionAction } from '@/integrations/api/api.patch';

/**
 * `visible` is the default; `tucked` moves a tab into the nav's More menu; `hidden` leaves it out of the
 * nav entirely. Neither changes what the server allows — a hidden tab still opens from a link.
 */
export type TabVisibility = 'visible' | 'tucked' | 'hidden';

/**
 * What a cluster tells Studio about itself, from `get_studio_configuration`: its root config's `studio`
 * block, plus the pages its components declare in their own `config.yaml`.
 */
export interface StudioConfiguration {
	/**
	 * Keyed by a built-in tab, or by a component page's `<component>.<id>`. What the nav shows: Harper
	 * merges the root config's placements over each app's, and each app's over its plugins'.
	 */
	navigation: Record<string, TabVisibility>;
	/**
	 * The root config's placements alone, which preset setup merges into and writes back. Absent from a
	 * Harper whose navigation comes only from the root config, where it equals `navigation`.
	 */
	rootNavigation?: Record<string, TabVisibility>;
	/**
	 * The root config's placements aren't fully known: `rootNavigation` (or, without it, `navigation`) isn't
	 * a map, or holds an entry Studio can't read, such as a newer state. Setup writes the whole map back, so
	 * it must not write one with that entry missing.
	 */
	rootNavigationUnreadable?: true;
	/** The tab or page key Studio opens the cluster on. */
	landing?: string;
	pages: ResolvedExtensionPage[];
	/** The cluster can't answer (an older Harper, or a role without the operation), so nothing it set is known. */
	unavailable?: true;
}

export const EMPTY_STUDIO_CONFIGURATION: StudioConfiguration = Object.freeze({ navigation: {}, pages: [] });

const VISIBILITIES = new Set<string>(['visible', 'tucked', 'hidden']);
// A key or a component: `@` and `/` for a plugin's scoped npm name, `.` between an app and its plugins.
const NAVIGATION_KEY = /^[\w@./-]{1,128}$/;
const MAX_KEY = 128;
const PAGE_ID = /^[a-z0-9-]{1,64}$/;
const TABLE_ACTIONS = new Set<string>(['read', 'insert', 'update', 'delete']);
const FIELD_INPUTS = new Set<string>(['text', 'url', 'number', 'textarea', 'select', 'switch']);
const COLUMN_FORMATS = new Set<string>(['text', 'code', 'badge', 'boolean', 'number', 'datetime', 'link']);
const CHART_STYLES = new Set<string>(['line', 'stacked-area']);
const RESULT_KINDS = new Set<string>(['json', 'table', 'code', 'download']);
const CHART_FORMATS = new Set<string>(['number', 'count', 'percent', 'bytes', 'duration']);
const ACCESS_KEYS = new Set<string>(['role', 'tables', 'operations', 'reads', 'optional']);
const GRANT_KEYS = new Set<string>(['database', 'table', 'actions']);
/** Keys `access.optional` can never use; any other it doesn't know is ignored. */
const MEANINGLESS_OPTIONAL_KEYS = ['role', 'optional'];
// What a placeholder may repeat back. A declaration can hold anything, so anything else is described instead.
const IDENTIFIER = /^[\w.:-]{1,64}$/;
// Keys separated by dots, none empty.
const ANSWER_PATH = /^[^.]+(\.[^.]+)*$/;
const MAX_PATH = 256;
const MAX_OPERATION = 128;
/** Harper's own limit on a database or table name (`validation/common_validators.ts`). */
const MAX_NAME = 250;
const UNREADABLE_CONFIRM = "Studio couldn't read what this action asks you to confirm.";

/**
 * Reads the operation's response without trusting it. Harper passes a page's `content` and `access`
 * through as the component wrote them, so everything is checked here. A page without a usable key, name
 * or placement is dropped; past that, nothing is dropped silently, because the Studio bundled into
 * Harper reads pages written long after it shipped. What it can't draw becomes a placeholder saying why,
 * and access it can't fully read denies the page to every role.
 */
export function parseStudioConfiguration(
	raw: unknown,
	capabilities: ReadonlySet<string> = STUDIO_CAPABILITIES,
): StudioConfiguration {
	// A 200 that isn't an object, such as a page from something in front of Harper, says nothing about the
	// root config, so setup must not read it as one with nothing set and write its preset's settings over it.
	if (!isRecord(raw)) {
		return { ...EMPTY_STUDIO_CONFIGURATION, rootNavigationUnreadable: true };
	}
	const merged = parseNavigation(raw.navigation);
	const root = raw.rootNavigation === undefined ? undefined : parseNavigation(raw.rootNavigation);
	const navigation = merged.navigation ?? {};
	const rootNavigation = root?.navigation;
	// Without `rootNavigation`, Harper's `navigation` is the root config's alone.
	const rootNavigationUnreadable = root ? !root.readable : raw.navigation !== undefined && !merged.readable;
	const pages: ResolvedExtensionPage[] = [];
	const seen = new Set<string>();
	for (const candidate of Array.isArray(raw.pages) ? raw.pages : []) {
		const page = parsePage(candidate, capabilities);
		// First declaration wins, so a second component can't take over a page by reusing its key.
		if (page && !seen.has(page.key)) {
			seen.add(page.key);
			pages.push(page);
		}
	}
	return {
		navigation,
		...(rootNavigation ? { rootNavigation } : {}),
		...(rootNavigationUnreadable ? { rootNavigationUnreadable: true as const } : {}),
		landing: typeof raw.landing === 'string' && NAVIGATION_KEY.test(raw.landing) ? raw.landing : undefined,
		pages: withDistinctNames(pages),
	};
}

/** The entries Studio can read; `readable` is false when the value isn't a map or any entry was left out. */
function parseNavigation(raw: unknown): { navigation?: Record<string, TabVisibility>; readable: boolean } {
	if (!isRecord(raw)) {
		return { readable: false };
	}
	const navigation: Record<string, TabVisibility> = {};
	let readable = true;
	for (const [key, value] of Object.entries(raw)) {
		if (NAVIGATION_KEY.test(key) && typeof value === 'string' && VISIBILITIES.has(value)) {
			navigation[key] = value as TabVisibility;
		} else {
			readable = false;
		}
	}
	return { navigation, readable };
}

const SUFFIXES: ((page: ResolvedExtensionPage) => string)[] = [
	pageApplication,
	(page) => page.component,
];

/**
 * One plugin used by two apps declares the same page twice, so pages that would share a name in one
 * placement are told apart by the first of their app or their component that leaves the label unused
 * there, or else by their key. A page's own name stays as it was, even when it looks like another's
 * generated label.
 */
export function withDistinctNames<T extends ResolvedExtensionPage>(pages: T[]): T[] {
	const slot = (page: T, label: string) => `${page.placement}\n${label}`;
	const named = new Map<string, number>();
	for (const page of pages) {
		named.set(slot(page, page.name), (named.get(slot(page, page.name)) ?? 0) + 1);
	}
	const clashing = pages.filter((page) => (named.get(slot(page, page.name)) ?? 0) > 1);
	const taken = new Set(pages.filter((page) => !clashing.includes(page)).map((page) => slot(page, page.name)));
	const labels = new Map<T, string>();
	for (const suffix of SUFFIXES) {
		const pending = clashing.filter((page) => !labels.has(page));
		const label = (page: T) => `${page.name} (${suffix(page)})`;
		const counts = new Map<string, number>();
		for (const page of pending) {
			counts.set(slot(page, label(page)), (counts.get(slot(page, label(page))) ?? 0) + 1);
		}
		for (const page of pending) {
			if (counts.get(slot(page, label(page))) === 1 && !taken.has(slot(page, label(page)))) {
				labels.set(page, label(page));
				taken.add(slot(page, label(page)));
			}
		}
	}
	// Keys are unique, so only a page given that exact name itself could still match a page named by its key.
	return pages.map((page) =>
		clashing.includes(page) ? { ...page, name: labels.get(page) ?? `${page.name} (${page.key})` } : page
	);
}

function parsePage(raw: unknown, capabilities: ReadonlySet<string>): ResolvedExtensionPage | undefined {
	if (!isRecord(raw)) {
		return undefined;
	}
	const { component, id } = raw;
	if (typeof component !== 'string' || !NAVIGATION_KEY.test(component)) {
		return undefined;
	}
	// A key a navigation entry can't name would be a page nothing could place or land on.
	if (typeof id !== 'string' || !PAGE_ID.test(id) || component.length + 1 + id.length > MAX_KEY) {
		return undefined;
	}
	const name = text(raw.name, 40);
	if (!name || (raw.placement !== 'tab' && raw.placement !== 'config')) {
		return undefined;
	}
	const application = typeof raw.application === 'string' && NAVIGATION_KEY.test(raw.application)
			&& (component === raw.application || component.startsWith(`${raw.application}.`))
		? raw.application
		: undefined;
	const plugins = application === undefined ? undefined : parsePlugins(raw.plugins, application, component);
	return {
		key: `${component}.${id}`,
		component,
		...(application === undefined ? {} : { application }),
		...(plugins ? { plugins } : {}),
		id,
		name,
		icon: text(raw.icon, 64) ?? 'puzzle',
		placement: raw.placement,
		description: text(raw.description, 300),
		access: parseAccess(raw.access),
		content: parseContent(raw.content, capabilities),
	};
}

/**
 * Kept only when the app and the plugins spell out the component, as Harper builds it, so a page never
 * names a plugin its key doesn't. `application` is held to the same rule, as the component's first part.
 */
function parsePlugins(raw: unknown, application: string, component: string): string[] | undefined {
	const plugins = stringArray(raw);
	return plugins?.length && plugins.every(Boolean) && [application, ...plugins].join('.') === component
		? [...plugins]
		: undefined;
}

function parseAccess(raw: unknown): ExtensionAccess | undefined {
	if (raw === undefined) {
		return undefined;
	}
	if (!isRecord(raw)) {
		return { unreadable: ['access'] };
	}
	const unreadable = unknownKeys(raw, ACCESS_KEYS, 'access');
	const refused: string[] = [];
	const role = raw.role === 'super_user' || raw.role === 'structure_user' ? raw.role : undefined;
	if (raw.role !== undefined && !role) {
		unreadable.push('access.role');
	}
	const tables = raw.tables === undefined ? undefined : parseTableGrants(raw.tables, 'access.tables', unreadable);
	const operations = parseOperations(raw.operations, 'access.operations', unreadable, refused);
	const reads = parseOperations(raw.reads, 'access.reads', unreadable, refused);
	let optional: ExtensionAccess['optional'];
	if (raw.optional !== undefined) {
		if (isRecord(raw.optional)) {
			// An optional role, or optional grants inside optional, mean nothing, so no Studio will define either:
			// a page naming one is malformed, as it always was. Other keys are ignored, unlike under access: an
			// optional grant never decides who sees the page, and a Studio that doesn't know one can't send what
			// it grants. So a page using a newer one still opens on this Studio, which closes a page for any key
			// under access it doesn't know.
			unreadable.push(
				...MEANINGLESS_OPTIONAL_KEYS.filter((key) => Object.hasOwn(raw.optional as object, key))
					.map((key) => `access.optional.${key}`),
			);
			optional = {
				tables: raw.optional.tables === undefined
					? undefined
					: parseTableGrants(raw.optional.tables, 'access.optional.tables', unreadable),
				operations: parseOperations(raw.optional.operations, 'access.optional.operations', unreadable, refused),
				reads: parseOperations(raw.optional.reads, 'access.optional.reads', unreadable, refused),
			};
		} else {
			unreadable.push('access.optional');
		}
	}
	// Nothing else is kept: a page with any unreadable or refused entry is denied whatever the rest says.
	if (unreadable.length || refused.length) {
		return {
			...(unreadable.length ? { unreadable } : undefined),
			...(refused.length ? { refused } : undefined),
		};
	}
	return { role, tables, operations, reads, optional };
}

function unknownKeys(raw: Record<string, unknown>, known: ReadonlySet<string>, path: string): string[] {
	return Object.keys(raw).filter((key) => !known.has(key)).map((key) => keyPath(path, key));
}

/**
 * The component operations a page lists. One of Harper's own is refused rather than unreadable: no Studio
 * sends it (access.ts), and its name is one Studio knows, so the denial can say which.
 */
function parseOperations(raw: unknown, path: string, unreadable: string[], refused: string[]): string[] | undefined {
	if (raw === undefined) {
		return undefined;
	}
	const operations = stringArray(raw);
	if (!operations) {
		unreadable.push(path);
		return undefined;
	}
	refused.push(...operations.filter((operation) => HARPER_OPERATIONS.has(operation)));
	return operations;
}

function parseTableGrants(raw: unknown, listPath: string, unreadable: string[]): ExtensionTableGrant[] {
	if (!Array.isArray(raw)) {
		unreadable.push(listPath);
		return [];
	}
	return raw.flatMap((grant: unknown, index): ExtensionTableGrant[] => {
		const path = `${listPath}[${index}]`;
		if (!isRecord(grant)) {
			unreadable.push(path);
			return [];
		}
		const problems = unknownKeys(grant, GRANT_KEYS, path);
		const { database, table } = grant;
		if (typeof database !== 'string' || !database) {
			problems.push(`${path}.database`);
		}
		if (typeof table !== 'string' || !table) {
			problems.push(`${path}.table`);
		}
		const actions = stringArray(grant.actions);
		if (!actions?.length || !actions.every((action) => TABLE_ACTIONS.has(action))) {
			problems.push(`${path}.actions`);
		}
		unreadable.push(...problems);
		return problems.length || typeof database !== 'string' || typeof table !== 'string'
			? []
			: [{ database, table, actions: actions as LocalRolePermissionAction[] }];
	});
}

function parseContent(raw: unknown, capabilities: ReadonlySet<string>): ExtensionContent {
	if (!isRecord(raw)) {
		return { kind: 'unsupported', ...unreadable("Its content is missing or isn't a map.") };
	}
	const required = checkRequires(raw.requires, capabilities);
	if (required) {
		return { kind: 'unsupported', ...required };
	}
	if (raw.kind !== 'sections') {
		return { kind: 'unsupported', ...unknownName(raw.kind, 'content kind') };
	}
	if (!Array.isArray(raw.sections)) {
		return { kind: 'unsupported', ...unreadable("Its sections aren't a list.") };
	}
	if (!raw.sections.length) {
		return { kind: 'unsupported', ...unreadable('It has no sections.') };
	}
	// The content's `requires` covers every section in it, as a section's covers its actions.
	const inherited = stringArray(raw.requires) ?? [];
	return {
		kind: 'sections',
		sections: raw.sections.map((section) => parseSection(section, capabilities, inherited)),
	};
}

function parseSection(raw: unknown, capabilities: ReadonlySet<string>, inherited: readonly string[]): ExtensionSection {
	if (!isRecord(raw)) {
		return { type: 'unsupported', ...unreadable("It isn't a map.") };
	}
	const title = text(raw.title, 120);
	const section = checkRequires(raw.requires, capabilities)
		?? readSection(raw, title, capabilities, [...inherited, ...(stringArray(raw.requires) ?? [])]);
	return isNotice(section) ? { type: 'unsupported', title, ...section } : section;
}

/** `requires` is what the content and the section list: what a Studio must have to draw this section. */
function readSection(
	raw: Record<string, unknown>,
	title: string | undefined,
	capabilities: ReadonlySet<string>,
	requires: readonly string[],
): Exclude<ExtensionSection, { type: 'unsupported' }> | UnsupportedNotice {
	const description = text(raw.description, 500);
	switch (raw.type) {
		case 'text': {
			const body = text(raw.body, 5000);
			return body ? { type: 'text', title, body } : unreadable('It has no body.');
		}
		case 'markdown':
			return parseMarkdown(raw, title);
		case 'code':
			return parseCode(raw, title, description);
		case 'stats':
			return parseStats(raw, requires);
		case 'table':
			return parseTable(raw, title, description, requires);
		case 'chart':
			return parseChart(raw, title, description);
		case 'form':
			return parseForm(raw, title, description);
		case 'actions':
			return parseActions(raw, title, description, capabilities, requires);
		case 'link':
			return parseLinkSection(raw, title, description);
	}
	return unknownName(raw.type, 'type');
}

function parseStats(raw: Record<string, unknown>, requires: readonly string[]): StatsSection | UnsupportedNotice {
	const refresh = parseRefresh(raw.refreshSeconds, requires);
	if (isNotice(refresh)) {
		return refresh;
	}
	const items = (Array.isArray(raw.items) ? raw.items : []).flatMap((item: unknown): StatsSection['items'] => {
		const label = isRecord(item) ? text(item.label, 60) : undefined;
		// The label is what keeps an item's place; without one there is nothing to show.
		return isRecord(item) && label ? [{ label, icon: text(item.icon, 64), value: parseStatValue(item.value) }] : [];
	});
	if (!items.length) {
		return unreadable('It has no items with a label.');
	}
	return { type: 'stats', items, ...refresh };
}

function parseStatValue(raw: unknown): StatValue {
	if (isRecord(raw) && raw.kind === 'static' && typeof raw.value === 'string') {
		return { kind: 'static', value: raw.value.slice(0, 60) };
	}
	if (isRecord(raw) && raw.kind === 'count') {
		const { database, table, where } = raw;
		// An unreadable `where` would otherwise count the whole table under a filtered label.
		if (typeof database === 'string' && typeof table === 'string' && (where === undefined || isRecord(where))) {
			return { kind: 'count', database, table, where };
		}
	}
	if (isRecord(raw) && raw.kind === 'operation') {
		const read = parseOperationRead(raw, 'value');
		if (isNotice(read)) {
			return { kind: 'unsupported', ...read };
		}
		// A stat shows one value, so it always says which.
		return read.path === undefined
			? { kind: 'unsupported', ...unreadable("Its value doesn't say where in the answer to read.") }
			: { kind: 'operation', ...read, path: read.path };
	}
	if (isRecord(raw) && raw.kind !== 'static' && raw.kind !== 'count') {
		return { kind: 'unsupported', ...unknownName(raw.kind, 'value kind') };
	}
	return { kind: 'unsupported', ...unreadable("Its value can't be read.") };
}

/**
 * `operation-data`: the operation, args and path a section reads, from `raw` (a stat's value or a section's
 * `source`), or why not. Keys Studio doesn't know are ignored, as on an action. That the page declares the
 * operation, and that it isn't Harper's own, is checked when the section draws, saying so in its place.
 */
function parseOperationRead(
	raw: Record<string, unknown>,
	what: 'value' | 'source',
): OperationSource | UnsupportedNotice {
	const { operation, args, path } = raw;
	if (typeof operation !== 'string' || !operation || operation.length > MAX_OPERATION) {
		return unreadable(`Its ${what} names no operation Studio can read.`);
	}
	if (args !== undefined && !isRecord(args)) {
		return unreadable(`Its ${what}'s args aren't a map.`);
	}
	// They'd be replaced: the request is `{ ...args, operation }`.
	if (args !== undefined && Object.hasOwn(args, 'operation')) {
		return unreadable(`Its ${what}'s args can't set the operation.`);
	}
	if (path !== undefined && (typeof path !== 'string' || path.length > MAX_PATH || !ANSWER_PATH.test(path))) {
		return unreadable(`Its ${what}'s path isn't a list of keys separated by dots.`);
	}
	return {
		operation,
		...(args === undefined ? {} : { args }),
		...(path === undefined ? {} : { path }),
	};
}

/**
 * `operation-data`: how often a section reads again, within Studio's bounds, or why it can't be read. A
 * Studio without `operation-data` ignores `refreshSeconds` and reads once, so a section using it must list
 * the capability (on itself or its content): one that doesn't is refused here, where its author sees it,
 * rather than looking live on an older Studio.
 */
function parseRefresh(
	raw: unknown,
	requires: readonly string[],
): Pick<StatsSection, 'refreshSeconds'> | UnsupportedNotice {
	if (raw === undefined) {
		return {};
	}
	if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
		return unreadable("Its refreshSeconds isn't a number of seconds.");
	}
	if (!requires.includes('operation-data')) {
		return unreadable(
			"It has refreshSeconds but doesn't require operation-data, so an older Studio would read it once and look live.",
		);
	}
	return { refreshSeconds: Math.min(Math.max(raw, REFRESH_MIN_SECONDS), REFRESH_MAX_SECONDS) };
}

function parseTable(
	raw: Record<string, unknown>,
	title: string | undefined,
	description: string | undefined,
	requires: readonly string[],
): TableSection | OperationTableSection | UnsupportedNotice {
	if (raw.source !== undefined) {
		return parseOperationTable(raw, title, description, requires);
	}
	const target = parseTarget(raw);
	if (isNotice(target)) {
		return target;
	}
	const columns = parseColumns(raw.columns);
	if (isNotice(columns)) {
		return columns;
	}
	const refresh = parseRefresh(raw.refreshSeconds, requires);
	if (isNotice(refresh)) {
		return refresh;
	}
	const fields = raw.fields === undefined ? undefined : parseFields(raw.fields);
	return {
		type: 'table',
		title,
		description,
		...target,
		columns,
		// An editor missing a field would write records without it, so the table stays read-only instead.
		...(fields === undefined ? {} : isNotice(fields) ? { editingUnsupported: fields } : { fields }),
		itemName: text(raw.itemName, 40),
		...refresh,
	};
}

/** `operation-data`: a read-only table of the records a registered operation answers with. */
function parseOperationTable(
	raw: Record<string, unknown>,
	title: string | undefined,
	description: string | undefined,
	requires: readonly string[],
): OperationTableSection | UnsupportedNotice {
	if (!isRecord(raw.source)) {
		return unreadable("Its source isn't a map.");
	}
	if (raw.database !== undefined || raw.table !== undefined || raw.primaryKey !== undefined) {
		return unreadable('It names both a source and a table, and reads from one or the other.');
	}
	// Studio never writes to an operation's answer, and a table that silently ignored its fields would look
	// editable to whoever wrote them.
	if (raw.fields !== undefined) {
		return unreadable("Its rows come from an operation, which Studio doesn't edit, so it takes no fields.");
	}
	const source = parseOperationRead(raw.source, 'source');
	if (isNotice(source)) {
		return source;
	}
	const columns = parseColumns(raw.columns);
	if (isNotice(columns)) {
		return columns;
	}
	const refresh = parseRefresh(raw.refreshSeconds, requires);
	if (isNotice(refresh)) {
		return refresh;
	}
	return { type: 'table', title, description, source, columns, ...refresh };
}

/** `markdown`: refused whole rather than cut short, which could end it inside a table or a fence. */
function parseMarkdown(raw: Record<string, unknown>, title: string | undefined): MarkdownSection | UnsupportedNotice {
	if (typeof raw.body !== 'string' || !raw.body.trim()) {
		return unreadable('It has no body.');
	}
	if (raw.body.length > MAX_MARKDOWN_LENGTH) {
		return unreadable(
			`Its body is longer than the ${MAX_MARKDOWN_LENGTH.toLocaleString('en-US')} characters Studio draws.`,
		);
	}
	return { type: 'markdown', title, body: raw.body };
}

/** `code`: written in the manifest or read from a registered operation, and never cut short, since it's copied. */
function parseCode(
	raw: Record<string, unknown>,
	title: string | undefined,
	description: string | undefined,
): CodeSection | UnsupportedNotice {
	const language = text(raw.language, 32);
	const base = { type: 'code' as const, title, description, ...(language ? { language } : {}) };
	if (raw.source !== undefined) {
		if (raw.code !== undefined) {
			return unreadable('It has both code and a source, and shows one or the other.');
		}
		if (!isRecord(raw.source)) {
			return unreadable("Its source isn't a map.");
		}
		const source = parseOperationRead(raw.source, 'source');
		return isNotice(source) ? source : { ...base, source };
	}
	if (typeof raw.code !== 'string' || !raw.code.trim()) {
		return unreadable('It has no code, and no source to read it from.');
	}
	// A YAML block scalar ends in a newline, and may start with blank lines; indentation stays.
	const code = raw.code.replace(/^(?:[ \t]*\r?\n)+/, '').trimEnd();
	if (code.length > MAX_CODE_LENGTH) {
		return unreadable(
			`Its code is longer than the ${MAX_CODE_LENGTH.toLocaleString('en-US')} characters Studio shows.`,
		);
	}
	return { ...base, code };
}

/** `chart`: values over time, from a registered operation or a declared table. */
function parseChart(
	raw: Record<string, unknown>,
	title: string | undefined,
	description: string | undefined,
): ChartSection | UnsupportedNotice {
	// A style this Studio doesn't know would mean something else drawn as lines, so it waits for a newer one.
	if (raw.style !== undefined && (typeof raw.style !== 'string' || !CHART_STYLES.has(raw.style))) {
		return unknownName(raw.style, 'chart style');
	}
	let points: { source: OperationSource } | Pick<TableSection, 'database' | 'table' | 'primaryKey'>;
	if (raw.source !== undefined) {
		if (raw.database !== undefined || raw.table !== undefined || raw.primaryKey !== undefined) {
			return unreadable('It names both a source and a table, and reads from one or the other.');
		}
		if (!isRecord(raw.source)) {
			return unreadable("Its source isn't a map.");
		}
		const source = parseOperationRead(raw.source, 'source');
		if (isNotice(source)) {
			return source;
		}
		points = { source };
	} else {
		if (raw.database === undefined && raw.table === undefined) {
			return unreadable('It names neither a source nor a database and table to read its points from.');
		}
		const target = parseTarget(raw);
		if (isNotice(target)) {
			return target;
		}
		points = target;
	}
	if (typeof raw.x !== 'string' || !raw.x) {
		return unreadable("It doesn't name the attribute holding each point's time.");
	}
	if (!Array.isArray(raw.series) || !raw.series.length) {
		return unreadable('It has no series to draw.');
	}
	if (raw.series.length > MAX_CHART_SERIES) {
		return unreadable(`It has ${raw.series.length} series, and Studio draws at most ${MAX_CHART_SERIES}.`);
	}
	const series = parseAll(raw.series, (entry) => {
		const label = isRecord(entry) ? text(entry.label, 60) : undefined;
		return isRecord(entry) && typeof entry.attribute === 'string' && entry.attribute && label
			? { attribute: entry.attribute, label }
			: undefined;
	});
	if (!series) {
		return unreadable('Each of its series needs an attribute and a label.');
	}
	// A chart needn't require operation-data to refresh: every Studio that draws one refreshes it, and one
	// without `chart` draws a placeholder rather than reading it once.
	const refresh = parseRefresh(raw.refreshSeconds, ['operation-data']);
	if (isNotice(refresh)) {
		return refresh;
	}
	return {
		type: 'chart',
		title,
		description,
		...(raw.style === undefined ? {} : { style: raw.style as ChartSection['style'] }),
		...points,
		x: raw.x,
		series,
		// Like a column's: one this Studio doesn't know is drawn plainly, and a chart only displays.
		...(typeof raw.format === 'string' && CHART_FORMATS.has(raw.format)
			? { format: raw.format as ChartSection['format'] }
			: {}),
		...(text(raw.unit, 16) === undefined ? {} : { unit: text(raw.unit, 16) }),
		...refresh,
	};
}

function parseColumns(raw: unknown): ExtensionColumn[] | UnsupportedNotice {
	const columns = (Array.isArray(raw) ? raw : []).map(parseColumn).filter((column) => column !== undefined);
	return columns.length ? columns : unreadable('It has no columns Studio can read.');
}

function parseForm(
	raw: Record<string, unknown>,
	title: string | undefined,
	description: string | undefined,
): FormSection | UnsupportedNotice {
	const target = parseTarget(raw);
	if (isNotice(target)) {
		return target;
	}
	if (typeof raw.recordId !== 'string' || !raw.recordId) {
		return unreadable("It doesn't name the record it edits.");
	}
	const fields = parseFields(raw.fields ?? []);
	if (isNotice(fields)) {
		return fields;
	}
	return fields.length
		? { type: 'form', title, description, ...target, recordId: raw.recordId, fields }
		: unreadable('It has no fields.');
}

function parseTarget(
	raw: Record<string, unknown>,
): Pick<TableSection, 'database' | 'table' | 'primaryKey'> | UnsupportedNotice {
	const { database, table, primaryKey } = raw;
	if (typeof database !== 'string' || !database || typeof table !== 'string' || !table) {
		return unreadable("It doesn't name a database and table.");
	}
	// Reads and writes go by this key, so a guessed one could change the wrong record.
	if (primaryKey !== undefined && (typeof primaryKey !== 'string' || !primaryKey)) {
		return unreadable("Its primaryKey isn't an attribute name.");
	}
	return { database, table, primaryKey };
}

function parseColumn(raw: unknown): ExtensionColumn | undefined {
	if (!isRecord(raw) || typeof raw.attribute !== 'string' || !text(raw.label, 60)) {
		return undefined;
	}
	return {
		attribute: raw.attribute,
		label: text(raw.label, 60)!,
		format: typeof raw.format === 'string' && COLUMN_FORMATS.has(raw.format)
			? raw.format as ExtensionColumn['format']
			: undefined,
		...(raw.format === 'link' ? { link: parseLink(raw.link) } : {}),
	};
}

function parseLinkSection(
	raw: Record<string, unknown>,
	title: string | undefined,
	description: string | undefined,
): LinkSection | UnsupportedNotice {
	const label = text(raw.label, 60);
	if (!label) {
		return unreadable('It has no label.');
	}
	const link = parseLink(raw.link);
	return link.page === 'unsupported'
		? { cause: link.cause, reason: link.reason }
		: { type: 'link', title, description, label, icon: text(raw.icon, 64), link };
}

function parseLink(raw: unknown): StudioLink {
	if (!isRecord(raw)) {
		return { page: 'unsupported', ...unreadable("Its link isn't a map naming one of Studio's pages.") };
	}
	switch (raw.page) {
		case 'databases': {
			const { database, table } = raw;
			if ((database !== undefined && !isNameToOpen(database)) || (table !== undefined && !isNameToOpen(table))) {
				return { page: 'unsupported', ...unreadable("Its link has a database or table name Studio can't read.") };
			}
			if (table !== undefined && database === undefined) {
				return { page: 'unsupported', ...unreadable("Its link names a table but not the table's database.") };
			}
			return {
				page: 'databases',
				...(database === undefined ? {} : { database }),
				...(table === undefined ? {} : { table }),
			};
		}
		case 'logs':
		case 'roles':
		case 'secrets':
			return { page: raw.page };
	}
	return {
		page: 'unsupported',
		...(raw.page === undefined ? unreadable("Its link doesn't name a page.") : unknownName(raw.page, "link's page")),
	};
}

/**
 * `.` and `..` are refused: no table is called either, and whatever reads one in a path may take it as a step.
 * So is half a surrogate pair, which JSON can hold and `encodeURIComponent` throws on.
 */
function isNameToOpen(value: unknown): value is string {
	return typeof value === 'string' && value !== '' && value.length <= MAX_NAME && !/^\.\.?$|\p{Surrogate}/u.test(value);
}

/** Every field, or why not: a form or editor with a field left out would write records without it. */
function parseFields(raw: unknown): ExtensionField[] | UnsupportedNotice {
	if (!Array.isArray(raw)) {
		return unreadable("Its fields aren't a list.");
	}
	const fields: ExtensionField[] = [];
	for (const [index, candidate] of raw.entries()) {
		const field = parseField(candidate, index);
		if (isNotice(field)) {
			return field;
		}
		fields.push(field);
	}
	return fields;
}

function parseField(raw: unknown, index: number): ExtensionField | UnsupportedNotice {
	if (!isRecord(raw)) {
		return unreadable(`Its field ${index + 1} isn't a map.`);
	}
	const { attribute, input } = raw;
	const name = typeof attribute === 'string' && IDENTIFIER.test(attribute)
		? `field "${attribute}"`
		: `field ${index + 1}`;
	const label = text(raw.label, 60);
	if (typeof attribute !== 'string' || !attribute || !label) {
		return unreadable(`Its ${name} needs an attribute and a label.`);
	}
	if (typeof input !== 'string' || !FIELD_INPUTS.has(input)) {
		return typeof input === 'string' && IDENTIFIER.test(input)
			? newerStudio(`Its ${name} uses the input "${input}", which this version of Studio doesn't know.`)
			: unreadable(`Its ${name} has no input Studio can read.`);
	}
	if (raw.required !== undefined && typeof raw.required !== 'boolean') {
		return unreadable(`Its ${name} has a required that isn't true or false.`);
	}
	const options = raw.options === undefined
		? undefined
		: Array.isArray(raw.options)
		? parseAll(raw.options, parseOption) ?? null
		: null;
	if (options === null) {
		return unreadable(`Its ${name} has options Studio can't read.`);
	}
	return {
		attribute,
		label,
		input: input as ExtensionField['input'],
		description: text(raw.description, 300),
		placeholder: text(raw.placeholder, 120),
		required: raw.required === true,
		options,
		defaultValue: raw.defaultValue,
	};
}

/**
 * An action input, its default kept only if its input holds it, so the request shown before Send is what's
 * sent: a select's is the option it matches as text (YAML writes `3` and `"3"` alike), sent as that option's
 * value; a number's a finite number; a switch's true or false; any other's text, a finite number written
 * out as text (YAML reads `8080` as a number). Anything else, `null` included, is dropped, leaving the input
 * empty.
 */
function fitDefault(field: ExtensionField): ExtensionField {
	const { defaultValue: value, input, options } = field;
	let fitted: unknown;
	switch (input) {
		case 'select':
			fitted = typeof value === 'string' || typeof value === 'number'
				? options?.find((option) => String(option.value) === String(value))?.value
				: undefined;
			break;
		case 'number':
			fitted = typeof value === 'number' && Number.isFinite(value) ? value : undefined;
			break;
		case 'switch':
			fitted = typeof value === 'boolean' ? value : undefined;
			break;
		default:
			fitted = typeof value === 'string'
				? value
				: typeof value === 'number' && Number.isFinite(value)
				? String(value)
				: undefined;
	}
	return fitted === value ? field : { ...field, defaultValue: fitted };
}

function parseOption(raw: unknown): { value: string | number; label: string } | undefined {
	const label = isRecord(raw) ? text(raw.label, 80) : undefined;
	// An empty string can't be a select item's value (Radix reserves it for "no selection" and throws).
	return isRecord(raw) && label
			&& ((typeof raw.value === 'string' && raw.value !== '') || typeof raw.value === 'number')
		? { value: raw.value, label }
		: undefined;
}

function parseActions(
	raw: Record<string, unknown>,
	title: string | undefined,
	description: string | undefined,
	capabilities: ReadonlySet<string>,
	requires: readonly string[],
): ActionsSection | UnsupportedNotice {
	const actions = (Array.isArray(raw.actions) ? raw.actions : [])
		.map((action) => parseAction(action, capabilities, requires))
		.filter((action) => action !== undefined);
	if (!actions.length) {
		return unreadable('It has no actions with a label and an operation to run or a page to open.');
	}
	return { type: 'actions', title, description, actions };
}

/** `requires` is what the content and the section list, which the action's own adds to. */
function parseAction(
	raw: unknown,
	capabilities: ReadonlySet<string>,
	requires: readonly string[],
): ExtensionAction | LinkAction | undefined {
	if (!isRecord(raw) || !text(raw.label, 60)) {
		return undefined;
	}
	if (raw.link !== undefined) {
		const refused = checkRequires(raw.requires, capabilities) ?? checkLinkAction(raw, requires);
		return {
			label: text(raw.label, 60)!,
			icon: text(raw.icon, 64),
			link: refused ? { page: 'unsupported', ...refused } : parseLink(raw.link),
		};
	}
	const request = parseRequest(raw.request);
	if (!request) {
		return undefined;
	}
	const io = parseActionIo(raw, request, [...requires, ...(stringArray(raw.requires) ?? [])]);
	return {
		label: text(raw.label, 60)!,
		icon: text(raw.icon, 64),
		variant: raw.variant === 'destructive' ? 'destructive' : 'default',
		// A confirmation asked for in a shape this Studio can't read still asks, rather than running unasked.
		confirm: raw.confirm === undefined ? undefined : text(raw.confirm, 300) ?? UNREADABLE_CONFIRM,
		request,
		successMessage: text(raw.successMessage, 120),
		...(isNotice(io) ? {} : io),
		// What Studio lacks comes first: a newer Studio may read inputs or a result this one can't.
		unsupported: checkRequires(raw.requires, capabilities) ?? (isNotice(io) ? io : undefined),
	};
}

/**
 * `link`: why an action that links would go wrong on a Studio without it, refused here where its author sees
 * it. That Studio would send a `request` beside the link, and drops an action with no request before reading
 * the action's own `requires`, so only the section's or the content's counts.
 */
function checkLinkAction(raw: Record<string, unknown>, requires: readonly string[]): UnsupportedNotice | undefined {
	if (raw.request !== undefined) {
		return unreadable('It has both a request and a link, and can have only one.');
	}
	return requires.includes('link') ? undefined : unreadable(
		"It opens a page but its section doesn't require link, so an older Studio would leave it out.",
	);
}

/**
 * `action-io`: an action's inputs and result, or why it can't run. An action with either must require
 * `action-io`, since a Studio without it ignores both and would send the request with no inputs: one that
 * doesn't is refused here, where its author will see it, rather than misfiring on an older Studio.
 */
function parseActionIo(
	raw: Record<string, unknown>,
	request: ExtensionRequest,
	requires: readonly string[],
): Pick<ExtensionAction, 'inputs' | 'result'> | UnsupportedNotice {
	if (raw.inputs === undefined && raw.result === undefined) {
		return {};
	}
	// Listed on the action, its section or the content: a Studio without it shows any of them as a placeholder.
	if (!requires.includes('action-io')) {
		return unreadable(
			"It has inputs or a result but doesn't require action-io, so an older Studio would run it without them.",
		);
	}
	let inputs: ExtensionField[] | undefined;
	if (raw.inputs !== undefined) {
		const fields = parseFields(raw.inputs);
		if (isNotice(fields)) {
			return fields;
		}
		if (!fields.length || fields.length > MAX_ACTION_INPUTS) {
			return unreadable(`It needs from 1 to ${MAX_ACTION_INPUTS} inputs, if it has any.`);
		}
		// Each fills the request's key of that name, which must be its own: the request's are fixed.
		const clash = fields.find(({ attribute }) =>
			attribute === 'operation' || Object.hasOwn(request, attribute) || isEnvelopeKey(attribute)
		);
		if (clash) {
			return unreadable(
				`Its input "${clash.attribute}" would set a key its request sets, or one a page can't send.`,
			);
		}
		if (new Set(fields.map(({ attribute }) => attribute)).size !== fields.length) {
			return unreadable('Two of its inputs fill the same key.');
		}
		inputs = fields.map(fitDefault);
	}
	let result: ActionResult | undefined;
	if (raw.result !== undefined) {
		const parsed = parseActionResult(raw.result);
		if (isNotice(parsed)) {
			return parsed;
		}
		result = parsed;
	}
	return { ...(inputs ? { inputs } : {}), ...(result ? { result } : {}) };
}

function parseActionResult(raw: unknown): ActionResult | UnsupportedNotice {
	if (!isRecord(raw)) {
		return unreadable("Its result isn't a map.");
	}
	if (typeof raw.kind !== 'string' || !RESULT_KINDS.has(raw.kind)) {
		return unknownName(raw.kind, 'result kind');
	}
	const { path } = raw;
	if (path !== undefined && (typeof path !== 'string' || path.length > MAX_PATH || !ANSWER_PATH.test(path))) {
		return unreadable("Its result's path isn't a list of keys separated by dots.");
	}
	const at = path === undefined ? {} : { path };
	switch (raw.kind) {
		case 'table': {
			const columns = parseColumns(raw.columns);
			return isNotice(columns) ? columns : { kind: 'table', ...at, columns };
		}
		case 'code': {
			const language = text(raw.language, 32);
			return { kind: 'code', ...at, ...(language ? { language } : {}) };
		}
		case 'download': {
			const filename = text(raw.filename, 120);
			return { kind: 'download', ...at, filename: safeFilename(filename ?? 'result.txt') };
		}
		default:
			return { kind: 'json', ...at };
	}
}

function parseRequest(raw: unknown): ExtensionRequest | undefined {
	return isRecord(raw) && typeof raw.operation === 'string' ? { ...raw, operation: raw.operation } : undefined;
}

/** Absent `requires` is the 5.4 baseline; anything else must be a list this Studio fully supports. */
function checkRequires(raw: unknown, capabilities: ReadonlySet<string>): UnsupportedNotice | undefined {
	if (raw === undefined) {
		return undefined;
	}
	if (!Array.isArray(raw) || !raw.every((name) => typeof name === 'string')) {
		return unreadable("Its requires isn't a list of capability names.");
	}
	const missing = raw.filter((name) => !capabilities.has(name));
	if (!missing.length) {
		return undefined;
	}
	const named = missing.filter((name) => IDENTIFIER.test(name)).slice(0, 3);
	const list = named.length
		? named.map((name) => `"${name}"`).join(', ') + (missing.length > named.length ? ' and more' : '')
		: 'a capability';
	return newerStudio(`It requires ${list}, which this version of Studio doesn't have.`);
}

/** A `kind` or `type` this Studio doesn't draw: newer when it is a name, malformed when it isn't one. */
function unknownName(value: unknown, what: string): UnsupportedNotice {
	if (value === undefined) {
		return unreadable(`It has no ${what}.`);
	}
	return typeof value === 'string' && IDENTIFIER.test(value)
		? newerStudio(`Its ${what} "${value}" isn't one this version of Studio knows.`)
		: unreadable(`Its ${what} can't be read.`);
}

function newerStudio(reason: string): UnsupportedNotice {
	return { cause: 'newer-studio', reason };
}

function unreadable(reason: string): UnsupportedNotice {
	return { cause: 'unreadable', reason };
}

function isNotice<T extends object>(value: T | UnsupportedNotice): value is UnsupportedNotice {
	return 'cause' in value;
}

function keyPath(parent: string, key: string): string {
	return IDENTIFIER.test(key) ? `${parent}.${key}` : `a key in ${parent}`;
}

function parseAll<T>(values: unknown[], parse: (value: unknown) => T | undefined): T[] | undefined {
	const parsed: T[] = [];
	for (const value of values) {
		const result = parse(value);
		if (result === undefined) {
			return undefined;
		}
		parsed.push(result);
	}
	return parsed;
}

function text(value: unknown, max: number): string | undefined {
	if (typeof value !== 'string') {
		return undefined;
	}
	const trimmed = value.trim();
	return trimmed ? trimmed.slice(0, max) : undefined;
}

function stringArray(value: unknown): string[] | undefined {
	return Array.isArray(value) && value.every((entry) => typeof entry === 'string') ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}
