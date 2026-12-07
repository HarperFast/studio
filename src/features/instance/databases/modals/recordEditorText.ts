import { formatRecordLiteralForViewing, MAX_EDITABLE_BYTES } from './recordLiteral';

interface RecordEditorText {
	text: string;
	/** What `text` parses back to, which an `update` is diffed against. */
	records: readonly Record<string, unknown>[];
	readOnly?: {
		reason: string;
		addressable: boolean;
	};
}

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/**
 * Format the records the edit modal opens. A `Blob` attribute arrives over CBOR as bytes; it is shown as
 * the text it holds when that is valid UTF-8, which is how the JSON read showed it. The modal refuses to
 * write a Blob, so this is presentation only. That text counts toward the binary budget: past it, every
 * Blob stays bytes and the record opens view-only.
 */
export function recordEditorText(
	records: readonly Record<string, unknown>[],
	primaryKey: string,
	blobAttributes: readonly string[],
): RecordEditorText {
	const decoded = blobAttributes.length ? records.map((record) => showBlobsAsText(record, blobAttributes)) : [];
	const textBytes = decoded.reduce((sum, { bytes }) => sum + bytes, 0);
	const withinBudget = textBytes <= MAX_EDITABLE_BYTES;
	const shown = withinBudget && decoded.length ? decoded.map(({ record }) => record) : records;
	const { text, unrepresentable } = formatRecordLiteralForViewing(shown, withinBudget ? textBytes : 0);
	const key = records.map((record) => record[primaryKey]).find((value) =>
		value != null && typeof value !== 'string' && typeof value !== 'number'
	);
	if (key !== undefined) {
		return {
			text,
			records: shown,
			readOnly: {
				reason: `Its primary key, ${primaryKey}, holds ${
					describeKind(key)
				} rather than a string or a number, so an edit can't be matched to the stored record.`,
				addressable: false,
			},
		};
	}
	if (unrepresentable) {
		return {
			text,
			records: shown,
			readOnly: {
				reason:
					`${unrepresentable} Saving it from the editor could change values you didn't edit, so it can't be edited here.`,
				addressable: true,
			},
		};
	}
	return { text, records: shown };
}

function showBlobsAsText(
	record: Record<string, unknown>,
	blobAttributes: readonly string[],
): { record: Record<string, unknown>; bytes: number } {
	let shown: Record<string, unknown> | undefined;
	let bytes = 0;
	for (const attribute of blobAttributes) {
		const value = Object.hasOwn(record, attribute) ? record[attribute] : undefined;
		const text = value instanceof Uint8Array ? decodeText(value) : undefined;
		if (text !== undefined) {
			shown ??= { ...record };
			shown[attribute] = text;
			bytes += (value as Uint8Array).byteLength;
		}
	}
	return { record: shown ?? record, bytes };
}

function decodeText(bytes: Uint8Array): string | undefined {
	try {
		return utf8.decode(bytes);
	} catch {
		return undefined;
	}
}

function describeKind(value: unknown): string {
	if (typeof value === 'bigint') {
		return 'a BigInt';
	}
	if (value instanceof Uint8Array) {
		return 'binary data';
	}
	if (value instanceof Date) {
		return 'a date';
	}
	if (Array.isArray(value)) {
		return 'a list';
	}
	return typeof value === 'object' ? 'an object' : `a ${typeof value}`;
}
