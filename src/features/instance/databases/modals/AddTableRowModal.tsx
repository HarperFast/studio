import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useInstanceClientIdParams } from '@/config/useInstanceClient';
import { browsePrimaryKey } from '@/features/instance/databases/functions/formatBrowseDataTableHeader';
import { isCompositeKey } from '@/features/instance/databases/functions/isCompositeKey';
import { judgeInsertReadBack, SERVER_OWNED_ATTRIBUTES } from '@/features/instance/databases/functions/readBackVerdict';
import { isSyntheticAttribute } from '@/features/instance/databases/functions/relationshipAttributes';
import { SchemaRelationship } from '@/features/instance/databases/functions/schemaRelationships';
import { useMonacoTheme } from '@/hooks/useMonacoTheme';
import { InstanceAttribute, InstanceDatabaseTableMap, InstanceTable } from '@/integrations/api/api.patch';
import { searchById } from '@/integrations/api/instance/database/getSearchById';
import { UNREADABLE_WRITE_MESSAGE } from '@/integrations/api/instance/database/incompleteWrite';
import { useInsertTableRecords } from '@/integrations/api/instance/database/insertTableRecords';
import {
	CONFIRMED_BY_READ_BACK,
	describeConfirmedByReadBack,
	READ_BACK_TIMEOUT_MS,
	readBackableKeys,
	refreshesTableAfter,
} from '@/integrations/api/instance/database/readBackWrite';
import {
	preloadRecordCodec,
	type RecordEncoding,
	recordEncodingFor,
} from '@/integrations/api/instance/database/recordEncoding';
import { Editor } from '@/lib/monaco/MonacoEditor';
import { RECORD_LITERAL_LANGUAGE_ID } from '@/lib/monaco/recordLiteralLanguage';
import { pluralize } from '@/lib/pluralize';
import type { EditorProps, OnMount } from '@monaco-editor/react';
import { Save, TerminalIcon } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { describeRecordJsonError } from './recordEditorJson';
import { useRecordJsonErrorMarker } from './recordJsonErrorMarker';
import { formatRecordLiteral, tryParseRecordLiteral } from './recordLiteral';
import { refuseBinaryBlobs, refuseValuesJsonCantCarry } from './recordWriteRefusals';

