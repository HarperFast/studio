import { describe, expect, it } from 'vitest';
import { tableJsonBlob } from './tableJson';

describe('tableJsonBlob', () => {
	it('writes the answer text unchanged', async () => {
		const text = '\n [{"id":1,"big":12345678901234567890}]\r\n';
		const blob = tableJsonBlob(text);
		expect(blob.type).toBe('application/json');
		expect(await blob.text()).toBe(text);
	});

	it('accepts an empty list', async () => {
		expect(await tableJsonBlob('[]').text()).toBe('[]');
	});

	it.each([
		['an error object', '{"error":"nope"}'],
		['a lone bracket', '['],
		['an empty answer', ''],
		['blank text', ' \n '],
		['an unclosed list', '[{"id":1}'],
	])('refuses %s', (_, text) => {
		expect(() => tableJsonBlob(text)).toThrow('list of records');
	});

	it('writes an already parsed list as JSON, and refuses anything else', async () => {
		expect(await tableJsonBlob([{ id: 1 }]).text()).toBe('[{"id":1}]');
		expect(() => tableJsonBlob({ error: 'nope' })).toThrow('list of records');
		expect(() => tableJsonBlob(undefined)).toThrow('list of records');
	});
});
