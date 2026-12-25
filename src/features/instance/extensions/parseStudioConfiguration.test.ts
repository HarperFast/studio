import {
	type ExtensionAction,
	type ExtensionContent,
	type ExtensionSection,
	MAX_ACTION_INPUTS,
	MAX_CHART_SERIES,
	MAX_CODE_LENGTH,
	MAX_MARKDOWN_LENGTH,
	REFRESH_MAX_SECONDS,
	REFRESH_MIN_SECONDS,
	type ResolvedExtensionPage,
	type StatsSection,
	STUDIO_CAPABILITIES,
	type StudioLink,
	type TableSection,
	type UnsupportedNotice,
} from '@/features/instance/extensions/manifest';
import { parseStudioConfiguration } from '@/features/instance/extensions/parseStudioConfiguration';
import { DEMO_EXTENSIONS } from '@/features/instance/extensions/prototype/demoExtensions';
import { describe, expect, it } from 'vitest';

const page = (overrides: Record<string, unknown> = {}) => ({
	component: 'harper-redirects',
	id: 'redirects',
	name: 'Redirects',
	icon: 'signpost',
	placement: 'tab',
	content: { kind: 'sections', sections: [{ type: 'text', body: 'Hello' }] },
	...overrides,
});

const parsePage = (overrides: Record<string, unknown>, capabilities?: ReadonlySet<string>): ResolvedExtensionPage => {
	const { pages } = parseStudioConfiguration({ pages: [page(overrides)] }, capabilities);
	expect(pages).toHaveLength(1);
	return pages[0];
};

const parseContent = (content: unknown, capabilities?: ReadonlySet<string>): ExtensionContent =>
	parsePage({ content }, capabilities).content;

const parseSections = (sections: unknown[], capabilities?: ReadonlySet<string>): ExtensionSection[] => {
	const content = parseContent({ kind: 'sections', sections }, capabilities);
	if (content.kind !== 'sections') {
		throw new Error(`expected sections, got: ${content.reason}`);
	}
	return content.sections;
};

const parseSection = (section: unknown): ExtensionSection => parseSections([section])[0];

const table = (overrides: Record<string, unknown> = {}) => ({
	type: 'table',
	database: 'redirects',
	table: 'Rule',
	columns: [{ attribute: 'source', label: 'From' }],
	...overrides,
});

const form = (overrides: Record<string, unknown> = {}) => ({
	type: 'form',
	title: 'Settings',
	database: 'cache',
	table: 'Settings',
	recordId: 'default',
	fields: [{ attribute: 'ttl', label: 'TTL', input: 'number' }],
	...overrides,
});

