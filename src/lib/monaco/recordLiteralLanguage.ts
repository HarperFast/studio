import type * as Monaco from 'monaco-editor/editor';
import { jsonLanguageConfiguration } from './workerFreeJsonLanguage';

/**
 * Highlighting for the record editor's literal form (`databases/modals/recordLiteral.ts`): JSON plus
 * `new Date(…)`, `new Map(…)`, `Uint8Array.fromHex(…)` and `123n`. A Monarch tokenizer runs on the main
 * thread, so like {@link WORKER_FREE_JSON_LANGUAGE_ID} there is no language worker for an oversized
 * record to overflow (studio#1370/#1499). Nothing validates as it is typed; Save reports parse errors.
 */
export const RECORD_LITERAL_LANGUAGE_ID = 'harper-record-literal';

const languageConfiguration: Monaco.languages.LanguageConfiguration = {
	...jsonLanguageConfiguration,
	brackets: [...(jsonLanguageConfiguration.brackets ?? []), ['(', ')']],
	autoClosingPairs: [
		...(jsonLanguageConfiguration.autoClosingPairs ?? []),
		{ open: '(', close: ')', notIn: ['string'] },
	],
};

// `tokenPostfix: '.json'` names tokens as Monaco's JSON tokenizer does (`string.key.json`,
// `string.value.json`, `number.json`), so a record reads in the same colors it did as JSON.
const tokens: Monaco.languages.IMonarchLanguage = {
	defaultToken: 'invalid',
	tokenPostfix: '.json',
	keywords: ['new', 'true', 'false', 'null', 'undefined'],
	typeKeywords: ['Date', 'Map', 'Uint8Array'],
	tokenizer: {
		root: [
			// One scan for any string: $1 is the closing quote, $2 the colon after a key.
			[/"(?:[^"\\]|\\.)*(?:(")(?=(\s*:)|)|$)/, {
				cases: { '$2~\\s*:': 'string.key', '$1~"': 'string.value', '@default': 'string.invalid' },
			}],
			[/-?(?:0|[1-9]\d*)n/, 'number'],
			[/-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/, 'number'],
			[/[A-Za-z_$][\w$]*/, { cases: { '@keywords': 'keyword', '@typeKeywords': 'type', '@default': 'identifier' } }],
			[/[{}()[\]]/, '@brackets'],
			[/[,:.]/, 'delimiter'],
			[/\s+/, 'white'],
			// The placeholder a view-only record shows for a value it can't write out.
			[/\/\*/, 'comment', '@comment'],
		],
		comment: [
			[/[^*]+/, 'comment'],
			[/\*\//, 'comment', '@pop'],
			[/\*/, 'comment'],
		],
	},
};

export type RecordLiteralMonaco = Pick<
	typeof Monaco.languages,
	'register' | 'setLanguageConfiguration' | 'setMonarchTokensProvider'
>;

let registered = false;

/** Idempotent; registers no worker-backed provider. */
export function registerRecordLiteralLanguage(monaco: RecordLiteralMonaco): void {
	if (registered) {
		return;
	}
	monaco.register({ id: RECORD_LITERAL_LANGUAGE_ID });
	monaco.setLanguageConfiguration(RECORD_LITERAL_LANGUAGE_ID, languageConfiguration);
	monaco.setMonarchTokensProvider(RECORD_LITERAL_LANGUAGE_ID, tokens);
	registered = true;
}