export function AddTableRowModal({
	isModalOpen,
	instanceTable,
	databaseTables,
	schemaRelationships,
	setIsModalOpen,
	refreshTable,
}: {
	instanceTable: InstanceTable;
	databaseTables?: InstanceDatabaseTableMap;
	schemaRelationships?: SchemaRelationship[];
	isModalOpen: boolean;
	setIsModalOpen: (open: boolean) => void;
	refreshTable: () => void;
}) {
	const monacoTheme = useMonacoTheme();
	const { mutateAsync: addTableRecords, isPending: isAddTableRecordsPending } = useInsertTableRecords();
	const instanceParams = useInstanceClientIdParams();
	const encoding = useMemo(() => recordEncodingFor(instanceParams.instanceClient), [instanceParams.instanceClient]);
	useEffect(() => {
		if (encoding === 'cbor') {
			preloadRecordCodec();
		}
	}, [encoding]);
	const blobAttributes = useMemo(
		() => instanceTable.attributes.filter(({ type }) => type === 'Blob').map(({ attribute }) => attribute),
		[instanceTable.attributes],
	);

	// Attributes an insert never sets as sent, so the read-back's comparison leaves them out.
	const readBackIgnored = useMemo(
		() => [
			...SERVER_OWNED_ATTRIBUTES,
			...blobAttributes,
			...instanceTable.attributes
				.filter((attribute) => isSyntheticAttribute(attribute, databaseTables, schemaRelationships))
				.map(({ attribute }) => attribute),
		],
		[blobAttributes, instanceTable.attributes, databaseTables, schemaRelationships],
	);

	const [addTableRecordData, setAddTableRecordData] = useState<string>();
	const [madeChanges, setMadeChanges] = useState(false);
	const [skippedHashes, setSkippedHashes] = useState<string[]>([]);
	// A reopened dialog is a new instance; an insert started in the old one must not close it.
	const mounted = useRef(true);
	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);
	const { onEditorMount, showRecordJsonError, clearRecordJsonError } = useRecordJsonErrorMarker();

	const sampleJSON = useMemo(() => {
		const sample: Record<string, unknown> = {};
		for (const attribute of instanceTable.attributes) {
			if (
				attribute.is_primary_key || attribute.attribute === '__createdtime__'
				|| attribute.attribute === '__updatedtime__'
				// Relationship/computed attributes are read-only: the server rejects records that
				// assign them, even with null.
				|| isSyntheticAttribute(attribute, databaseTables, schemaRelationships)
			) {
				continue;
			}
			sample[attribute.attribute] = defaultByAttributeType(attribute.type, encoding);
		}
		return formatRecordLiteral(sample);
	}, [instanceTable, databaseTables, schemaRelationships, encoding]);

	const onSubmitClick = useCallback(() => {
		if (addTableRecordData === undefined) {
			return;
		}
		// The only validation the record editors get. Save is deliberately not gated on it: a
		// disabled button explained nothing (#1600), so a bad record is reported here instead — the
		// reason and its location in a toast, plus a marker on the offending line.
		const parsed = tryParseRecordLiteral(addTableRecordData);
		if (!parsed.ok) {
			toast.error("This record isn't valid", { description: describeRecordJsonError(parsed.error) });
			showRecordJsonError(parsed.error);
			return;
		}
		const records = Array.isArray(parsed.value) ? parsed.value : [parsed.value];
		if (refuseBinaryBlobs(records, blobAttributes) || refuseValuesJsonCantCarry(encoding, records)) {
			return;
		}
		const toastId = toast.loading(`Adding ${records.length} records...`);
		const primaryKey = browsePrimaryKey(instanceTable);
		const keys = records.map((record) => record[primaryKey]);
		// A promise rather than per-call callbacks, which are dropped if the dialog closes before the insert settles.
		addTableRecords({
			...instanceParams,
			databaseName: instanceTable.schema,
			tableName: instanceTable.name,
			records,
			encoding,
			// Only records that carry their key can be looked up; an auto-keyed one could be anywhere in the table.
			readBack: primaryKey && readBackableKeys(keys)
				? async () => {
					const { data } = await searchById(
						instanceParams.instanceClient,
						{ databaseName: instanceTable.schema, tableName: instanceTable.name, ids: keys, encoding },
						{ timeout: READ_BACK_TIMEOUT_MS },
					);
					return judgeInsertReadBack({ answer: data, sent: records, primaryKey, ignored: readBackIgnored });
				}
				: undefined,
		}).then(
			(response) => {
				void refreshTable();
				if (response === CONFIRMED_BY_READ_BACK) {
					if (mounted.current) {
						setIsModalOpen(false);
						setSkippedHashes([]);
					}
					toast.success('Success!', {
						id: toastId,
						description: (
							<>
								<p>Added {pluralize(records.length, 'record', 'records')}</p>
								<p>{describeConfirmedByReadBack(records.length)}</p>
							</>
						),
					});
					return;
				}
				const inserted: unknown = response?.inserted_hashes;
				const skippedAnswer: unknown = response?.skipped_hashes ?? [];
				if (
					!Array.isArray(inserted) || !Array.isArray(skippedAnswer)
					|| !accountsForInsert(inserted, records, primaryKey)
					|| inserted.length + skippedAnswer.length !== records.length
				) {
					toast.warning('Warning!', { id: toastId, description: UNREADABLE_WRITE_MESSAGE });
					return;
				}
				const skipped = skippedAnswer.map(keyText);
				if (mounted.current) {
					if (!skipped.length) {
						setIsModalOpen(false);
					}
					setSkippedHashes(skipped);
				}
				(skipped.length > 0 ? toast.warning : toast.success)(
					skipped.length > 0 ? 'Warning!' : 'Success!',
					{
						id: toastId,
						description: (
							<>
								{inserted.length > 0 && <p>Added {pluralize(inserted.length, 'record', 'records')}</p>}
								{skipped.length > 0
									&& <p>Skipped {pluralize(skipped.length, 'record', 'records')}</p>}
							</>
						),
					},
				);
			},
			// The mutation cache's handler shows the failure. One that may have landed, or that a read-back ruled
			// out, refreshes the table, so the rows behind the dialog are the ones to check before trying again --
			// unless the read-back itself just failed, when the refetch would fail too and bury that toast.
			(error: unknown) => {
				toast.dismiss(toastId);
				if (refreshesTableAfter(error)) {
					void refreshTable();
				}
			},
		);
	}, [
		addTableRecordData,
		addTableRecords,
		blobAttributes,
		encoding,
		instanceParams,
		instanceTable,
		readBackIgnored,
		refreshTable,
		setIsModalOpen,
		showRecordJsonError,
	]);

	const handleEditorDidMount: EditorProps['onMount'] = useCallback<OnMount>((editor, monaco) => {
		onEditorMount(editor, monaco);
		editor?.focus();
	}, [onEditorMount]);

	return (
		<Dialog onOpenChange={setIsModalOpen} open={isModalOpen}>
			{/* NOTE - Is this okay to do for the aria describedby? */}
			<DialogContent
				aria-describedby={undefined}
				resizable
				onEscapeKeyDown={(event) => {
					if (madeChanges) {
						event.preventDefault();
					}
				}}
			>
				<DialogHeader>
					<DialogTitle>Add New {instanceTable.name}</DialogTitle>
				</DialogHeader>
				{(instanceTable?.primary_key ?? instanceTable?.hash_attribute)
					&& (
						<div className="text-sm text-gray-500">
							The primary key for this table is{' '}
							<strong>&ldquo;{instanceTable.primary_key ?? instanceTable.hash_attribute}&rdquo;</strong>, and will
							auto-generate. You may manually add it if you want to specify its value.
						</div>
					)}
				{
					/* Wrapper owns the flex sizing: @monaco-editor/react applies `className` to its inner
				    element, not the layout wrapper, so `flex-1 min-h-0` has to live on a div we control
				    for the editor to shrink with the modal. */
				}
				<div className="flex-1 min-h-0 w-full">
					<Editor
						className="w-full h-full"
						// Worker-free: highlighting without a language worker that a large bulk-insert array pasted
						// here could overflow and crash (studio#1370/#1499).
						language={RECORD_LITERAL_LANGUAGE_ID}
						theme={monacoTheme}
						value={sampleJSON}
						onChange={(updatedValue) => {
							setAddTableRecordData(updatedValue);
							setMadeChanges(true);
							// The marker from the last failed save described a buffer that no longer exists.
							clearRecordJsonError();
						}}
						// Read-only while saving: a success closes the dialog, which would drop later edits.
						options={{ minimap: { enabled: false }, automaticLayout: true, readOnly: isAddTableRecordsPending }}
						onMount={handleEditorDidMount}
					/>
				</div>
				<div className="text-sm text-gray-500">
					<strong>Provide an [array]</strong> if you want to add more than one record at a time.
					{encoding === 'cbor' && (
						<>
							{' '}Write a Date, Map, binary value or BigInt as <Literal>new Date("…")</Literal>,{' '}
							<Literal>new Map([[key, value]])</Literal>, <Literal>Uint8Array.fromHex("…")</Literal> or{' '}
							<Literal>123n</Literal>.
						</>
					)}
				</div>

				{skippedHashes.length > 0 && (
					<Alert className="mt-2">
						<TerminalIcon className="w-4 h-4" />
						<AlertTitle>
							Skipped {skippedHashes.length === 1 ? 'Hash' : 'Hashes'} Detected
						</AlertTitle>
						<AlertDescription className="max-h-36 overflow-auto">
							<ol>
								{skippedHashes.map(hash => <li key={hash}>{hash}</li>)}
							</ol>
						</AlertDescription>
					</Alert>
				)}

				<DialogFooter>
					<div className="flex justify-between w-full">
						<Button
							variant="submit"
							onClick={onSubmitClick}
							accessKey="s"
							// Only "nothing typed yet" disables Save here, which the untouched sample record on
							// screen explains on its own; anything the user has actually edited is submittable,
							// and says why if it can't be inserted.
							disabled={addTableRecordData === undefined || isAddTableRecordsPending}
						>
							<Save />{' '}
							<span>
								<u>S</u>ave Changes
							</span>
						</Button>
					</div>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function Literal({ children }: { children: string }) {
	return <code className="whitespace-nowrap">{children}</code>;
}

/** Over JSON, the forms Harper coerces (an ISO string to a Date, a number to a BigInt); over CBOR, the types themselves. */
function defaultByAttributeType(type: InstanceAttribute['type'], encoding: RecordEncoding) {
	switch (type) {
		case 'Date':
			return encoding === 'cbor' ? new Date() : new Date().toISOString();
		case 'Id':
		case 'ID':
		case 'String':
			return '';
		case 'Boolean':
			return false;
		case 'Int':
		case 'Long':
		case 'Float':
			return 0;
		case 'BigInt':
			return encoding === 'cbor' ? 0n : 0;
		case 'Bytes':
			return encoding === 'cbor' ? new Uint8Array() : null;
		default:
			return null;
	}
}

/**
 * Every `inserted_hashes` entry names a record that was written. A record sent without its primary key comes back
 * as `null` (`undefined` over CBOR): Harper 5 creates it with `Table.create` and then reports
 * `record[Table.primaryKey]`, which the generated key was never written back to
 * (`dataLayer/harperBridge/ResourceBridge.ts`). So an empty entry counts only against a record sent without one.
 */
function accountsForInsert(
	inserted: unknown[],
	records: readonly Record<string, unknown>[],
	primaryKey: string,
): boolean {
	const unreported = inserted.filter((key) => key == null).length;
	const keyless = primaryKey ? records.filter((record) => record[primaryKey] == null).length : 0;
	return unreported <= keyless && inserted.every((key) => key == null || isWrittenKey(key));
}

function isWrittenKey(key: unknown): boolean {
	return typeof key === 'string' || typeof key === 'bigint' || typeof key === 'boolean'
		|| (typeof key === 'number' && Number.isFinite(key)) || isCompositeKey(key);
}

function keyText(key: unknown): string {
	try {
		return String(key);
	} catch {
		return '(unreadable key)';
	}
}