describe('parseStudioConfiguration', () => {
	it('keeps a well-formed page and keys it by component and id', () => {
		const { pages } = parseStudioConfiguration({ pages: [page()] });
		expect(pages).toHaveLength(1);
		expect(pages[0]).toMatchObject({ key: 'harper-redirects.redirects', name: 'Redirects', placement: 'tab' });
		expect(pages[0].content).toEqual({ kind: 'sections', sections: [{ type: 'text', body: 'Hello' }] });
	});

	it('drops a page it cannot place without dropping its neighbours', () => {
		const { pages } = parseStudioConfiguration({
			pages: [
				page({ id: 'Not Valid' }),
				page({ placement: 'sidebar' }),
				page({ name: '   ' }),
				page({ component: 'bad component!' }),
				null,
				page({ id: 'ok' }),
			],
		});
		expect(pages.map((candidate) => candidate.key)).toEqual(['harper-redirects.ok']);
	});

	it('lets the first declaration of a key win', () => {
		const { pages } = parseStudioConfiguration({ pages: [page({ name: 'First' }), page({ name: 'Second' })] });
		expect(pages.map((candidate) => candidate.name)).toEqual(['First']);
	});

	it('lets the first declaration win even when it is only a placeholder', () => {
		const { pages } = parseStudioConfiguration({
			pages: [page({ name: 'First', content: { kind: 'frame' } }), page({ name: 'Second' })],
		});
		expect(pages.map((candidate) => [candidate.name, candidate.content.kind])).toEqual([['First', 'unsupported']]);
	});

	it('keeps only the navigation values it knows', () => {
		const { navigation, landing } = parseStudioConfiguration({
			navigation: { applications: 'hidden', logs: 'tucked', apis: 'gone', 'bad key!': 'hidden', status: 3 },
			landing: 'harper-redirects.redirects',
		});
		expect(navigation).toEqual({ applications: 'hidden', logs: 'tucked' });
		expect(landing).toBe('harper-redirects.redirects');
	});

	it("keeps a plugin's page under its app, with the scoped npm name in its key", () => {
		const parsed = parsePage({
			component: 'shop.@harperfast/redirector',
			application: 'shop',
		});
		expect(parsed).toMatchObject({
			key: 'shop.@harperfast/redirector.redirects',
			component: 'shop.@harperfast/redirector',
			application: 'shop',
			name: 'Redirects',
		});
	});

	it('ignores an application it cannot read, keeping the page', () => {
		expect(parsePage({ application: 'a b' }).application).toBeUndefined();
	});

	it('ignores an application the component does not start with, keeping the page', () => {
		const applicationOf = (component: string, application: string) => parsePage({ component, application }).application;
		expect(applicationOf('alpha', 'shop')).toBeUndefined();
		expect(applicationOf('shopfront.cache', 'shop')).toBeUndefined();
		expect(applicationOf('shop', 'shop')).toBe('shop');
	});

	it('names the plugins between an app and the page, a nested plugin as its chain', () => {
		expect(
			parsePage({ component: 'shop.@harperfast/redirector', application: 'shop', plugins: ['@harperfast/redirector'] }),
		)
			.toMatchObject({ application: 'shop', plugins: ['@harperfast/redirector'] });
		expect(parsePage({ component: 'shop.cache.v2.store', application: 'shop', plugins: ['cache.v2', 'store'] }).plugins)
			.toEqual(['cache.v2', 'store']);
	});

	it('leaves out plugins that would name a plugin the key does not, keeping the page', () => {
		const pluginsOf = (overrides: Record<string, unknown>) =>
			parsePage({ component: 'shop.redirector', application: 'shop', ...overrides }).plugins;
		expect(pluginsOf({ plugins: ['prerender'] })).toBeUndefined();
		expect(pluginsOf({ plugins: ['redirector'], application: undefined })).toBeUndefined();
		expect(pluginsOf({ plugins: 'redirector' })).toBeUndefined();
		expect(pluginsOf({ plugins: [] })).toBeUndefined();
		expect(pluginsOf({ plugins: ['redirector', ''], component: 'shop.redirector.' })).toBeUndefined();
		expect(pluginsOf({ plugins: [7] })).toBeUndefined();
		expect(parsePage({ component: 'shop', application: 'shop', plugins: [] }).plugins).toBeUndefined();
		expect(parsePage({ component: 'shop', application: 'shop' }).plugins).toBeUndefined();
	});

	it('drops a page whose key is longer than a navigation key may be', () => {
		const component = `app.${'p'.repeat(121)}`; // 125 characters, so 'ab' makes a 128-character key
		expect(parseStudioConfiguration({ pages: [page({ component, id: 'ab' })] }).pages).toHaveLength(1);
		expect(parseStudioConfiguration({ pages: [page({ component, id: 'abc' })] }).pages).toEqual([]);
	});

	it("reads the root config's placements apart from the merged ones, and only when sent", () => {
		const parsed = parseStudioConfiguration({
			navigation: { logs: 'hidden', 'shop.@harperfast/redirector.redirects': 'tucked' },
			rootNavigation: { logs: 'hidden', bad: 'gone' },
			pages: [],
		});
		expect(parsed.navigation).toEqual({ logs: 'hidden', 'shop.@harperfast/redirector.redirects': 'tucked' });
		expect(parsed.rootNavigation).toEqual({ logs: 'hidden' });
		expect(parseStudioConfiguration({ navigation: {}, pages: [] })).not.toHaveProperty('rootNavigation');
	});

	it.each([['a list', ['logs']], ['null', null], ['a string', 'hidden']])(
		'marks root placements it was sent as %s unreadable, rather than as never sent',
		(_case, rootNavigation) => {
			const parsed = parseStudioConfiguration({ navigation: { logs: 'hidden' }, rootNavigation, pages: [] });
			expect(parsed.rootNavigationUnreadable).toBe(true);
			expect(parsed).not.toHaveProperty('rootNavigation');
		},
	);

	it('marks nothing unreadable when root placements are not sent', () => {
		expect(parseStudioConfiguration({ navigation: {}, pages: [] })).not.toHaveProperty('rootNavigationUnreadable');
	});

	it('marks root placements unreadable when one entry is a state Studio does not know, keeping the rest', () => {
		const parsed = parseStudioConfiguration({
			navigation: { logs: 'pinned', status: 'tucked' },
			rootNavigation: { logs: 'pinned', status: 'tucked' },
			pages: [],
		});
		expect(parsed.rootNavigationUnreadable).toBe(true);
		expect(parsed.rootNavigation).toEqual({ status: 'tucked' });
		expect(parsed.navigation).toEqual({ status: 'tucked' });
	});

	it("reads Harper's navigation as the root config's when it sends nothing else, unreadable entry and all", () => {
		expect(parseStudioConfiguration({ navigation: { logs: 'pinned' }, pages: [] }).rootNavigationUnreadable)
			.toBe(true);
		expect(parseStudioConfiguration({ navigation: 'hidden', pages: [] }).rootNavigationUnreadable).toBe(true);
	});

	it("ignores an unreadable merged entry once the root config's own placements are readable", () => {
		const parsed = parseStudioConfiguration({
			navigation: { 'shop.@harperfast/redirector.redirects': 'pinned' },
			rootNavigation: { logs: 'hidden' },
			pages: [],
		});
		expect(parsed).not.toHaveProperty('rootNavigationUnreadable');
	});

	it('names each use of one plugin by its app, and leaves names that do not clash alone', () => {
		const names = parseStudioConfiguration({
			pages: [
				page({ component: 'shop.@harperfast/redirector', application: 'shop' }),
				page({ component: 'blog.@harperfast/redirector', application: 'blog' }),
				page({ component: 'blog.@harperfast/redirector', application: 'blog', id: 'rules', placement: 'config' }),
				page({ component: 'docs', application: 'docs', id: 'search', name: 'Search' }),
			],
		}).pages.map((parsed) => parsed.name);
		expect(names).toEqual(['Redirects (shop)', 'Redirects (blog)', 'Redirects', 'Search']);
	});

	it("moves a generated name off one a page was given itself, leaving the page's own name alone", () => {
		const names = parseStudioConfiguration({
			pages: [
				page({ component: 'shop.@harperfast/redirector', application: 'shop' }),
				page({ component: 'blog.@harperfast/redirector', application: 'blog' }),
				page({ component: 'tools', application: 'tools', id: 'other', name: 'Redirects (shop)' }),
			],
		}).pages.map((parsed) => parsed.name);
		expect(names).toEqual(['Redirects (shop.@harperfast/redirector)', 'Redirects (blog)', 'Redirects (shop)']);
	});

	it('keeps naming until each label is unused, ending at the key', () => {
		const names = parseStudioConfiguration({
			pages: [
				page({ component: 'shop.plugin', application: 'shop', name: 'Settings', id: 'settings' }),
				page({ component: 'shop.other', application: 'shop', name: 'Settings', id: 'settings' }),
				page({ component: 'tools', application: 'tools', name: 'Settings (shop.plugin)', id: 'x' }),
				page({ component: 'docs', application: 'docs', name: 'Search', id: 'a' }),
				page({ component: 'docs', application: 'docs', name: 'Search', id: 'b' }),
			],
		}).pages.map((parsed) => parsed.name);
		expect(names).toEqual([
			'Settings (shop.plugin.settings)',
			'Settings (shop.other)',
			'Settings (shop.plugin)',
			'Search (docs.a)',
			'Search (docs.b)',
		]);
	});

	it('names pages by component when one app holds both, and by component when Harper sends no application', () => {
		const names = parseStudioConfiguration({
			pages: [
				page({ component: 'shop.@harperfast/redirector', application: 'shop', name: 'Settings' }),
				page({ component: 'shop.@harperfast/prerender', application: 'shop', name: 'Settings' }),
				page({ component: 'harper-a', id: 'x' }),
				page({ component: 'harper-b', id: 'x' }),
			],
		}).pages.map((parsed) => parsed.name);
		expect(names).toEqual([
			'Settings (shop.@harperfast/redirector)',
			'Settings (shop.@harperfast/prerender)',
			'Redirects (harper-a)',
			'Redirects (harper-b)',
		]);
	});

	it("answers a body that isn't an object with nothing, and with the root config's settings unknown", () => {
		// Read as "nothing set", setup would start by itself and write its preset over the cluster's own settings.
		for (const body of ['<!doctype html>', null, [], 42]) {
			expect(parseStudioConfiguration(body)).toEqual({ navigation: {}, rootNavigationUnreadable: true, pages: [] });
		}
	});

	it('answers an unusable list of pages with no pages', () => {
		expect(parseStudioConfiguration({ pages: 'nope' })).toEqual({ navigation: {}, landing: undefined, pages: [] });
	});

	it('reads every prototype demo page without a placeholder', () => {
		const pages = DEMO_EXTENSIONS.flatMap((manifest) =>
			manifest.pages.map((demo) => ({ ...demo, component: manifest.component }))
		);
		const parsed = parseStudioConfiguration({ pages }).pages;
		expect(parsed).toHaveLength(pages.length);
		const serialized = JSON.stringify(parsed);
		expect(serialized).not.toContain('unsupported');
		expect(serialized).not.toContain('unreadable');
		expect(parsed.map((demo) => demo.content.kind === 'sections' && demo.content.sections.length)).toEqual(
			pages.map((demo) => demo.content.kind === 'sections' && demo.content.sections.length),
		);
	});
});

describe('page content', () => {
	it('keeps a page that asks to draw itself as a placeholder, carrying nothing it asked for', () => {
		const { pages } = parseStudioConfiguration({
			pages: [
				page({ id: 'framed', content: { kind: 'frame', path: '/cache-insights/' } }),
				page({ id: 'inline', content: { kind: 'frame', srcdoc: '<script>alert(1)</script>' } }),
			],
		});
		expect(pages.map((candidate) => candidate.content)).toEqual([
			{ kind: 'unsupported', cause: 'newer-studio', reason: expect.stringContaining('"frame"') },
			{ kind: 'unsupported', cause: 'newer-studio', reason: expect.stringContaining('"frame"') },
		]);
		const serialized = JSON.stringify(pages);
		expect(serialized).not.toContain('/cache-insights/');
		expect(serialized).not.toContain('<script>');
	});

	it.each([
		['missing', undefined],
		['not a map', 'sections'],
		['a list', [{ type: 'text', body: 'Hello' }]],
		['without a kind', { sections: [{ type: 'text', body: 'Hello' }] }],
		['with a kind that is not a name', { kind: { nested: true }, sections: [] }],
		['with sections that are not a list', { kind: 'sections', sections: { type: 'text', body: 'Hello' } }],
		['with no sections', { kind: 'sections', sections: [] }],
	])('keeps a page whose content is %s, saying it could not be read', (_label, content) => {
		const parsed = parsePage({ content });
		expect(parsed.key).toBe('harper-redirects.redirects');
		expect(parsed.content).toEqual({ kind: 'unsupported', cause: 'unreadable', reason: expect.any(String) });
	});

	it('draws content with no requires, or with an empty one, as the baseline', () => {
		expect(parseContent({ kind: 'sections', sections: [{ type: 'text', body: 'Hi' }] }).kind).toBe('sections');
		expect(parseContent({ kind: 'sections', requires: [], sections: [{ type: 'text', body: 'Hi' }] }).kind)
			.toBe('sections');
	});

	it('shows a placeholder naming the capability content requires that this Studio lacks', () => {
		const content = { kind: 'sections', requires: ['charts'], sections: [{ type: 'text', body: 'Hi' }] };
		expect(parseContent(content)).toEqual({
			kind: 'unsupported',
			cause: 'newer-studio',
			reason: 'It requires "charts", which this version of Studio doesn\'t have.',
		});
	});

	it('draws content whose requires this Studio supports', () => {
		const content = { kind: 'sections', requires: ['charts'], sections: [{ type: 'text', body: 'Hi' }] };
		expect(parseContent(content, new Set(['charts'])).kind).toBe('sections');
		expect(parseContent({ ...content, requires: ['charts', 'maps'] }, new Set(['charts']))).toMatchObject({
			kind: 'unsupported',
			reason: expect.stringContaining('"maps"'),
		});
	});

	it('checks requires before the kind, so a newer kind says what it needs', () => {
		expect(parseContent({ kind: 'dashboard', requires: ['dashboards'] })).toMatchObject({
			reason: expect.stringContaining('"dashboards"'),
		});
	});

	it.each([['a string', 'charts'], ['a list with a non-name', ['charts', 2]], ['null', null]])(
		'treats requires that is %s as unreadable rather than as no requirement',
		(_label, requires) => {
			const content = { kind: 'sections', requires, sections: [{ type: 'text', body: 'Hi' }] };
			expect(parseContent(content)).toEqual({
				kind: 'unsupported',
				cause: 'unreadable',
				reason: "Its requires isn't a list of capability names.",
			});
		},
	);

	it('describes, rather than repeats, a capability that is not a name', () => {
		const content = { kind: 'sections', requires: ['<b>bold</b>'], sections: [{ type: 'text', body: 'Hi' }] };
		const parsed = parseContent(content);
		expect(parsed.kind === 'unsupported' && parsed.reason).toBe(
			"It requires a capability, which this version of Studio doesn't have.",
		);
	});
});

