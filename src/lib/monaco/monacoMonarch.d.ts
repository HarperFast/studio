/**
 * Monaco's Monarch compiler and lexer, which `recordLiteralLanguage.test.ts` uses to run the record
 * literal tokenizer without an editor. Neither is a declared monaco-editor entry point, so both ship
 * without type declarations; only the members that test calls are typed.
 */
declare module 'monaco-editor/editor/standalone/common/monarch/monarchCompile.js' {
	export function compile(
		languageId: string,
		definition: import('monaco-editor/editor').languages.IMonarchLanguage,
	): unknown;
}

declare module 'monaco-editor/editor/standalone/common/monarch/monarchLexer.js' {
	export class MonarchTokenizer {
		constructor(
			languageService: unknown,
			standaloneThemeService: unknown,
			languageId: string,
			lexer: unknown,
			configurationService: unknown,
		);
		getInitialState(): import('monaco-editor/editor').languages.IState;
		tokenize(
			line: string,
			hasEOL: boolean,
			state: import('monaco-editor/editor').languages.IState,
		): { tokens: { offset: number; type: string }[] };
	}
}
