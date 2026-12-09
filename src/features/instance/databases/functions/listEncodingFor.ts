import type { InstanceTable } from '@/integrations/api/api.patch';
import type { RecordEncoding } from '@/integrations/api/instance/database/recordEncoding';

/** Harper can't yet put a Blob in a CBOR answer (harper#127). */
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