describe('sections', () => {
	it('keeps an unknown section type as a placeholder in its place, with its title', () => {
		const sections = parseSections([
			{ type: 'text', body: 'Before' },
			{ type: 'heatmap', title: 'Traffic', cells: [] },
			{ type: 'text', body: 'After' },
		]);
		expect(sections.map((section) => section.type)).toEqual(['text', 'unsupported', 'text']);
		expect(sections[1]).toEqual({
			type: 'unsupported',
			title: 'Traffic',
			cause: 'newer-studio',
			reason: 'Its type "heatmap" isn\'t one this version of Studio knows.',
		});
	});

	it('keeps a section that requires a capability this Studio lacks as a placeholder', () => {
		expect(parseSection({ type: 'text', title: 'Notes', body: 'Hi', requires: ['footnotes'] })).toEqual({
			type: 'unsupported',
			title: 'Notes',
			cause: 'newer-studio',
			reason: expect.stringContaining('"footnotes"'),
		});
		expect(parseSections([{ type: 'text', body: 'Hi', requires: ['footnotes'] }], new Set(['footnotes']))[0].type)
			.toBe('text');
	});

	it.each([
		['not a map', null],
		['without a type', { title: 'Untyped', body: 'Hi' }],
		['text without a body', { type: 'text', body: '  ' }],
		['stats without labelled items', { type: 'stats', items: [{ value: { kind: 'static', value: '1' } }] }],
		['stats whose items are not a list', { type: 'stats', items: 'many' }],
		['a table with no readable columns', table({ columns: [{ attribute: 'source' }] })],
		['a table without a table name', table({ table: undefined })],
		['a table with an empty database name', table({ database: '' })],
		['a table whose primaryKey is not a name', table({ primaryKey: 7 })],
		['a form without a recordId', form({ recordId: undefined })],
		['a form with no fields', form({ fields: [] })],
		['a form whose primaryKey is empty', form({ primaryKey: '' })],
		['actions with no usable action', { type: 'actions', actions: [{ label: 'REST', request: { rest: {} } }] }],
		['actions whose actions are not a list', { type: 'actions', actions: 'refresh' }],
	])('keeps %s as an unreadable placeholder', (_label, section) => {
		expect(parseSection(section)).toMatchObject({ type: 'unsupported', cause: 'unreadable' });
	});
});

describe('stats', () => {
	const stats = (items: unknown[]) => {
		const section = parseSection({ type: 'stats', items });
		if (section.type !== 'stats') {
			throw new Error(`expected stats, got ${section.type}`);
		}
		return section.items;
	};

	it('keeps an item whose value kind is unknown, with its label and a placeholder value', () => {
		expect(stats([{ label: 'P95', icon: 'timer', value: { kind: 'percentile', of: 'latency' } }])).toEqual([{
			label: 'P95',
			icon: 'timer',
			value: {
				kind: 'unsupported',
				cause: 'newer-studio',
				reason: 'Its value kind "percentile" isn\'t one this version of Studio knows.',
			},
		}]);
	});

	it.each<[string, unknown]>([
		['missing', undefined],
		['a static that is not text', { kind: 'static', value: 42 }],
		['a count without a table', { kind: 'count', database: 'redirects' }],
		['a count whose where is not a map', { kind: 'count', database: 'redirects', table: 'Rule', where: ['x'] }],
	])('shows a placeholder for a value that is %s instead of guessing', (_label, value) => {
		const [item] = stats([{ label: 'Active', value }]);
		expect(item).toMatchObject({ label: 'Active', value: { kind: 'unsupported', cause: 'unreadable' } });
	});

	it('drops only the items without a label', () => {
		const items: StatsSection['items'] = stats([
			{ value: { kind: 'static', value: '1' } },
			{ label: 'Rules', value: { kind: 'count', database: 'redirects', table: 'Rule', where: { on: true } } },
		]);
		expect(items).toEqual([{
			label: 'Rules',
			value: { kind: 'count', database: 'redirects', table: 'Rule', where: { on: true } },
		}]);
	});
});

describe('fields', () => {
	const tableWith = (fields: unknown): TableSection => {
		const section = parseSection(table({ fields }));
		if (section.type !== 'table' || section.source) {
			throw new Error(`expected a table, got ${section.type}`);
		}
		return section;
	};

	it('keeps an editable table whose every field it can draw', () => {
		const section = tableWith([{
			attribute: 'status',
			label: 'Status',
			input: 'select',
			required: true,
			options: [{ value: 301, label: 'Moved' }],
		}]);
		expect(section.editingUnsupported).toBeUndefined();
		expect(section.fields).toEqual([expect.objectContaining({
			attribute: 'status',
			required: true,
			options: [{ value: 301, label: 'Moved' }],
		})]);
	});

	it('makes a table read-only, saying why, when a field uses an input this Studio lacks', () => {
		const section = tableWith([
			{ attribute: 'source', label: 'From', input: 'text' },
			{ attribute: 'colour', label: 'Colour', input: 'color' },
		]);
		expect(section.fields).toBeUndefined();
		expect(section.columns).toEqual([{ attribute: 'source', label: 'From', format: undefined }]);
		expect(section.editingUnsupported).toEqual({
			cause: 'newer-studio',
			reason: 'Its field "colour" uses the input "color", which this version of Studio doesn\'t know.',
		});
	});

	it.each<[string, unknown]>([
		['fields that are not a list', { attribute: 'source', label: 'From', input: 'text' }],
		['a field that is not a map', ['source']],
		['a field without an attribute', [{ label: 'From', input: 'text' }]],
		['a field without a label', [{ attribute: 'source', input: 'text' }]],
		['a field without an input', [{ attribute: 'source', label: 'From' }]],
		['a required that is not true or false', [{ attribute: 'source', label: 'From', input: 'text', required: 'yes' }]],
		['options that are not a list', [{ attribute: 'code', label: 'Code', input: 'select', options: '301' }]],
		['an unreadable option', [{ attribute: 'code', label: 'Code', input: 'select', options: [{ value: true }] }]],
		// Radix's SelectItem throws on an empty-string value, which would break the whole editor.
		['an option whose value is empty', [{
			attribute: 'code',
			label: 'Code',
			input: 'select',
			options: [{ value: '', label: 'None' }],
		}]],
	])('makes a table read-only for %s', (_label, fields) => {
		const section = tableWith(fields);
		expect(section.fields).toBeUndefined();
		expect(section.editingUnsupported).toMatchObject({ cause: 'unreadable' });
	});

	it('makes a whole form a placeholder when any field is one it cannot draw', () => {
		expect(parseSection(form({ fields: [{ attribute: 'ttl', label: 'TTL', input: 'duration' }] }))).toEqual({
			type: 'unsupported',
			title: 'Settings',
			cause: 'newer-studio',
			reason: 'Its field "ttl" uses the input "duration", which this version of Studio doesn\'t know.',
		});
		expect(parseSection(form({ fields: [{ attribute: 'ttl', label: 'TTL', input: 'number', options: 3 }] })))
			.toMatchObject({ type: 'unsupported', cause: 'unreadable' });
	});

	it('draws a column whose format it does not know as plain text', () => {
		const section = parseSection(table({ columns: [{ attribute: 'when', label: 'When', format: 'relative-time' }] }));
		expect(section.type === 'table' && section.columns).toEqual([{ attribute: 'when', label: 'When' }]);
	});
});

