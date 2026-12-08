import { InstanceClientConfig } from '@/config/instanceClientConfig';
import { useMutation } from '@tanstack/react-query';
import { postOperation, type RecordEncoding } from './recordEncoding';

interface InsertTableRecordsData extends InstanceClientConfig {
	databaseName: string;
	tableName: string;
	records: object[];
	encoding?: RecordEncoding;
}

export interface InsertTableRecordsResponse {
	message: string;
	inserted_hashes: string[];
	skipped_hashes: string[];
}

export async function insertTableRecords(
	{ databaseName, tableName, records, instanceClient, encoding }: InsertTableRecordsData,
) {
	const { data } = await postOperation<InsertTableRecordsResponse>(instanceClient, {
		operation: 'insert',
		database: databaseName,
		table: tableName,
		records: records,
	}, encoding);
	return data;
}

export function useInsertTableRecords() {
	return useMutation({
		mutationFn: insertTableRecords,
	});
}
