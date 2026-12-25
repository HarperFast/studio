import { useInstanceClientIdParams } from '@/config/useInstanceClient';
import { declaredRelationships } from '@/features/instance/databases/functions/describedTable';
import { fetchSchemaRelationships } from '@/features/instance/databases/functions/schemaRelationships';
import {
	buildExportGetAttributes,
	exportedRecords,
	tableCsvBlob,
	tableCsvColumns,
} from '@/features/instance/databases/functions/tableCsv';
import { tableJsonBlob } from '@/features/instance/databases/functions/tableJson';
import { InstanceDatabaseTableMap, InstanceTable } from '@/integrations/api/api.patch';
import { getSearchByConditions, SearchFilter } from '@/integrations/api/instance/database/getSearchByConditions';
import { getSearchByValue } from '@/integrations/api/instance/database/getSearchByValue';
import { startActivity } from '@/lib/activity/activityStore';
import { settleWithError } from '@/lib/activity/settleWithError';
import { useQueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { useCallback, useState } from 'react';

export type TableExportFormat = 'csv' | 'json';

interface ExportTableParams {
	format: TableExportFormat;
	databaseName: string;
	tableName: string;
	primaryKey: string;
	/** Defaults to primary-key order (natural order) when omitted. */
	sort?: { attribute: string; descending: boolean };
	/** When provided, exports the filtered result set; otherwise the whole table. */
	conditions?: SearchFilter[] | null;
	/** The user agreed that `conditions` may read every record. */
	allowFullScan?: boolean;
	/** Read with `include_computed`: its attributes are the file's first columns, in this order. */
	instanceTable?: InstanceTable;
	databaseTables?: InstanceDatabaseTableMap;
}

const FORMAT_LABELS: Record<TableExportFormat, string> = { csv: 'CSV', json: 'JSON' };

/**
 * Shared "download this table" plumbing, lifted out of the table view so both the right-pane toolbar
 * (which passes the active filters/sort) and the tree context menu (which exports the whole table) can
 * trigger it. Both formats read every matching record as JSON in one request; CSV is written here so
 * that it holds every property any record carries, and JSON is Harper's answer as it came (see
 * DESIGN.md).
 */
export function useExportTable() {
	const instanceParams = useInstanceClientIdParams();
	const queryClient = useQueryClient();
	const [isExporting, setIsExporting] = useState(false);

	const exportTable = useCallback(
		async (
			{ format, databaseName, tableName, primaryKey, sort, conditions, allowFullScan, instanceTable, databaseTables }:
				ExportTableParams,
		) => {
			const activity = startActivity({
				title: `Exporting ${databaseName}.${tableName} as ${FORMAT_LABELS[format]}`,
				detail: primaryKey ? 'Reading the records.' : undefined,
				readOnly: true,
			});
			if (!primaryKey) {
				activity.fail({ detail: "Studio found no primary key on this table, so it can't read the records in order." });
				return;
			}
			setIsExporting(true);
			try {
				const base = {
					...instanceParams,
					databaseName,
					tableName,
					sort: sort ?? { attribute: primaryKey, descending: false },
					pageIndex: 0,
					pageSize: 1_000_000,
					onlyIfCached: false,
					getAttributes: buildExportGetAttributes(instanceTable),
					// Text, so an integer too large for a double keeps its digits.
					responseType: 'text' as const,
				};
				const read = conditions?.length
					? getSearchByConditions<unknown>({ ...base, conditions, allowFullScan })
					: getSearchByValue<unknown>({ ...base, searchAttribute: primaryKey });
				let blob: Blob;
				if (format === 'json') {
					blob = tableJsonBlob((await read).data);
				} else {
					const [records, schemaRelationshipMap] = await Promise.all([
						// Parsed where it arrives, so nothing holds the response text once the records exist.
						read.then(({ data }) => {
							activity.update({ detail: 'Preparing the file.' });
							return exportedRecords(data);
						}),
						// Describe can report a declared relationship as a plain attribute; it stays out of the file.
						fetchSchemaRelationships(queryClient, instanceParams),
					]);
					const columns = tableCsvColumns(
						records,
						instanceTable,
						databaseTables,
						declaredRelationships(schemaRelationshipMap, databaseName, tableName),
					);
					blob = tableCsvBlob(records, columns);
				}
				if (!activity.isListed()) {
					return;
				}
				const url = URL.createObjectURL(blob);
				const downloadLink = document.createElement('a');
				downloadLink.href = url;
				downloadLink.setAttribute('download', `${databaseName}.${tableName}.${new Date().toISOString()}.${format}`);
				downloadLink.click();
				// Defer revocation: revoking synchronously can cancel the download before some browsers
				// (Firefox, iOS Safari) have started fetching the blob.
				setTimeout(() => URL.revokeObjectURL(url), 1000);
				activity.succeed({ detail: 'Your browser is downloading the file.' });
			} catch (err) {
				settleWithError(activity, withParsedAnswer(err));
			} finally {
				setIsExporting(false);
			}
		},
		[instanceParams, queryClient],
	);

	return { exportTable, isExporting };
}

/** The records are asked for as text, so a refusal's JSON arrives unparsed too. */
function withParsedAnswer(error: unknown): unknown {
	if (isAxiosError(error) && error.response && typeof error.response.data === 'string') {
		try {
			const answer: unknown = JSON.parse(error.response.data);
			const { title, error: reason, message } = Object(answer);
			// `describeError` can read these. Anything else says more as the text it came as.
			if (typeof answer === 'string' || (title && typeof title === 'string') || reason || message) {
				error.response.data = answer;
			}
		} catch {
			// Not JSON, such as a proxy's plain text: shown as it came.
		}
	}
	return error;
}