describe('actions', () => {
	const actionsOf = (actions: unknown[]) => {
		const section = parseSection({ type: 'actions', actions });
		if (section.type !== 'actions') {
			throw new Error(`expected actions, got ${section.type}`);
		}
		return section.actions as ExtensionAction[];
	};

	it('keeps only action requests that are operations', () => {
		const actions = actionsOf([
			{ label: 'Operation', request: { operation: 'prerender_refresh' } },
			{ label: 'REST', request: { rest: { method: 'POST', path: '/Prerender/refresh' } } },
			{ label: 'Unnamed', request: { operation: 42 } },
			{ request: { operation: 'prerender_refresh' } },
		]);
		expect(actions.map((action) => action.label)).toEqual(['Operation']);
	});

	it('keeps an action carrying keys it does not know', () => {
		const [action] = actionsOf([{
			label: 'Refresh',
			request: { operation: 'prerender_refresh' },
			progress: { show: 'toast' },
			effect: 'refetch',
		}]);
		expect(action).toMatchObject({ label: 'Refresh', request: { operation: 'prerender_refresh' } });
		expect(action.unsupported).toBeUndefined();
	});

	it('keeps two actions with one label, as Studio always has', () => {
		expect(parseSection({
			type: 'actions',
			actions: [
				{ label: 'Refresh', request: { operation: 'prerender_refresh' } },
				{ label: 'Refresh', request: { operation: 'prerender_purge' } },
			],
		})).toMatchObject({ type: 'actions', actions: [{ label: 'Refresh' }, { label: 'Refresh' }] });
	});

	it('marks an action that requires a capability this Studio lacks, keeping it in place', () => {
		const actions = actionsOf([
			{ label: 'Export', request: { operation: 'export_rules' }, requires: ['downloads'] },
			{ label: 'Refresh', request: { operation: 'prerender_refresh' } },
		]);
		expect(actions.map((action) => action.label)).toEqual(['Export', 'Refresh']);
		expect(actions[0].unsupported).toEqual({ cause: 'newer-studio', reason: expect.stringContaining('"downloads"') });
		expect(actions[1].unsupported).toBeUndefined();
		expect(actionsOf([{ label: 'Export', request: { operation: 'x' }, requires: 'downloads' }])[0].unsupported)
			.toMatchObject({ cause: 'unreadable' });
	});

	it('still asks for confirmation when it cannot read the one the action asked for', () => {
		const [unreadable, absent, written] = actionsOf([
			{ label: 'Purge', request: { operation: 'purge' }, confirm: { title: 'Purge?', body: 'All of it' } },
			{ label: 'Refresh', request: { operation: 'refresh' } },
			{ label: 'Flush', request: { operation: 'flush' }, confirm: 'Flush the cache?' },
		]);
		expect(unreadable.confirm).toEqual(expect.any(String));
		expect(absent.confirm).toBeUndefined();
		expect(written.confirm).toBe('Flush the cache?');
	});
});

describe('link', () => {
	const linkSection = (overrides: Record<string, unknown> = {}) => ({
		type: 'link',
		title: 'Raw data',
		label: 'Open the Rule table',
		link: { page: 'databases', database: 'redirects', table: 'Rule' },
		...overrides,
	});
	const actionLink = (action: Record<string, unknown>) => {
		const section = parseSection({ type: 'actions', requires: ['link'], actions: [{ label: 'Open', ...action }] });
		return section.type === 'actions' ? section.actions[0] : section;
	};
	const columnOf = (column: Record<string, unknown>) => {
		const section = parseSection(table({ columns: [{ attribute: 'owner', label: 'Owner', ...column }] }));
		return section.type === 'table' ? section.columns[0] : section;
	};

	it('is a capability this Studio has, and a section requiring it is a placeholder on one without it', () => {
		const [drawn] = parseSections([linkSection({ requires: ['link'] })]);
		expect(drawn).toMatchObject({ type: 'link', label: 'Open the Rule table' });
		const older = new Set([...STUDIO_CAPABILITIES].filter((name) => name !== 'link'));
		expect(parseSections([linkSection({ requires: ['link'] })], older)).toEqual([{
			type: 'unsupported',
			title: 'Raw data',
			cause: 'newer-studio',
			reason: 'It requires "link", which this version of Studio doesn\'t have.',
		}]);
	});

	it.each<[unknown, StudioLink]>([
		[{ page: 'databases' }, { page: 'databases' }],
		[{ page: 'databases', database: 'a/b' }, { page: 'databases', database: 'a/b' }],
		[{ page: 'databases', database: '..b', table: 'données 🎁' }, {
			page: 'databases',
			database: '..b',
			table: 'données 🎁',
		}],
		[{ page: 'databases', database: 'shop', table: '100% #1?' }, {
			page: 'databases',
			database: 'shop',
			table: '100% #1?',
		}],
		[{ page: 'logs' }, { page: 'logs' }],
		[{ page: 'roles' }, { page: 'roles' }],
		[{ page: 'secrets' }, { page: 'secrets' }],
		// Kept working when a newer Studio reads more from it.
		[{ page: 'logs', level: 'error', url: 'https://example.com' }, { page: 'logs' }],
		[{ page: 'secrets', missing: ['API_KEY'] }, { page: 'secrets' }],
	])('reads %o in a section, an action and a column', (link, parsed) => {
		expect(parseSection(linkSection({ link }))).toMatchObject({ type: 'link', link: parsed });
		expect(parseSection(linkSection({ link }))).toHaveProperty('link', parsed);
		expect(actionLink({ link })).toEqual({ label: 'Open', icon: undefined, link: parsed });
		expect(columnOf({ format: 'link', link })).toEqual({
			attribute: 'owner',
			label: 'Owner',
			format: 'link',
			link: parsed,
		});
	});

	const NO_PAGE = "Its link isn't a map naming one of Studio's pages.";
	const BAD_NAME = "Its link has a database or table name Studio can't read.";
	it.each<[unknown, UnsupportedNotice['cause'], string]>([
		[undefined, 'unreadable', NO_PAGE],
		[null, 'unreadable', NO_PAGE],
		['logs', 'unreadable', NO_PAGE],
		['https://example.com', 'unreadable', NO_PAGE],
		[['logs'], 'unreadable', NO_PAGE],
		[{}, 'unreadable', "Its link doesn't name a page."],
		[{ url: 'https://example.com' }, 'unreadable', "Its link doesn't name a page."],
		[{ page: 'https://example.com' }, 'unreadable', "Its link's page can't be read."],
		[{ page: 'javascript:alert(1)' }, 'unreadable', "Its link's page can't be read."],
		[{ page: '../config/users' }, 'unreadable', "Its link's page can't be read."],
		[{ page: ['logs'] }, 'unreadable', "Its link's page can't be read."],
		[{ page: 'billing' }, 'newer-studio', 'Its link\'s page "billing" isn\'t one this version of Studio knows.'],
		[
			{ page: 'constructor' },
			'newer-studio',
			'Its link\'s page "constructor" isn\'t one this version of Studio knows.',
		],
		[{ page: 'databases', table: 'Rule' }, 'unreadable', "Its link names a table but not the table's database."],
		[{ page: 'databases', database: 42 }, 'unreadable', BAD_NAME],
		[{ page: 'databases', database: null }, 'unreadable', BAD_NAME],
		[{ page: 'databases', database: '' }, 'unreadable', BAD_NAME],
		[{ page: 'databases', database: '..', table: 'Rule' }, 'unreadable', BAD_NAME],
		[{ page: 'databases', database: 'shop', table: '.' }, 'unreadable', BAD_NAME],
		[{ page: 'databases', database: 'shop', table: { name: 'Rule' } }, 'unreadable', BAD_NAME],
		[{ page: 'databases', database: 'shop', table: 'x'.repeat(251) }, 'unreadable', BAD_NAME],
		// Half a surrogate pair, which would throw as the link is drawn.
		[{ page: 'databases', database: 'shop', table: 'Rule\ud800' }, 'unreadable', BAD_NAME],
	])('says why it cannot read %o, in place of the link', (link, cause, reason) => {
		expect(parseSection(linkSection({ link }))).toEqual({ type: 'unsupported', title: 'Raw data', cause, reason });
		if (link !== undefined) {
			expect(actionLink({ link })).toMatchObject({ label: 'Open', link: { page: 'unsupported', cause, reason } });
		}
		expect(columnOf({ format: 'link', link })).toMatchObject({
			attribute: 'owner',
			link: { page: 'unsupported', cause, reason },
		});
	});

	it('needs a label for its button', () => {
		expect(parseSection(linkSection({ label: undefined }))).toMatchObject({
			type: 'unsupported',
			reason: 'It has no label.',
		});
	});

	it('refuses an action with both a request and a link, since an older Studio would send the request', () => {
		const action = { request: { operation: 'purge' }, link: { page: 'logs' } };
		const refused = actionLink(action);
		expect(refused).toMatchObject({
			link: {
				page: 'unsupported',
				cause: 'unreadable',
				reason: 'It has both a request and a link, and can have only one.',
			},
		});
		expect(refused).not.toHaveProperty('request');
		// A link that can't be read doesn't leave the request to run in its place.
		expect(actionLink({ ...action, link: 'logs' })).not.toHaveProperty('request');
		expect(actionLink({ ...action, link: null })).not.toHaveProperty('request');
	});

	it('refuses a linking action whose section and content leave out link, since an older Studio would drop it', () => {
		const action = { label: 'Open', link: { page: 'logs' } };
		const refused = {
			page: 'unsupported',
			cause: 'unreadable',
			reason: expect.stringContaining("doesn't require link"),
		};
		const linkOf = (section: ExtensionSection) => section.type === 'actions' ? section.actions[0].link : section;
		expect(linkOf(parseSection({ type: 'actions', actions: [action] }))).toEqual(refused);
		expect(linkOf(parseSection({ type: 'actions', actions: [{ ...action, requires: ['link'] }] }))).toEqual(refused);
		expect(parseContent({ kind: 'sections', requires: ['link'], sections: [{ type: 'actions', actions: [action] }] }))
			.toMatchObject({ sections: [{ actions: [{ label: 'Open', link: { page: 'logs' } }] }] });
	});

	it('says what this Studio lacks before what an action links to', () => {
		expect(actionLink({ link: 'logs', requires: ['link', 'streams'] })).toMatchObject({
			link: { page: 'unsupported', cause: 'newer-studio', reason: expect.stringContaining('"streams"') },
		});
	});

	it('gives a column a link only with the format that draws one', () => {
		expect(columnOf({ format: 'code', link: { page: 'roles' } })).toEqual({
			attribute: 'owner',
			label: 'Owner',
			format: 'code',
		});
	});
});

