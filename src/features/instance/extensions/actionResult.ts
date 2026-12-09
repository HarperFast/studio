import type { ExtensionRecord, ExtensionRows } from '@/features/instance/extensions/dataSource';
import {
	type ActionResult,
	type ExtensionField,
	type ExtensionRequest,
	MAX_CODE_LENGTH,
} from '@/features/instance/extensions/manifest';
import {
	describeAnswer,
	readOperationRows,
	readOperationText,
	valueAtPath,
} from '@/features/instance/extensions/operationData';

/**
 * `action-io`: the request an action sends with its inputs filled in, and what Studio shows of its answer.
 * Both are pure, so what a dialog previews is exactly what it sends.
 */

/**
 * The action's request with each input the viewer filled in, keyed by its attribute. One left empty (blank
 * text, a cleared number, an unchosen option) isn't sent, so the operation sees it as not given. The parser
 * already refused inputs that would replace a key the request sets.
 */
export function actionRequest(
	request: ExtensionRequest,
	inputs: readonly ExtensionField[],
	values: ExtensionRecord,
): ExtensionRequest {
	const filled: Record<string, unknown> = {};
	for (const { attribute } of inputs) {
		const value = Object.hasOwn(values, attribute) ? values[attribute] : undefined;
		if (value !== undefined && value !== null && value !== '') {
			filled[attribute] = value;
		}
	}
	return { ...filled, ...request };
}

export type ShownResult =
	| { kind: 'json'; text: string; truncated: boolean }
	| { kind: 'table'; rows: ExtensionRows }
	| { kind: 'code'; code: string }
	| { kind: 'download'; filename: string; text: string; bytes: number };

/** What Studio shows of `answer`, the answer to `operation`; throws, saying why, when it can't. */
export function readActionResult(answer: unknown, result: ActionResult, operation: string): ShownResult {
	const source = { operation, ...(result.path === undefined ? {} : { path: result.path }) };
	switch (result.kind) {
		case 'table':
			return { kind: 'table', rows: readOperationRows(answer, source) };
		case 'code':
			return { kind: 'code', code: readOperationText(answer, source) };
		case 'json': {
			// Written only as far as Studio shows it, however large the answer.
			const { text, truncated } = boundedJson(present(valueAtPath(answer, result.path), source), MAX_CODE_LENGTH);
			return { kind: 'json', text, truncated };
		}
		case 'download': {
			// Saved whole, so written whole; counted without another copy.
			const value = present(valueAtPath(answer, result.path), source);
			const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
			return { kind: 'download', filename: result.filename, text, bytes: utf8Length(text) };
		}
	}
}

function present(value: unknown, source: { operation: string; path?: string }): unknown {
	if (value === undefined) {
		throw new Error(
			`${describeAnswer({ operation: source.operation })} has nothing${source.path ? ` at ${source.path}` : ''}.`,
		);
	}
	return value;
}

/** How deep {@link boundedJson} writes an answer; deeper, it says it can't show it. */
const MAX_JSON_DEPTH = 1_000;

/**
 * `JSON.stringify(value, null, 2)`, written only to its first `limit` characters: what a JSON result shows,
 * without first writing an answer of any size whole. `truncated` says whether it stopped short.
 */
export function boundedJson(value: unknown, limit: number): { text: string; truncated: boolean } {
	const parts: string[] = [];
	let length = 0;
	const full = () => length > limit;
	const write = (part: string) => {
		parts.push(part);
		length += part.length;
	};
	// What JSON leaves out of a map, and writes as null in a list.
	const skipped = (item: unknown) => item === undefined || typeof item === 'function' || typeof item === 'symbol';
	const written = (item: unknown, key: string): unknown =>
		item !== null && typeof item === 'object' && typeof (item as { toJSON?: unknown }).toJSON === 'function'
			? (item as { toJSON: (key: string) => unknown }).toJSON(key)
			: item;
	const writeValue = (item: unknown, indent: string, depth: number): void => {
		if (full()) {
			return;
		}
		if (depth > MAX_JSON_DEPTH) {
			throw new Error(
				`The answer nests deeper than the ${MAX_JSON_DEPTH.toLocaleString('en-US')} levels Studio shows.`,
			);
		}
		if (item === null || skipped(item)) {
			write('null');
		} else if (typeof item === 'string') {
			// Escaping only lengthens it, so a string cut to what's left still fills what's shown.
			write(JSON.stringify(item.length > limit - length ? item.slice(0, limit - length + 1) : item));
		} else if (typeof item === 'number') {
			write(Number.isFinite(item) ? String(item) : 'null');
		} else if (typeof item === 'boolean') {
			write(String(item));
		} else if (typeof item === 'bigint') {
			throw new TypeError("The answer holds a number JSON can't write.");
		} else if (Array.isArray(item)) {
			if (!item.length) {
				write('[]');
				return;
			}
			const inner = `${indent}  `;
			write('[');
			for (const [index, entry] of item.entries()) {
				if (full()) {
					return;
				}
				write(`${index ? ',' : ''}\n${inner}`);
				writeValue(written(entry, String(index)), inner, depth + 1);
			}
			write(`\n${indent}]`);
		} else {
			const inner = `${indent}  `;
			let entries = 0;
			write('{');
			for (const key of Object.keys(item)) {
				if (full()) {
					return;
				}
				const entry = written((item as Record<string, unknown>)[key], key);
				if (!skipped(entry)) {
					write(`${entries++ ? ',' : ''}\n${inner}${JSON.stringify(key)}: `);
					writeValue(entry, inner, depth + 1);
				}
			}
			write(entries ? `\n${indent}}` : '}');
		}
	};
	writeValue(written(value, ''), '', 0);
	const text = parts.join('');
	return text.length > limit ? { text: text.slice(0, limit), truncated: true } : { text, truncated: false };
}

/** How many bytes `text` takes as UTF-8, as `TextEncoder` writes it (a lone surrogate as U+FFFD), uncopied. */
export function utf8Length(text: string): number {
	let bytes = 0;
	for (let index = 0; index < text.length; index++) {
		const code = text.charCodeAt(index);
		if (code < 0x80) {
			bytes += 1;
		} else if (code < 0x800) {
			bytes += 2;
		} else if (
			code >= 0xd800 && code <= 0xdbff && index + 1 < text.length
			&& (text.charCodeAt(index + 1) & 0xfc00) === 0xdc00
		) {
			bytes += 4;
			index++;
		} else {
			bytes += 3;
		}
	}
	return bytes;
}

/** A name to save a download under: no folders, no characters a file system refuses, never blank. */
export function safeFilename(name: string): string {
	// oxlint-disable-next-line no-control-regex -- control characters are exactly what's being removed.
	const cleaned = name.replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, '-').replace(/^[\s.-]+|[\s.]+$/g, '');
	return cleaned.slice(0, 120) || 'result.txt';
}
