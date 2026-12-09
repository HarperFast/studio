import { MAX_WORKER_MODEL_CHARS } from '@/lib/monaco/workerLimits';
import { describe, expect, it } from 'vitest';
import { describeRecordJsonError, tryParseJson } from './recordEditorJson';

describe('tryParseJson', () => {
	it('returns an error rather than throwing for malformed JSON', () => {
		const parsed = tryParseJson('{"id":1,}');
		expect(parsed.ok).toBe(false);
		expect(parsed.ok === false && parsed.error.message).toBeTruthy();
	});

	it('rejects an oversized malformed buffer without throwing', () => {
		// Nothing validates the buffer as it is typed, so a large malformed paste reaches the
		// submit-time parse — which has to catch it rather than throw an uncaught SyntaxError.
		const huge = `{"blob":"${'x'.repeat(MAX_WORKER_MODEL_CHARS)}`; // unterminated
		expect(huge.length).toBeGreaterThan(MAX_WORKER_MODEL_CHARS);
		expect(tryParseJson(huge).ok).toBe(false);
	});

	it('locates the syntax error, so the editor can mark it', () => {
		const record = '[\n    {\n        "name": "Ada",\n        "city" "London"\n    }\n]';
		const parsed = tryParseJson(record);

		expect(parsed.ok).toBe(false);
		// The offending `"London"` is on line 4; the engine may report the spot as a line/column
		// pair or as a character offset, and both must land on the same line.
		expect(parsed.ok === false && parsed.error.location?.lineNumber).toBe(4);
	});

	it('drops the position the engine already put in its message, so it is not said twice', () => {
		const parsed = tryParseJson('[\n    {\n        "a": 1,\n    }\n]');

		expect(parsed.ok).toBe(false);
		expect(parsed.ok === false && parsed.error.message).not.toMatch(/position|line \d+ column/i);
	});

	it('drops it from trailing-content errors too, which V8 words "after JSON at position"', () => {
		const parsed = tryParseJson('{"a": 1}}');

		expect(parsed.ok === false && parsed.error.message).toBe('Unexpected non-whitespace character after JSON');
		expect(parsed.ok === false && parsed.error.location).toEqual({ lineNumber: 1, column: 9 });
	});
});

describe('describeRecordJsonError', () => {
	it('names the location when there is one', () => {
		expect(describeRecordJsonError({ message: 'Unterminated string', location: { lineNumber: 4, column: 12 } }))
			.toBe('Line 4, column 12: Unterminated string');
	});

	it('falls back to the reason alone when the engine reported no position', () => {
		expect(describeRecordJsonError({ message: 'Unexpected end of JSON input' }))
			.toBe('Unexpected end of JSON input');
	});
});
