import type * as Monaco from 'monaco-editor/editor';
import { compile } from 'monaco-editor/editor/standalone/common/monarch/monarchCompile.js';
import { MonarchTokenizer } from 'monaco-editor/editor/standalone/common/monarch/monarchLexer.js';
import { describe, expect, it, vi } from 'vitest';
import type { RecordLiteralMonaco } from './recordLiteralLanguage';

vi.mock('monaco-editor/languages/features/json/tokenization.js', () => ({
	createTokenizationSupport: () => ({}),
}));

function makeFakeLanguages() {
	return {
		register: vi.fn(),
		setLanguageConfiguration: vi.fn(),
		setMonarchTokensProvider: vi.fn(),
		registerCompletionItemProvider: vi.fn(),
		registerHoverProvider: vi.fn(),
		registerFoldingRangeProvider: vi.fn(),
		registerDocumentFormattingEditProvider: vi.fn(),
	};
}

async function registered() {
	vi.resetModules();
	const module = await import('./recordLiteralLanguage');
	const languages = makeFakeLanguages();
	module.registerRecordLiteralLanguage(languages as unknown as RecordLiteralMonaco);
	return { ...module, languages };
}

/** Run the registered Monarch definition through Monaco's own compiler and lexer. */
async function tokenize(line: string): Promise<[string, string][]> {
	const { languages, RECORD_LITERAL_LANGUAGE_ID } = await registered();
	const definition = languages.setMonarchTokensProvider.mock.calls[0][1] as Monaco.languages.IMonarchLanguage;
	const configuration = { getValue: () => 20_000, onDidChangeConfiguration: () => ({ dispose() {} }) };
	const tokenizer = new MonarchTokenizer(
		undefined,
		undefined,
		RECORD_LITERAL_LANGUAGE_ID,
		compile(RECORD_LITERAL_LANGUAGE_ID, definition),
		configuration,
	);
	const { tokens } = tokenizer.tokenize(line, false, tokenizer.getInitialState());
	return tokens
		.map((token, index): [string, string] => [
			line.slice(token.offset, tokens[index + 1]?.offset ?? line.length),
			token.type,
		])
		.filter(([text]) => text.trim() !== '');
}

describe('registerRecordLiteralLanguage', () => {
	it('registers a Monarch tokenizer and configuration, and no worker-backed provider', async () => {
		const { languages, RECORD_LITERAL_LANGUAGE_ID } = await registered();

		expect(languages.register).toHaveBeenCalledWith({ id: RECORD_LITERAL_LANGUAGE_ID });
		expect(languages.setMonarchTokensProvider).toHaveBeenCalledWith(RECORD_LITERAL_LANGUAGE_ID, expect.any(Object));
		expect(languages.setLanguageConfiguration).toHaveBeenCalledWith(
			RECORD_LITERAL_LANGUAGE_ID,
			expect.objectContaining({ brackets: expect.arrayContaining([['(', ')']]) }),
		);
		expect(languages.registerCompletionItemProvider).not.toHaveBeenCalled();
		expect(languages.registerHoverProvider).not.toHaveBeenCalled();
		expect(languages.registerFoldingRangeProvider).not.toHaveBeenCalled();
		expect(languages.registerDocumentFormattingEditProvider).not.toHaveBeenCalled();
	});

	it('registers once, even if called repeatedly', async () => {
		vi.resetModules();
		const { registerRecordLiteralLanguage } = await import('./recordLiteralLanguage');
		const languages = makeFakeLanguages();

		registerRecordLiteralLanguage(languages as unknown as RecordLiteralMonaco);
		registerRecordLiteralLanguage(languages as unknown as RecordLiteralMonaco);

		expect(languages.register).toHaveBeenCalledTimes(1);
	});

	it('names JSON tokens as the JSON language does, so records keep their colors', async () => {
		expect(await tokenize('"name": "Tom", "age": -1.5e3, "ok": true')).toEqual([
			['"name"', 'string.key.json'],
			[':', 'delimiter.json'],
			['"Tom"', 'string.value.json'],
			[',', 'delimiter.json'],
			['"age"', 'string.key.json'],
			[':', 'delimiter.json'],
			['-1.5e3', 'number.json'],
			[',', 'delimiter.json'],
			['"ok"', 'string.key.json'],
			[':', 'delimiter.json'],
			['true', 'keyword.json'],
		]);
	});

	it('highlights the literal forms', async () => {
		expect(await tokenize('"at": new Date("2024-01-01T00:00:00.000Z"), "n": 12n, "b": Uint8Array.fromHex("ff")'))
			.toEqual([
				['"at"', 'string.key.json'],
				[':', 'delimiter.json'],
				['new', 'keyword.json'],
				['Date', 'type.json'],
				['(', 'delimiter.parenthesis.json'],
				['"2024-01-01T00:00:00.000Z"', 'string.value.json'],
				[')', 'delimiter.parenthesis.json'],
				[',', 'delimiter.json'],
				['"n"', 'string.key.json'],
				[':', 'delimiter.json'],
				['12n', 'number.json'],
				[',', 'delimiter.json'],
				['"b"', 'string.key.json'],
				[':', 'delimiter.json'],
				['Uint8Array', 'type.json'],
				['.', 'delimiter.json'],
				['fromHex', 'identifier.json'],
				['(', 'delimiter.parenthesis.json'],
				['"ff"', 'string.value.json'],
				[')', 'delimiter.parenthesis.json'],
			]);
	});

	it('shows the placeholder a view-only record writes for a value it cannot show as a comment', async () => {
		expect(await tokenize('"tags": /* a Set value */,')).toEqual([
			['"tags"', 'string.key.json'],
			[':', 'delimiter.json'],
			['/* a Set value */', 'comment.json'],
			[',', 'delimiter.json'],
		]);
	});

	it('tells a key from a value from an unterminated string', async () => {
		expect(await tokenize('"k" : "v", "open')).toEqual([
			['"k"', 'string.key.json'],
			[':', 'delimiter.json'],
			['"v"', 'string.value.json'],
			[',', 'delimiter.json'],
			['"open', 'string.invalid.json'],
		]);
	});

	it('does not read an escaped quote as the end of a key', async () => {
		expect(await tokenize('"a\\"b": new Map()')).toEqual([
			['"a\\"b"', 'string.key.json'],
			[':', 'delimiter.json'],
			['new', 'keyword.json'],
			['Map', 'type.json'],
			// Monaco merges adjacent tokens of one type.
			['()', 'delimiter.parenthesis.json'],
		]);
	});
});