describe('access', () => {
	const accessOf = (access: unknown) => parsePage(access === undefined ? {} : { access }).access;

	it('leaves an absent access as no requirement', () => {
		expect(accessOf(undefined)).toBeUndefined();
	});

	it('reads a well-formed access', () => {
		expect(accessOf({
			role: 'structure_user',
			tables: [{ database: 'redirects', table: 'Rule', actions: ['read', 'update'] }],
			operations: ['redirect_import'],
		})).toEqual({
			role: 'structure_user',
			tables: [{ database: 'redirects', table: 'Rule', actions: ['read', 'update'] }],
			operations: ['redirect_import'],
		});
	});

	it.each<[string, unknown, string[]]>([
		['not a map', 'super_user', ['access']],
		['null', null, ['access']],
		['an unknown key', { tables: [], secrets: ['vault'] }, ['access.secrets']],
		['an unknown key that is not a name', { 'two words': true }, ['a key in access']],
		['a misspelt role', { role: 'superuser' }, ['access.role']],
		['tables that are not a list', { tables: { database: 'redirects', table: 'Rule', actions: ['read'] } }, [
			'access.tables',
		]],
		['a grant that is not a map', { tables: ['redirects.Rule'] }, ['access.tables[0]']],
		['a grant without a database', { tables: [{ table: 'Rule', actions: ['read'] }] }, ['access.tables[0].database']],
		['a grant with a numeric table', { tables: [{ database: 'redirects', table: 7, actions: ['read'] }] }, [
			'access.tables[0].table',
		]],
		['a grant with an unknown action', { tables: [{ database: 'redirects', table: 'Rule', actions: ['write'] }] }, [
			'access.tables[0].actions',
		]],
		['a grant with no actions', { tables: [{ database: 'redirects', table: 'Rule', actions: [] }] }, [
			'access.tables[0].actions',
		]],
		['a grant with an unknown key', {
			tables: [{ database: 'redirects', table: 'Rule', actions: ['read'], attributes: ['source'] }],
		}, ['access.tables[0].attributes']],
		['operations that are not a list', { operations: 'restart_service' }, ['access.operations']],
		['an operation that is not text', { operations: ['restart_service', 7] }, ['access.operations']],
	])('marks access that is %s as unreadable, keeping none of it', (_label, access, unreadable) => {
		expect(accessOf(access)).toEqual({ unreadable });
	});

	it('names every part it could not read', () => {
		expect(accessOf({ role: 'admin', secrets: 1, tables: [{ database: 'd', table: 't', actions: ['read'] }, 3] }))
			.toEqual({ unreadable: ['access.secrets', 'access.role', 'access.tables[1]'] });
	});
});

