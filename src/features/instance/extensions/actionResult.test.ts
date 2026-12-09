import { actionRequest, readActionResult, safeFilename } from '@/features/instance/extensions/actionResult';
import { EXTENSION_ROW_LIMIT } from '@/features/instance/extensions/dataSource';
import { type ExtensionField, MAX_CODE_LENGTH } from '@/features/instance/extensions/manifest';
import { describe, expect, it } from 'vitest';

describe('actionRequest', () => {
	const inputs: ExtensionField[] = [
		{ attribute: 'tag', label: 'Tag', input: 'text' },
		{ attribute: 'limit', label: 'Limit', input: 'number' },
		{ attribute: 'dryRun', label: 'Dry run', input: 'switch' },
		{ attribute: 'region', label: 'Region', input: 'select', options: [{ value: 'us', label: 'US' }] },
	];

	it('sends each filled input as the key its attribute names, beside the request', () => {
		expect(actionRequest({ operation: 'cache_purge', scope: 'tag' }, inputs, {
			tag: 'product',
			limit: 0,
			dryRun: false,
			region: 'us',
		})).toEqual({ operation: 'cache_purge', scope: 'tag', tag: 'product', limit: 0, dryRun: false, region: 'us' });
	});

	it("doesn't send an input left empty", () => {
		expect(actionRequest({ operation: 'cache_purge' }, inputs, { tag: '', limit: null })).toEqual({
			operation: 'cache_purge',
		});
	});

	it('sends only declared inputs, never a value it was handed for anything else', () => {
		expect(actionRequest({ operation: 'cache_purge' }, inputs, { tag: 'a', impersonate: 'admin' })).toEqual({
			operation: 'cache_purge',
			tag: 'a',
		});
	});

	it("keeps the request's own keys, whatever the values hold", () => {
		const request = actionRequest({ operation: 'cache_purge' }, [{
			attribute: 'operation',
			label: 'Op',
			input: 'text',
		}], {
			operation: 'drop_database',
		});
		expect(request).toEqual({ operation: 'cache_purge' });
	});

	it("never reads a value from Object's own members", () => {
		expect(actionRequest({ operation: 'x' }, [{ attribute: 'constructor', label: 'C', input: 'text' }], {})).toEqual({
			operation: 'x',
		});
	});
});

describe('readActionResult', () => {
	it('shows JSON of the whole answer or the value at a path', () => {
		expect(readActionResult({ rules: [{ path: '/a' }] }, { kind: 'json', path: 'rules' }, 'cdn_rules')).toEqual({
			kind: 'json',
			text: '[\n  {\n    "path": "/a"\n  }\n]',
			truncated: false,
		});
		expect(readActionResult(false, { kind: 'json' }, 'cdn_rules')).toMatchObject({ text: 'false' });
	});

	it('cuts JSON too long to show, saying so', () => {
		const shown = readActionResult({ text: 'x'.repeat(MAX_CODE_LENGTH) }, { kind: 'json' }, 'big');
		expect(shown).toMatchObject({ kind: 'json', truncated: true });
		expect(shown.kind === 'json' && shown.text.length).toBe(MAX_CODE_LENGTH);
	});

	it('says when there is nothing at the path', () => {
		expect(() => readActionResult({}, { kind: 'json', path: 'rules' }, 'cdn_rules')).toThrow(
			"The cdn_rules operation's answer has nothing at rules.",
		);
		expect(() => readActionResult(undefined, { kind: 'json' }, 'cdn_rules')).toThrow('has nothing.');
	});

	it('reads a table as an operation-data table reads one, capped and shape-checked', () => {
		const columns = [{ attribute: 'url', label: 'URL' }];
		const records = Array.from({ length: EXTENSION_ROW_LIMIT + 1 }, (_, index) => ({ url: `/${index}` }));
		const shown = readActionResult({ purged: records }, { kind: 'table', path: 'purged', columns }, 'purge');
		expect(shown).toMatchObject({ kind: 'table', rows: { truncated: true } });
		expect(shown.kind === 'table' && shown.rows.records).toHaveLength(EXTENSION_ROW_LIMIT);
		expect(() => readActionResult({ purged: 'done' }, { kind: 'table', path: 'purged', columns }, 'purge')).toThrow(
			"isn't a list of records",
		);
	});

	it('reads code as a code section reads it', () => {
		expect(readActionResult({ snippet: 'a\n' }, { kind: 'code', path: 'snippet' }, 'gen')).toEqual({
			kind: 'code',
			code: 'a',
		});
		expect(() => readActionResult({ snippet: 1 }, { kind: 'code', path: 'snippet' }, 'gen')).toThrow("isn't text");
	});

	it('saves text as it is and anything else as JSON, counting its bytes', () => {
		expect(readActionResult({ csv: 'a,b\né,2\n' }, { kind: 'download', path: 'csv', filename: 'x.csv' }, 'export'))
			.toEqual({ kind: 'download', filename: 'x.csv', text: 'a,b\né,2\n', bytes: 9 });
		expect(readActionResult([1], { kind: 'download', filename: 'x.json' }, 'export')).toMatchObject({
			text: '[\n  1\n]',
		});
		expect(() => readActionResult({}, { kind: 'download', path: 'csv', filename: 'x.csv' }, 'export')).toThrow(
			'has nothing at csv',
		);
	});
});

describe('safeFilename', () => {
	it.each([
		['rules.json', 'rules.json'],
		['../../etc/passwd', 'etc-passwd'],
		['C:\\Users\\me\\a.txt', 'C-Users-me-a.txt'],
		['a\u0000b\nc.txt', 'a-b-c.txt'],
		['  .hidden  ', 'hidden'],
		['...', 'result.txt'],
		['report?.csv', 'report-.csv'],
	])('saves %j as %j', (name, saved) => {
		expect(safeFilename(name)).toBe(saved);
	});

	it('keeps a name to 120 characters', () => {
		expect(safeFilename('a'.repeat(200))).toHaveLength(120);
	});
});
