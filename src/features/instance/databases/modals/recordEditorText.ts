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
	const budget = { bytes: 0 };
	const shown = blobAttributes.length
		? records.map((record) => showBlobsAsText(record, blobAttributes, budget))
		: records;
	const { text, unrepresentable } = formatRecordLiteralForViewing(shown, budget.bytes);
	const keys = records.map((record) => record[primaryKey]);
	const key = keys.find((value) =>
		value != null && typeof value !== 'string' && typeof value !== 'number' && !isCompositeKey(value)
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
	// `primaryKeyMismatch` and the diff pair edited records with stored ones by key identity, which a re-parsed list never
	// shares, so an edit couldn't be matched. Deleting sends the key as stored.
	if (keys.some(isCompositeKey)) {
		return {
			text,
			records: shown,
			readOnly: {
				reason:
					`Its primary key, ${primaryKey}, is composite, and the editor can't yet match an edit to a composite key.`,
				addressable: true,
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
	budget: { bytes: number },
): Record<string, unknown> {
	let shown: Record<string, unknown> | undefined;
	for (const attribute of blobAttributes) {
		const value = Object.hasOwn(record, attribute) ? record[attribute] : undefined;
		if (typeof value === 'string') {
			budget.bytes += utf8Length(value, MAX_EDITABLE_BYTES - budget.bytes);
			if (budget.bytes > MAX_EDITABLE_BYTES) {
				// The budget is already spent, so the formatter writes its over-budget placeholder for this.
				shown ??= { ...record };
				shown[attribute] = new Uint8Array(0);
			}
		} else if (value instanceof Uint8Array && budget.bytes + value.byteLength <= MAX_EDITABLE_BYTES) {
			const text = decodeText(value);
			if (text !== undefined) {
				budget.bytes += value.byteLength;
				shown ??= { ...record };
				shown[attribute] = text;
			}
		}
	}
	return shown ?? record;
}

/** Stops counting once past `limit`, so a huge string costs no more than the budget it can use. */
function utf8Length(text: string, limit: number): number {
	let bytes = 0;
	for (let index = 0; index < text.length && bytes <= limit; index++) {
		const unit = text.charCodeAt(index);
		if (unit < 0x80) {
			bytes += 1;
		} else if (unit < 0x800) {
			bytes += 2;
		} else if ((unit & 0xfc00) === 0xd800 && (text.charCodeAt(index + 1) & 0xfc00) === 0xdc00) {
			bytes += 4;
			index++;
		} else {
			bytes += 3;
		}
	}
	return bytes;
}

function decodeText(bytes: Uint8Array): string | undefined {
	try {
		return utf8.decode(bytes);
	} catch {
		return undefined;
	}
}

function isCompositeKey(value: unknown): boolean {
	return Array.isArray(value) && value.length > 0
		&& value.every((part) =>
			part === null || typeof part === 'string' || typeof part === 'boolean'
			|| (typeof part === 'number' && Number.isFinite(part))
		);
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
