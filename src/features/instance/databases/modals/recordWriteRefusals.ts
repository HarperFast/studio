import { containsNonJsonValue } from '@/features/instance/databases/functions/changedRecordAttributes';
import type { RecordEncoding } from '@/integrations/api/instance/database/recordEncoding';
import { toast } from 'sonner';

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
