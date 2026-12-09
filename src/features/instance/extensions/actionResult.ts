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
			const text = asJson(valueAtPath(answer, result.path), source);
			return text.length > MAX_CODE_LENGTH
				? { kind: 'json', text: text.slice(0, MAX_CODE_LENGTH), truncated: true }
				: { kind: 'json', text, truncated: false };
		}
		case 'download': {
			const value = valueAtPath(answer, result.path);
			const text = typeof value === 'string' ? value : asJson(value, source);
			return { kind: 'download', filename: result.filename, text, bytes: new TextEncoder().encode(text).length };
		}
	}
}

function asJson(value: unknown, source: { operation: string; path?: string }): string {
	if (value === undefined) {
		throw new Error(
			`${describeAnswer({ operation: source.operation })} has nothing${source.path ? ` at ${source.path}` : ''}.`,
		);
	}
	return JSON.stringify(value, null, 2);
}

/** A name to save a download under: no folders, no characters a file system refuses, never blank. */
export function safeFilename(name: string): string {
	// oxlint-disable-next-line no-control-regex -- control characters are exactly what's being removed.
	const cleaned = name.replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, '-').replace(/^[\s.-]+|[\s.]+$/g, '');
	return cleaned.slice(0, 120) || 'result.txt';
}
