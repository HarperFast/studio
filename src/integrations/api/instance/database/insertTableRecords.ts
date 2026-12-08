import { InstanceClientConfig } from '@/config/instanceClientConfig';
import { useMutation } from '@tanstack/react-query';
import { type ReadBackOption, settleByReadBack } from './readBackWrite';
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

/** An insert whose outcome is unknown is settled by `readBack` when given; see `settleByReadBack`. */
export function useInsertTableRecords() {
	return useMutation({
		mutationFn: ({ readBack, ...params }: InsertTableRecordsData & ReadBackOption) =>
			settleByReadBack(
				() => insertTableRecords(params),
				readBack,
				params.records.length === 1
					? {
						title: "The record wasn't added",
						message: "Harper didn't confirm the insert, and the record isn't stored. You can save it again.",
					}
					: {
						title: "The records weren't added",
						message: "Harper didn't confirm the insert, and none of the records are stored. You can save them again.",
					},
			),
	});
}