describe('operation-data', () => {
	const summary = { kind: 'operation', operation: 'client_summary', path: 'connections.live' };
	const builds = (overrides: Record<string, unknown> = {}) => ({
		type: 'table',
		title: 'Builds',
		source: { operation: 'client_summary', args: { days: 7 }, path: 'builds' },
		columns: [{ attribute: 'build', label: 'Build' }],
		...overrides,
	});
	const statValue = (value: unknown) => {
		const [section] = parseSections([{ type: 'stats', items: [{ label: 'Live', value }] }]);
		if (section.type !== 'stats') {
			throw new Error(`expected stats, got ${section.type}`);
		}
		return section.items[0].value;
	};

	it('is a capability this Studio has, so content and sections requiring it draw', () => {
		expect(STUDIO_CAPABILITIES.has('operation-data')).toBe(true);
		expect(parseContent({
			kind: 'sections',
			requires: ['operation-data'],
			sections: [{ type: 'stats', requires: ['operation-data'], items: [{ label: 'Live', value: summary }] }],
		})).toMatchObject({ kind: 'sections', sections: [{ type: 'stats' }] });
	});

	it('shows a section requiring it as a placeholder on a Studio without it', () => {
		expect(parseSections([builds({ requires: ['operation-data'] })], new Set())).toEqual([{
			type: 'unsupported',
			title: 'Builds',
			cause: 'newer-studio',
			reason: 'It requires "operation-data", which this version of Studio doesn\'t have.',
		}]);
	});

	it('reads a stat from an operation, with its args and the path to its value', () => {
		expect(statValue({ ...summary, args: { region: 'us-east' }, label: 'ignored' })).toEqual({
			kind: 'operation',
			operation: 'client_summary',
			args: { region: 'us-east' },
			path: 'connections.live',
		});
	});

	it.each<[string, unknown]>([
		['no operation', { kind: 'operation', path: 'live' }],
		['an operation that is not text', { kind: 'operation', operation: 7, path: 'live' }],
		['no path, which a stat needs to show one value', { kind: 'operation', operation: 'client_summary' }],
		['args that are not a map', { ...summary, args: ['us-east'] }],
		['args that set the operation', { ...summary, args: { operation: 'drop_table' } }],
		['an empty key in its path', { ...summary, path: 'connections..live' }],
		['a path starting with a dot', { ...summary, path: '.live' }],
		['a path that is not text', { ...summary, path: ['connections', 'live'] }],
	])('shows a placeholder for an operation stat with %s', (_label, value) => {
		expect(statValue(value)).toMatchObject({ kind: 'unsupported', cause: 'unreadable' });
	});

	it('reads a table from an operation in place of a database and table', () => {
		expect(parseSection(builds({ description: 'Seen this week' }))).toEqual({
			type: 'table',
			title: 'Builds',
			description: 'Seen this week',
			source: { operation: 'client_summary', args: { days: 7 }, path: 'builds' },
			columns: [{ attribute: 'build', label: 'Build', format: undefined }],
		});
		expect(parseSection(builds({ source: { operation: 'client_builds' } })))
			.toMatchObject({ source: { operation: 'client_builds' } });
	});

	it.each<[string, Record<string, unknown>, string]>([
		['a source that is not a map', { source: 'client_summary' }, "Its source isn't a map."],
		['a table as well as a source', { database: 'clients', table: 'Build' }, 'It names both a source and a table'],
		['a primary key as well as a source', { primaryKey: 'build' }, 'It names both a source and a table'],
		['fields, which Studio would never save', {
			fields: [{ attribute: 'build', label: 'Build', input: 'text' }],
		}, 'takes no fields'],
		['a source naming no operation', { source: { path: 'builds' } }, 'names no operation'],
		['no columns it can read', { columns: [{ label: 'Build' }] }, 'no columns'],
	])('makes a table with %s a placeholder', (_label, overrides, reason) => {
		expect(parseSection(builds(overrides))).toMatchObject({
			type: 'unsupported',
			title: 'Builds',
			cause: 'unreadable',
			reason: expect.stringContaining(reason),
		});
	});

	it('keeps a refresh within its bounds, on stats and on either kind of table', () => {
		const requires = ['operation-data'];
		const refreshOf = (refreshSeconds: unknown) =>
			parseSections([
				{ type: 'stats', requires, refreshSeconds, items: [{ label: 'Live', value: summary }] },
				builds({ requires, refreshSeconds }),
				table({ requires, refreshSeconds }),
			]).map((section) =>
				section.type === 'unsupported'
					? section.reason
					: 'refreshSeconds' in section
					? section.refreshSeconds
					: undefined
			);
		expect(refreshOf(30)).toEqual([30, 30, 30]);
		expect(refreshOf(1)).toEqual([REFRESH_MIN_SECONDS, REFRESH_MIN_SECONDS, REFRESH_MIN_SECONDS]);
		expect(refreshOf(1e9)).toEqual([REFRESH_MAX_SECONDS, REFRESH_MAX_SECONDS, REFRESH_MAX_SECONDS]);
		expect(refreshOf(undefined)).toEqual([undefined, undefined, undefined]);
	});

	it.each<[string, unknown]>([['text', '30'], ['zero', 0], ['a negative number', -30], ['a map', { seconds: 30 }]])(
		'makes a section whose refreshSeconds is %s a placeholder, rather than reading it once and looking live',
		(_label, refreshSeconds) => {
			const requires = ['operation-data'];
			expect(parseSections([
				{ type: 'stats', requires, refreshSeconds, items: [{ label: 'Live', value: summary }] },
				builds({ requires, refreshSeconds }),
				table({ requires, refreshSeconds }),
			])).toEqual([0, 1, 2].map(() =>
				expect.objectContaining({
					type: 'unsupported',
					cause: 'unreadable',
					reason: "Its refreshSeconds isn't a number of seconds.",
				})
			));
		},
	);

	it('refuses refreshSeconds unless operation-data is required, since an older Studio would read once and look live', () => {
		const sections = [
			{ type: 'stats', refreshSeconds: 30, items: [{ label: 'Live', value: summary }] },
			builds({ refreshSeconds: 30 }),
			table({ refreshSeconds: 30, requires: [] }),
		];
		expect(parseSections(sections)).toEqual([0, 1, 2].map(() =>
			expect.objectContaining({
				type: 'unsupported',
				cause: 'unreadable',
				reason:
					"It has refreshSeconds but doesn't require operation-data, so an older Studio would read it once and look live.",
			})
		));
		// The content's requires covers its sections.
		const content = parseContent({ kind: 'sections', requires: ['operation-data'], sections });
		expect(content.kind === 'sections' && content.sections.map((section) => section.type)).toEqual([
			'stats',
			'table',
			'table',
		]);
	});

	it('keeps two stats with one label, as Studio always has', () => {
		expect(parseSection({
			type: 'stats',
			items: [{ label: 'Live', value: summary }, { label: 'Live', value: { kind: 'static', value: '1' } }],
		})).toMatchObject({ type: 'stats', items: [{ label: 'Live' }, { label: 'Live' }] });
	});
});

describe('access.reads', () => {
	it('reads the operations sections may send unasked, apart from the actions', () => {
		const { access } = parsePage({
			access: {
				operations: ['client_purge'],
				reads: ['client_summary'],
				optional: { reads: ['client_audit'], operations: ['client_reset'] },
			},
		});
		expect(access).toEqual({
			role: undefined,
			tables: undefined,
			operations: ['client_purge'],
			reads: ['client_summary'],
			optional: { tables: undefined, operations: ['client_reset'], reads: ['client_audit'] },
		});
	});

	it.each([
		['reads', { reads: ['describe_all'] }],
		['optional reads', { optional: { reads: ['search_by_value'] } }],
	])("refuses Harper's own operations in %s, denying the page", (_label, raw) => {
		expect(parsePage({ access: raw }).access).toEqual({
			refused: [Object.values(raw)[0] instanceof Array ? 'describe_all' : 'search_by_value'],
		});
	});

	it('ignores a key under optional it does not know, so a page using a newer grant still opens', () => {
		expect(
			parsePage({
				access: { reads: ['client_summary'], optional: { reads: ['client_audit'], streams: ['client_feed'] } },
			}).access,
		).toEqual({
			role: undefined,
			tables: undefined,
			operations: undefined,
			reads: ['client_summary'],
			optional: { tables: undefined, operations: undefined, reads: ['client_audit'] },
		});
		// Directly under access, an unknown key still closes the page: there it might have been required.
		expect(parsePage({ access: { streams: ['client_feed'] } }).access).toEqual({ unreadable: ['access.streams'] });
	});

	it.each([['reads', { reads: 'client_summary' }], ['optional reads', { optional: { reads: [1] } }]])(
		'denies the page when its %s are unreadable',
		(_label, raw) => {
			expect(parsePage({ access: raw }).access).toMatchObject({ unreadable: [expect.stringContaining('reads')] });
		},
	);
});

