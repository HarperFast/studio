import type { InstanceTable } from '@/integrations/api/api.patch';
import type { RecordEncoding } from '@/integrations/api/instance/database/recordEncoding';

/**
 * How the grid reads its rows. CBOR keeps keys and integers past 2^53 exact, where JSON rounds them. A table
 * with a Blob attribute, or an array of them, stays on JSON, because Harper can't yet put a Blob in a CBOR
 * answer (harper#127), and so does one whose attributes aren't known yet.
 */
export function listEncodingFor(
	recordEncoding: RecordEncoding,
	instanceTable: Pick<InstanceTable, 'attributes'> | undefined,
): RecordEncoding {
	if (recordEncoding !== 'cbor' || !instanceTable?.attributes) {
		return 'json';
	}
	return instanceTable.attributes.some(({ type, elements }) => type === 'Blob' || elements === 'Blob')
		? 'json'
		: 'cbor';
}
