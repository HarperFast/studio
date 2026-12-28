import { type Operation, Refusal } from './mockStudio';

export type Row = { id: string } & Record<string, unknown>;
type Attribute = { attribute: string; type?: string; is_primary_key?: true; indexed?: true };
/** Without `attributes` a table has no schema, and declares whatever its rows carry. */
type Table = { attributes?: Attribute[]; rows: Row[] };
type TableOperation = {
	database: string;
	table: string;
	records: Row[];
	ids: string[];
	hash_values: string[];
	get_attributes?: string[];
	search_attribute?: string;
	search_value: unknown;
	sort?: { attribute: string; descending: boolean };
	offset?: number;
	limit?: number;
};

const idsOf = (rows: Row[]) => rows.map(({ id }) => id);
/** A missing value comes before every other. */
const compare = (a: unknown, b: unknown) =>
	a == null || b == null ? Number(a != null) - Number(b != null) : Number(a > b) - Number(a < b);

const refusedNumber = (name: string, value: number, least: number) => {
	if (!Number.isInteger(value)) {
		return `'${name}' must be an integer`;
	}
	return value < least ? `'${name}' must be greater than or equal to ${least}` : undefined;
};

const attributesOf = ({ attributes, rows }: Table): Attribute[] => [
	{ attribute: 'id', type: 'ID', is_primary_key: true },
	...attributes
		?? [...new Set(rows.flatMap(Object.keys))].filter(name => name !== 'id').map(attribute => ({ attribute })),
];

const declares = (table: Table, name: string) => attributesOf(table).some(({ attribute }) => attribute === name);

/** With a schema, `'*'` brings a record as it is stored. Any other read brings each attribute, null where the record lacks it. */
function read(table: Table, rows: Row[], get_attributes: string[], searched = '*') {
	const unknown = [searched, ...get_attributes].find(name => name !== '*' && !declares(table, name));
	if (unknown) {
		return new Refusal(400, `unknown attribute '${unknown}'`);
	}
	const everything = get_attributes.includes('*');
	if (everything && table.attributes) {
		return rows;
	}
	const names = everything ? attributesOf(table).map(({ attribute }) => attribute) : get_attributes;
	return rows.map(row => Object.fromEntries(names.map(name => [name, row[name] ?? null])));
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
			const { search_attribute, search_value, get_attributes = ['*'], sort, offset = 0, limit } = operation;
			if (!search_attribute) {
				return new Refusal(400, "'attribute' is required");
			}
			const badNumber = refusedNumber('limit', limit ?? 1, 1) ?? refusedNumber('offset', offset, 0);
			if (badNumber) {
				return new Refusal(400, badNumber);
			}
			const { attribute, descending } = sort ?? { attribute: search_attribute, descending: false };
			if (sort && !declares(table, attribute)) {
				return new Refusal(404, `${attribute} is not a defined attribute`);
			}
			const found = table.rows
				.filter(row => search_value === '*' || row[search_attribute] === search_value)
				.sort((a, b) => compare(a[attribute], b[attribute]) * (descending ? -1 : 1));
			return read(table, found.slice(offset, limit && offset + limit), get_attributes, search_attribute);
		}),
		search_by_id: onTable((table, { ids, get_attributes }) =>
			get_attributes
				? read(table, table.rows.filter(({ id }) => ids.includes(id)), get_attributes)
				: new Refusal(400, "'get_attributes' is required")
		),
		insert: onTable(({ rows }, { records }) => {
			const added: string[] = [];
			const skipped: string[] = [];
			for (const record of records) {
				if (idsOf(rows).includes(record.id)) {
					skipped.push(record.id);
				} else {
					rows.push(record);
					added.push(record.id);
				}
			}
			return {
				message: `inserted ${added.length} of ${records.length} records`,
				inserted_hashes: added,
				skipped_hashes: skipped,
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
