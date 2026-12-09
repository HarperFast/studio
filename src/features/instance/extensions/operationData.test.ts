import { EXTENSION_ROW_LIMIT } from '@/features/instance/extensions/dataSource';
import {
	operationRequest,
	readOperationRows,
	readOperationText,
	readStatValue,
	valueAtPath,
} from '@/features/instance/extensions/operationData';
import { describe, expect, it } from 'vitest';

describe('operationRequest', () => {
	it('sends the args beside the operation, which they cannot replace', () => {
		expect(operationRequest({ operation: 'client_summary', args: { days: 7, operation: 'drop_table' } }))
			.toEqual({ days: 7, operation: 'client_summary' });
		expect(operationRequest({ operation: 'client_summary' })).toEqual({ operation: 'client_summary' });
	});
});

describe('valueAtPath', () => {
	const answer = { connections: { live: 12, nodes: [{ name: 'a' }, { name: 'b' }] } };

	it('follows keys separated by dots, a number indexing a list', () => {
		expect(valueAtPath(answer, 'connections.live')).toBe(12);
		expect(valueAtPath(answer, 'connections.nodes.1.name')).toBe('b');
		expect(valueAtPath(answer, undefined)).toBe(answer);
	});

	it("finds nothing where the answer has nothing, and never reaches Object's own members", () => {
		expect(valueAtPath(answer, 'connections.peak')).toBeUndefined();
		expect(valueAtPath(answer, 'connections.live.value')).toBeUndefined();
		expect(valueAtPath(answer, 'constructor')).toBeUndefined();
		expect(valueAtPath(answer, 'connections.__proto__')).toBeUndefined();
		expect(valueAtPath(answer, 'connections.toString')).toBeUndefined();
		expect(valueAtPath(null, 'connections')).toBeUndefined();
		expect(valueAtPath('text', 'length')).toBeUndefined();
	});
});

describe('readOperationRows', () => {
	const source = { operation: 'client_builds', path: 'builds' };

	it('reads the records at the path', () => {
		expect(readOperationRows({ builds: [{ build: '3.4.1' }] }, source))
			.toEqual({ records: [{ build: '3.4.1' }], truncated: false });
		expect(readOperationRows([{ build: '3.4.1' }], { operation: 'client_builds' }).records).toHaveLength(1);
	});

	it('keeps at most the row limit, as a table section reads a table, and says when there were more', () => {
		const builds = Array.from({ length: EXTENSION_ROW_LIMIT + 1 }, (_, index) => ({ id: index }));
		const rows = readOperationRows({ builds }, source);
		expect(rows.records).toHaveLength(EXTENSION_ROW_LIMIT);
		expect(rows.truncated).toBe(true);
	});

	it.each<[string, unknown]>([
		['nothing', {}],
		['a map', { builds: { build: '3.4.1' } }],
		['text', { builds: '<html>Bad gateway</html>' }],
		['a list holding text', { builds: ['3.4.1'] }],
		['a list holding lists', { builds: [['3.4.1']] }],
		['a list holding null', { builds: [null] }],
	])('throws, rather than drawing rows, for an answer holding %s at the path', (_label, answer) => {
		expect(() => readOperationRows(answer, source)).toThrow(
			"The client_builds operation's answer at builds isn't a list of records, so Studio can't show it.",
		);
	});
});

describe('readStatValue', () => {
	const read = (value: unknown) => readStatValue({ value }, { operation: 'client_summary', path: 'value' });

	it('writes out a number, text, or true or false', () => {
		expect(read(2318)).toEqual({ text: (2318).toLocaleString() });
		expect(read('us-east')).toEqual({ text: 'us-east' });
		expect(read('x'.repeat(100))).toEqual({ text: 'x'.repeat(60) });
		expect(read(true)).toEqual({ text: 'Yes' });
		expect(read(false)).toEqual({ text: 'No' });
	});

	it('says why it shows nothing for anything else', () => {
		expect(read(undefined)).toEqual({ problem: "The client_summary operation's answer has nothing at value." });
		expect(read(null)).toEqual({ problem: "The client_summary operation's answer has nothing at value." });
		expect(read({ live: 1 })).toEqual({
			problem: "The client_summary operation's answer at value is neither a number nor text.",
		});
		expect(read([1])).toMatchObject({ problem: expect.stringContaining('neither a number nor text') });
		expect(read(Number.NaN)).toMatchObject({ problem: expect.stringContaining('neither a number nor text') });
	});
});

describe('readOperationText', () => {
	const source = { operation: 'client_setup', path: 'snippet' };

	it('reads the text at the path, without trailing blank lines', () => {
		expect(readOperationText({ snippet: '  fetch(url);\n\n' }, source)).toBe('  fetch(url);');
		expect(readOperationText('curl -X POST', { operation: 'client_setup' })).toBe('curl -X POST');
	});

	it.each<[string, unknown, string]>([
		['a number', { snippet: 42 }, "The client_setup operation's answer at snippet isn't text"],
		['a map', { snippet: { code: 'x' } }, "isn't text"],
		['nothing', {}, "isn't text"],
		['text it inherits rather than holds', Object.create({ snippet: 'fetch(url);' }), "isn't text"],
		['blank text', { snippet: ' \n ' }, "The client_setup operation's answer at snippet is empty."],
		['text too long to show', { snippet: 'x'.repeat(50_001) }, 'is longer than the 50,000 characters Studio shows.'],
	])('refuses %s rather than showing it', (_label, answer, message) => {
		expect(() => readOperationText(answer, source)).toThrow(message);
	});

	it("never reads text from Object's own members", () => {
		expect(() => readOperationText({}, { operation: 'client_setup', path: 'constructor.name' })).toThrow("isn't text");
		expect(() => readOperationText({}, { operation: 'client_setup', path: 'toString' })).toThrow("isn't text");
	});
});