describe('chart', () => {
	const chart = (overrides: Record<string, unknown> = {}) => ({
		type: 'chart',
		title: 'Connections',
		source: { operation: 'client_history', args: { hours: 24 } },
		x: 'time',
		series: [{ attribute: 'live', label: 'Live' }],
		...overrides,
	});

	it('is a capability this Studio has, and a section requiring it is a placeholder on one without it', () => {
		expect(STUDIO_CAPABILITIES.has('chart')).toBe(true);
		expect(parseSections([chart({ requires: ['chart'] })])[0]).toMatchObject({ type: 'chart' });
		expect(parseSections([chart({ requires: ['chart'] })], new Set(['operation-data']))[0]).toEqual({
			type: 'unsupported',
			title: 'Connections',
			cause: 'newer-studio',
			reason: 'It requires "chart", which this version of Studio doesn\'t have.',
		});
	});

	it('reads a chart of an operation, keeping only what it draws', () => {
		expect(parseSection(chart({
			description: 'Last day',
			style: 'stacked-area',
			format: 'count',
			unit: '/s',
			refreshSeconds: 60,
			series: [{ attribute: 'ios', label: 'iOS', colour: 'red' }, { attribute: 'web', label: 'Web' }],
		}))).toEqual({
			type: 'chart',
			title: 'Connections',
			description: 'Last day',
			style: 'stacked-area',
			source: { operation: 'client_history', args: { hours: 24 } },
			x: 'time',
			series: [{ attribute: 'ios', label: 'iOS' }, { attribute: 'web', label: 'Web' }],
			format: 'count',
			unit: '/s',
			refreshSeconds: 60,
		});
	});

	it('reads a chart of a table', () => {
		expect(parseSection(chart({ source: undefined, database: 'insights', table: 'Load', primaryKey: 'hour' })))
			.toEqual({
				type: 'chart',
				title: 'Connections',
				description: undefined,
				database: 'insights',
				table: 'Load',
				primaryKey: 'hour',
				x: 'time',
				series: [{ attribute: 'live', label: 'Live' }],
			});
	});

	it.each(['number', 'count', 'percent', 'bytes', 'duration'])('keeps the %s format', (format) => {
		expect(parseSection(chart({ format }))).toMatchObject({ type: 'chart', format });
	});

	it('refreshes without requiring operation-data, since every Studio that draws a chart refreshes it', () => {
		expect(parseSection(chart({ refreshSeconds: 30, requires: ['chart'] }))).toMatchObject({
			type: 'chart',
			refreshSeconds: 30,
		});
		expect(parseSection(chart({ refreshSeconds: 1 }))).toMatchObject({
			type: 'chart',
			refreshSeconds: REFRESH_MIN_SECONDS,
		});
	});

	it('draws a format it does not know plainly, as a column does, since a chart only displays', () => {
		expect(parseSection(chart({ format: 'joules' }))).not.toHaveProperty('format');
	});

	it("waits for a newer Studio for a style it doesn't know, rather than drawing it as lines", () => {
		expect(parseSection(chart({ style: 'bar' }))).toMatchObject({
			type: 'unsupported',
			cause: 'newer-studio',
			reason: 'Its chart style "bar" isn\'t one this version of Studio knows.',
		});
	});

	it.each<[string, Record<string, unknown>, string]>([
		['a source and a table', { database: 'insights', table: 'Load' }, 'It names both a source and a table'],
		['neither a source nor a table', { source: undefined }, 'It names neither a source nor a database and table'],
		['a table without a database', { source: undefined, table: 'Load' }, "doesn't name a database and table"],
		['a source that is not a map', { source: 'client_history' }, "Its source isn't a map."],
		['a source naming no operation', { source: { args: {} } }, 'names no operation'],
		['no time attribute', { x: undefined }, "doesn't name the attribute holding each point's time"],
		['no series', { series: [] }, 'It has no series to draw.'],
		['a series without a label', { series: [{ attribute: 'live' }] }, 'needs an attribute and a label'],
		['a series that is not a map', { series: ['live'] }, 'needs an attribute and a label'],
		['more series than it draws', {
			series: Array.from(
				{ length: MAX_CHART_SERIES + 1 },
				(_, index) => ({ attribute: `a${index}`, label: `A${index}` }),
			),
		}, `Studio draws at most ${MAX_CHART_SERIES}`],
		['an unreadable refresh', { refreshSeconds: 'often' }, "Its refreshSeconds isn't a number of seconds."],
	])('makes a chart with %s a placeholder', (_label, overrides, reason) => {
		expect(parseSection(chart(overrides))).toMatchObject({
			type: 'unsupported',
			title: 'Connections',
			cause: 'unreadable',
			reason: expect.stringContaining(reason),
		});
	});
});

describe('markdown', () => {
	it('is a capability this Studio has, and keeps the body as written', () => {
		expect(STUDIO_CAPABILITIES.has('markdown')).toBe(true);
		const body = '# Setup\n\n  - indented\n\n[Docs](https://example.com)';
		expect(parseSection({ type: 'markdown', requires: ['markdown'], title: 'Guide', body })).toEqual({
			type: 'markdown',
			title: 'Guide',
			body,
		});
	});

	it.each<[string, unknown, string]>([
		['no body', undefined, 'It has no body.'],
		['a blank body', '  \n ', 'It has no body.'],
		['a body that is not text', ['# Hi'], 'It has no body.'],
		['a body too long to draw', 'x'.repeat(MAX_MARKDOWN_LENGTH + 1), 'Its body is longer than the 20,000 characters'],
	])('makes one with %s a placeholder rather than cutting it short', (_label, body, reason) => {
		expect(parseSection({ type: 'markdown', title: 'Guide', body })).toMatchObject({
			type: 'unsupported',
			title: 'Guide',
			cause: 'unreadable',
			reason: expect.stringContaining(reason),
		});
	});

	it('is a placeholder on a Studio without it', () => {
		expect(parseSections([{ type: 'markdown', requires: ['markdown'], body: 'Hi' }], new Set())[0]).toMatchObject({
			type: 'unsupported',
			cause: 'newer-studio',
		});
	});
});

describe('code', () => {
	it('is a capability this Studio has', () => {
		expect(STUDIO_CAPABILITIES.has('code')).toBe(true);
	});

	it('keeps written code, dropping the blank lines around it but not its indentation', () => {
		expect(parseSection({
			type: 'code',
			title: 'Config',
			description: 'Add this.',
			language: 'YAML',
			code: '\n\n  a:\n    b: 1\n\n',
		})).toEqual({ type: 'code', title: 'Config', description: 'Add this.', language: 'YAML', code: '  a:\n    b: 1' });
	});

	it('reads code from an operation', () => {
		expect(parseSection({ type: 'code', source: { operation: 'client_setup', args: { tls: true }, path: 'snippet' } }))
			.toEqual({
				type: 'code',
				title: undefined,
				description: undefined,
				source: { operation: 'client_setup', args: { tls: true }, path: 'snippet' },
			});
	});

	it.each<[string, Record<string, unknown>, string]>([
		['neither code nor a source', {}, 'It has no code, and no source to read it from.'],
		['blank code', { code: ' \n' }, 'It has no code'],
		['code that is not text', { code: 42 }, 'It has no code'],
		['code too long to show', { code: 'x'.repeat(MAX_CODE_LENGTH + 1) }, 'longer than the 50,000 characters'],
		['both code and a source', { code: 'x', source: { operation: 'client_setup' } }, 'It has both code and a source'],
		['a source that is not a map', { source: 'client_setup' }, "Its source isn't a map."],
		['a source naming no operation', { source: { path: 'snippet' } }, 'names no operation'],
		['a source with a bad path', { source: { operation: 'client_setup', path: 'a..b' } }, "path isn't a list of keys"],
	])('makes one with %s a placeholder', (_label, overrides, reason) => {
		expect(parseSection({ type: 'code', title: 'Snippet', ...overrides })).toMatchObject({
			type: 'unsupported',
			title: 'Snippet',
			cause: 'unreadable',
			reason: expect.stringContaining(reason),
		});
	});
});

