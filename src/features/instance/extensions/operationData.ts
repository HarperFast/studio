import {
	EXTENSION_ROW_LIMIT,
	type ExtensionRecord,
	type ExtensionRows,
} from '@/features/instance/extensions/dataSource';
import { type ExtensionRequest, MAX_CODE_LENGTH, type OperationSource } from '@/features/instance/extensions/manifest';

/**
 * `operation-data`: reading what a section shows from a registered operation's answer. Harper passes the
 * answer through as the component's code returned it, so nothing about its shape is trusted: a section
 * checks it here and draws only text.
 */

/** The request a section's read sends: its args, then its operation, which they can't replace. */
export function operationRequest({ operation, args }: Omit<OperationSource, 'path'>): ExtensionRequest {
	return { ...args, operation };
}

/**
 * The value at `path` in an answer, following only its own keys, so `constructor` or `__proto__` finds
 * nothing rather than Object's. A number indexes a list. Undefined where nothing is.
 */
export function valueAtPath(answer: unknown, path: string | undefined): unknown {
	if (path === undefined) {
		return answer;
	}
	let value = answer;
	for (const key of path.split('.')) {
		if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key)) {
			return undefined;
		}
		value = (value as Record<string, unknown>)[key];
	}
	return value;
}

/** What a message calls the part of the answer a section reads. */
export function describeAnswer({ operation, path }: Pick<OperationSource, 'operation' | 'path'>): string {
	return `The ${operation} operation's answer${path === undefined ? '' : ` at ${path}`}`;
}

/**
 * The records at the source's `path`. Anything else, such as a page from something in front of Harper,
 * would otherwise draw its characters as rows, so it throws.
 */
export function readRecordList(answer: unknown, source: OperationSource): ExtensionRecord[] {
	const list = valueAtPath(answer, source.path);
	if (!Array.isArray(list) || !list.every(isRecord)) {
		throw new Error(`${describeAnswer(source)} isn't a list of records, so Studio can't show it.`);
	}
	return list;
}

/** The records at the source's `path`, at most {@link EXTENSION_ROW_LIMIT} of them, as a table section reads a table. */
export function readOperationRows(answer: unknown, source: OperationSource): ExtensionRows {
	const list = readRecordList(answer, source);
	return { records: list.slice(0, EXTENSION_ROW_LIMIT), truncated: list.length > EXTENSION_ROW_LIMIT };
}

/** The longest text a stat shows, as long as a static one. */
const STAT_TEXT_LIMIT = 60;

/** A stat's value as the text it shows, or why there is none. */
export type StatReading = { text: string } | { problem: string };

/** A number in the viewer's locale, text cut to a stat's length, true or false as Yes or No. */
export function readStatValue(answer: unknown, source: OperationSource & { path: string }): StatReading {
	const value = valueAtPath(answer, source.path);
	switch (typeof value) {
		case 'number':
			// JSON holds no NaN or Infinity, but a source that isn't JSON could.
			if (Number.isFinite(value)) {
				return { text: value.toLocaleString() };
			}
			break;
		case 'string':
			return { text: value.slice(0, STAT_TEXT_LIMIT) };
		case 'boolean':
			return { text: value ? 'Yes' : 'No' };
	}
	return {
		problem: value === undefined || value === null
			? `${describeAnswer({ operation: source.operation })} has nothing at ${source.path}.`
			: `${describeAnswer(source)} is neither a number nor text.`,
	};
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * `code`: the text at the source's `path`, without its trailing blank lines. Anything else, or text longer
 * than {@link MAX_CODE_LENGTH}, throws rather than showing a snippet cut short, since it would be copied.
 */
export function readOperationText(answer: unknown, source: OperationSource): string {
	const value = valueAtPath(answer, source.path);
	if (typeof value !== 'string') {
		throw new Error(`${describeAnswer(source)} isn't text, so Studio can't show it.`);
	}
	const code = value.trimEnd();
	if (!code.trim()) {
		throw new Error(`${describeAnswer(source)} is empty.`);
	}
	if (code.length > MAX_CODE_LENGTH) {
		throw new Error(
			`${describeAnswer(source)} is longer than the ${
				MAX_CODE_LENGTH.toLocaleString('en-US')
			} characters Studio shows.`,
		);
	}
	return code;
}
