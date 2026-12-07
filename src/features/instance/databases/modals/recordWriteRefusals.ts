import { containsNonJsonValue } from '@/features/instance/databases/functions/changedRecordAttributes';
import type { RecordEncoding } from '@/integrations/api/instance/database/recordEncoding';
import { toast } from 'sonner';
import { MAX_RECORD_DEPTH } from './recordLiteral';

export function listed(attributes: readonly string[]): string {
	return attributes.join(', ');
}

/**
 * Through Fabric's proxy the write is JSON, so a value JSON can't carry would be stored as something else.
 * Says which attributes hold one, and returns true when the write must not go.
 */
export function refuseValuesJsonCantCarry(
	encoding: RecordEncoding,
	records: readonly Record<string, unknown>[],
	attributesOf: (record: Record<string, unknown>) => string[] = Object.keys,
): boolean {
	if (encoding !== 'json') {
		return false;
	}
	const attributes = [
		...new Set(
			records.flatMap((record) => attributesOf(record).filter((attribute) => containsNonJsonValue(record[attribute]))),
		),
	];
	if (!attributes.length) {
		return false;
	}
	toast.error(`${listed(attributes)} can't be saved over this connection`, {
		description:
			"This instance is reached through Fabric's proxy, which carries records as JSON, so a Date, Map, binary, BigInt or undefined value would be stored as something else. Use a JSON value instead.",
	});
	return true;
}

/**
 * Over JSON a BigInt past 2^53 reads back rounded, and a removal rewrites the whole record from that read,
 * so it would store the rounded number. Returns true when the write must not go.
 */
export function refuseRoundedNumbers(encoding: RecordEncoding, records: readonly Record<string, unknown>[]): boolean {
	if (encoding !== 'json') {
		return false;
	}
	const attributes = [
		...new Set(records.flatMap((record) => Object.keys(record).filter((key) => holdsRoundedNumber(record[key], 0)))),
	];
	if (!attributes.length) {
		return false;
	}
	toast.error(`Removing an attribute would round ${listed(attributes)}`, {
		description:
			"This instance is reached through Fabric's proxy, which carries records as JSON, so a number past 2^53 may already have been rounded on the way here. Removing an attribute rewrites the whole record, which would store the rounded value. Set the value to null instead of removing it.",
	});
	return true;
}

function holdsRoundedNumber(value: unknown, depth: number): boolean {
	if (typeof value === 'number') {
		return Number.isInteger(value) && !Number.isSafeInteger(value);
	}
	if (value === null || typeof value !== 'object' || depth > MAX_RECORD_DEPTH) {
		return false;
	}
	return Object.values(value).some((item) => holdsRoundedNumber(item, depth + 1));
}

/**
 * Studio can only write a Blob as text/plain (Harper's `resources/Table.ts` turns a string or a Buffer into
 * one), so binary in a Blob attribute would be stored labeled as text. Returns true when the write must not go.
 */
export function refuseBinaryBlobs(
	records: readonly Record<string, unknown>[],
	blobAttributes: readonly string[],
): boolean {
	const binary = blobAttributes.filter((attribute) =>
		records.some((record) => Object.hasOwn(record, attribute) && record[attribute] instanceof Uint8Array)
	);
	if (!binary.length) {
		return false;
	}
	toast.error(`${listed(binary)} can't take binary here`, {
		description: `Studio can only write a Blob as text/plain, so binary would be stored labeled as text. Write ${
			binary.length === 1 ? 'it' : 'them'
		} as a string instead.`,
	});
	return true;
}