describe('action-io', () => {
	const actionOf = (action: Record<string, unknown>) => {
		const section = parseSection({ type: 'actions', actions: [{ label: 'Purge', ...action }] });
		if (section.type !== 'actions') {
			throw new Error(`expected actions, got ${section.type}`);
		}
		return section.actions[0] as ExtensionAction;
	};
	const purge = {
		requires: ['action-io'],
		request: { operation: 'cache_purge', scope: 'tag' },
		inputs: [{ attribute: 'tag', label: 'Tag', input: 'text', required: true }],
		result: { kind: 'table', path: 'purged', columns: [{ attribute: 'url', label: 'URL' }] },
	};

	it('is a capability this Studio has, and reads inputs and a result', () => {
		expect(STUDIO_CAPABILITIES.has('action-io')).toBe(true);
		expect(actionOf(purge)).toEqual({
			label: 'Purge',
			icon: undefined,
			variant: 'default',
			confirm: undefined,
			request: { operation: 'cache_purge', scope: 'tag' },
			successMessage: undefined,
			inputs: [{
				attribute: 'tag',
				label: 'Tag',
				input: 'text',
				description: undefined,
				placeholder: undefined,
				required: true,
				options: undefined,
				defaultValue: undefined,
			}],
			result: { kind: 'table', path: 'purged', columns: [{ attribute: 'url', label: 'URL' }] },
			unsupported: undefined,
		});
	});

	it.each<[string, Record<string, unknown>, unknown]>([
		['JSON', { kind: 'json' }, { kind: 'json' }],
		['code', { kind: 'code', path: 'snippet', language: 'shell' }, {
			kind: 'code',
			path: 'snippet',
			language: 'shell',
		}],
		['a download', { kind: 'download', filename: 'rules.json' }, { kind: 'download', filename: 'rules.json' }],
		['a download without a name', { kind: 'download' }, { kind: 'download', filename: 'result.txt' }],
		['a download named with folders', { kind: 'download', filename: '../../x.sh' }, {
			kind: 'download',
			filename: 'x.sh',
		}],
	])('reads a result shown as %s', (_label, result, parsed) => {
		expect(actionOf({ ...purge, inputs: undefined, result }).result).toEqual(parsed);
	});

	it("waits for a newer Studio for a result kind it doesn't know", () => {
		expect(actionOf({ ...purge, result: { kind: 'chart' } }).unsupported).toEqual({
			cause: 'newer-studio',
			reason: 'Its result kind "chart" isn\'t one this version of Studio knows.',
		});
	});

	it('refuses inputs or a result without requiring action-io, since an older Studio would send it bare', () => {
		for (const action of [{ ...purge, requires: undefined }, { ...purge, requires: ['operation-data'] }]) {
			const parsed = actionOf(action);
			expect(parsed.unsupported).toEqual({
				cause: 'unreadable',
				reason:
					"It has inputs or a result but doesn't require action-io, so an older Studio would run it without them.",
			});
			expect(parsed).not.toHaveProperty('inputs');
		}
		expect(actionOf({ ...purge, requires: undefined, inputs: undefined }).unsupported).toMatchObject({
			cause: 'unreadable',
		});
	});

	it('reads action-io listed on the section or the content, which an older Studio also shows as a placeholder', () => {
		const action = { label: 'Purge', ...purge, requires: undefined };
		const fromSection = parseSection({ type: 'actions', requires: ['action-io'], actions: [action] });
		expect(fromSection).toMatchObject({ type: 'actions', actions: [{ inputs: [{ attribute: 'tag' }] }] });
		expect(fromSection).not.toHaveProperty('actions.0.unsupported.reason');
		const content = parseContent({
			kind: 'sections',
			requires: ['action-io'],
			sections: [{ type: 'actions', actions: [action] }],
		});
		expect(content).toMatchObject({ sections: [{ type: 'actions', actions: [{ inputs: [{ attribute: 'tag' }] }] }] });
	});

	it.each<[string, Record<string, unknown>]>([
		['text', { input: 'text', defaultValue: 'all' }],
		['a number', { input: 'number', defaultValue: 30 }],
		['a switch', { input: 'switch', defaultValue: false }],
		['an option', { input: 'select', options: [{ value: 7, label: 'Week' }], defaultValue: 7 }],
	])('keeps a default that fits its input: %s', (_label, input) => {
		expect(actionOf({ ...purge, inputs: [{ attribute: 'tag', label: 'Tag', ...input }] }).inputs).toMatchObject([{
			defaultValue: input.defaultValue,
		}]);
	});

	it('sends the option a select default matches as text, as that option writes it', () => {
		const options = [{ value: 3, label: 'Three' }, { value: '7', label: 'Seven' }];
		expect(
			actionOf({
				...purge,
				inputs: [
					{ attribute: 'tag', label: 'Tag', input: 'select', options, defaultValue: '3' },
					{ attribute: 'days', label: 'Days', input: 'select', options, defaultValue: 7 },
				],
			}).inputs,
		).toMatchObject([{ defaultValue: 3 }, { defaultValue: '7' }]);
	});

	it.each<[string, Record<string, unknown>]>([
		['a number as text', { input: 'number', defaultValue: '30' }],
		['infinity', { input: 'number', defaultValue: Number.POSITIVE_INFINITY }],
		['a switch as text', { input: 'switch', defaultValue: 'yes' }],
		['infinity in a text input', { input: 'text', defaultValue: Number.POSITIVE_INFINITY }],
		['a switch in a text input', { input: 'text', defaultValue: true }],
		['an option it lacks', { input: 'select', options: [{ value: 7, label: 'Week' }], defaultValue: 'week' }],
		['a map for a select', { input: 'select', options: [{ value: 7, label: 'Week' }], defaultValue: { value: 7 } }],
		['null', { input: 'text', defaultValue: null }],
	])("drops a default its input can't hold, keeping the action: %s", (_label, input) => {
		const action = actionOf({ ...purge, inputs: [{ attribute: 'tag', label: 'Tag', ...input }] });
		expect(action.unsupported).toBeUndefined();
		expect(action.inputs).toMatchObject([{ attribute: 'tag', defaultValue: undefined }]);
	});

	it('writes out a number default in a text input, as YAML reads `8080` as a number', () => {
		expect(
			actionOf({
				...purge,
				inputs: [
					{ attribute: 'port', label: 'Port', input: 'text', defaultValue: 8080 },
					{ attribute: 'note', label: 'Note', input: 'textarea', defaultValue: 1.5 },
				],
			}).inputs,
		).toMatchObject([{ defaultValue: '8080' }, { defaultValue: '1.5' }]);
	});

	it("keeps a table's or form's field default as written, null included, as Studio always has", () => {
		const fields = [
			{ attribute: 'port', label: 'Port', input: 'text', defaultValue: 8080 },
			{ attribute: 'ttl', label: 'TTL', input: 'number', defaultValue: '30' },
			{ attribute: 'days', label: 'Days', input: 'select', options: [{ value: 3, label: 'Three' }], defaultValue: '3' },
			{ attribute: 'note', label: 'Note', input: 'text', defaultValue: null },
		];
		const defaults = [{ defaultValue: 8080 }, { defaultValue: '30' }, { defaultValue: '3' }, { defaultValue: null }];
		expect(parseSection(form({ fields }))).toMatchObject({ type: 'form', fields: defaults });
		expect(parseSection(table({ fields }))).toMatchObject({ type: 'table', fields: defaults });
	});

	it.each<[string, Record<string, unknown>, string]>([
		['inputs that are not a list', { inputs: 'tag' }, "Its fields aren't a list."],
		['no inputs', { inputs: [] }, 'It needs from 1 to'],
		['too many inputs', {
			inputs: Array.from({ length: MAX_ACTION_INPUTS + 1 }, (_, index) => ({
				attribute: `a${index}`,
				label: `A${index}`,
				input: 'text',
			})),
		}, `It needs from 1 to ${MAX_ACTION_INPUTS} inputs`],
		['an input without a label', { inputs: [{ attribute: 'tag', input: 'text' }] }, 'needs an attribute and a label'],
		[
			'an input setting the operation',
			{ inputs: [{ attribute: 'operation', label: 'Op', input: 'text' }] },
			'Its input "operation" would set a key',
		],
		[
			'an input replacing a key the request sets',
			{ inputs: [{ attribute: 'scope', label: 'Scope', input: 'text' }] },
			'Its input "scope"',
		],
		[
			'an input setting an envelope key',
			{ inputs: [{ attribute: 'impersonate', label: 'As', input: 'text' }] },
			'Its input "impersonate"',
		],
		['two inputs filling one key', {
			inputs: [{ attribute: 'tag', label: 'Tag', input: 'text' }, { attribute: 'tag', label: 'Again', input: 'text' }],
		}, 'Two of its inputs fill the same key.'],
		['a result that is not a map', { result: 'json' }, "Its result isn't a map."],
		['a result without a kind', { result: {} }, 'It has no result kind.'],
		['a result with a bad path', { result: { kind: 'json', path: '.x' } }, "Its result's path isn't a list of keys"],
		[
			'a table result without columns',
			{ result: { kind: 'table', columns: [] } },
			'It has no columns Studio can read.',
		],
	])('marks an action with %s as one it cannot run, keeping it in place', (_label, overrides, reason) => {
		const action = actionOf({ ...purge, ...overrides });
		expect(action.label).toBe('Purge');
		expect(action.unsupported).toEqual({ cause: expect.any(String), reason: expect.stringContaining(reason) });
	});

	it('says what this Studio lacks before what it reads wrong', () => {
		expect(
			parseSections([{
				type: 'actions',
				actions: [{ label: 'Purge', ...purge, requires: ['action-io', 'streams'], result: 'json' }],
			}])[0],
		).toMatchObject({ actions: [{ unsupported: { cause: 'newer-studio' } }] });
	});
});
