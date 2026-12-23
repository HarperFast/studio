import { type Operation, Refusal } from './mockStudio';

export type Row = { id: string } & Record<string, unknown>;
type Attribute = { attribute: string; type?: string; is_primary_key?: true; indexed?: true };
/** Without `attributes` a table has no schema, and declares whatever its rows carry. */
type Table = { attributes?: Attribute[]; rows: Row[] };
/** Everything that Studio asks of a table; each operation sends the part it needs. */
type TableOperation = {
	database: string;
	table: string;
	records: Row[];
	ids: string[];
	hash_values: string[];
	get_attributes?: string[];
	search_attribute: string;
	search_value: unknown;
	sort?: { attribute: string; descending: boolean };
	offset?: number;
	limit?: number;
};

const idsOf = (rows: Row[]) => rows.map(({ id }) => id);
const compare = (a: unknown, b: unknown) => Number(a! > b!) - Number(a! < b!);

const attributesOf = ({ attributes, rows }: Table): Attribute[] => [
	{ attribute: 'id', type: 'ID', is_primary_key: true },
	...attributes
		?? [...new Set(rows.flatMap(Object.keys))].filter(name => name !== 'id').map(attribute => ({ attribute })),
];

/** Only `'*'` brings the properties that a record has and its table doesn't declare. */
function read(table: Table, rows: Row[], { search_attribute, get_attributes = ['*'] }: Partial<TableOperation>) {
	const known = ['*', ...attributesOf(table).map(({ attribute }) => attribute)];
	const unknown = [search_attribute ?? 'id', ...get_attributes].find(name => !known.includes(name));
	if (unknown) {
		return new Refusal(400, `unknown attribute '${unknown}'`);
	}
	return get_attributes.includes('*')
		? rows
		: rows.map(row => Object.fromEntries(get_attributes.map(name => [name, row[name] ?? null])));
}

/** What Harper 5.4.6 answers for `databases`, each holding tables by name. A write changes the tables passed in. */
export function tablesInHarper(databases: Record<string, Record<string, Table>>) {
	const describe = (schema: string, name: string) => ({
		schema,
		name,
		primary_key: 'id',
		audit: true,
		schema_defined: Boolean(databases[schema][name].attributes),
		attributes: attributesOf(databases[schema][name]),
		record_count: databases[schema][name].rows.length,
	});
	const onTable =
		(answer: (table: Table, operation: TableOperation) => unknown, missing = 404) => (operation: Operation) => {
			const request = operation as Operation & TableOperation;
			const tables = databases[request.database];
			if (!tables) {
				return new Refusal(missing, `database '${request.database}' does not exist`);
			}
			return tables[request.table]
				? answer(tables[request.table], request)
				: new Refusal(missing, `Table '${request.database}.${request.table}' does not exist`);
		};

	return {
		describe_all: () =>
			Object.fromEntries(
				Object.entries(databases).map(([schema, tables]) => [
					schema,
					Object.fromEntries(Object.keys(tables).map(name => [name, describe(schema, name)])),
				]),
			),
		describe_table: onTable((_table, { database, table: name }) => describe(database, name)),
		search_by_value: onTable((table, operation) => {
			const { search_attribute, search_value, sort, offset = 0, limit = Infinity } = operation;
			const { attribute, descending } = sort ?? { attribute: search_attribute, descending: false };
			const found = table.rows
				.filter(row => search_value === '*' || row[search_attribute] === search_value)
				.sort((a, b) => compare(a[attribute], b[attribute]) * (descending ? -1 : 1));
			return read(table, found.slice(offset, offset + limit), operation);
		}),
		search_by_id: onTable((table, operation) =>
			read(table, table.rows.filter(({ id }) => operation.ids.includes(id)), operation)
		),
		insert: onTable(({ rows }, { records }) => {
			const stored = idsOf(rows);
			const added = records.filter(({ id }) => !stored.includes(id));
			rows.push(...added);
			return {
				message: `inserted ${added.length} of ${records.length} records`,
				inserted_hashes: idsOf(added),
				skipped_hashes: idsOf(records).filter(id => stored.includes(id)),
			};
		}, 400),
		update: onTable(({ rows }, { records }) => {
			const stored = idsOf(rows);
			const updated = records.filter(({ id }) => stored.includes(id));
			for (const record of updated) {
				const at = stored.indexOf(record.id);
				rows[at] = { ...rows[at], ...record };
			}
			return {
				message: `updated ${updated.length} of ${records.length} records`,
				update_hashes: idsOf(updated),
				skipped_hashes: idsOf(records).filter(id => !stored.includes(id)),
			};
		}, 400),
		put: onTable(({ rows }, { records }) => {
			for (const record of records) {
				const at = idsOf(rows).indexOf(record.id);
				rows[at < 0 ? rows.length : at] = record;
			}
			return { message: `put ${records.length} of ${records.length} records`, put_hashes: idsOf(records) };
		}, 400),
		delete: onTable(({ rows }, { hash_values: ids }) => {
			rows.splice(0, rows.length, ...rows.filter(({ id }) => !ids.includes(id)));
			return {
				message: `${ids.length} of ${ids.length} ${ids.length === 1 ? 'record' : 'records'} successfully deleted`,
				deleted_hashes: ids,
				skipped_hashes: [],
			};
		}),
		create_table: ({ database, table }: Operation) => {
			databases[String(database)] = { ...databases[String(database)], [String(table)]: { rows: [] } };
			return { message: `table '${database}.${table}' successfully created.` };
		},
		drop_table: onTable((_table, { database, table: name }) => {
			delete databases[database][name];
			return { message: `successfully deleted table '${database}.${name}'` };
		}),
	};
}
