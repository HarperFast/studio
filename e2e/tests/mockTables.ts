import { type Operation, Refusal } from './mockStudio';

export type Row = { id: string } & Record<string, unknown>;
type Attribute = { attribute: string; type?: string; is_primary_key?: true; indexed?: true };
/** Without `attributes` a table has no schema, and declares whatever its rows carry. */
type Table = { attributes?: Attribute[]; rows: Row[] };
type Condition = { search_attribute: string; search_type: string; search_value: unknown };
/** A relationship is asked for by name, with what to bring of the record whose key is in `<name>Id`. */
type Wanted = string | { name: string; select: string[] };
type TableOperation = {
	database: string;
	table: string;
	records: Row[];
	ids: string[];
	hash_values: string[];
	get_attributes?: Wanted[];
	search_attribute?: string;
	search_value: unknown;
	conditions: Condition[];
	sort?: { attribute: string; descending: boolean };
	offset?: number;
	limit?: number;
};

export const productsTable = (rows: Row[]): Table => ({
	attributes: [
		{ attribute: 'name', type: 'String', indexed: true },
		{ attribute: 'stock', type: 'Int' },
		{ attribute: 'note', type: 'String' },
	],
	rows,
});

export const threePagesOfProducts = (): Row[] =>
	Array.from({ length: 45 }, (_, index) => ({
		id: `prod-${String(index + 1).padStart(2, '0')}`,
		name: `Product ${index + 1}`,
		stock: index,
	}));

const idsOf = (rows: Row[]) => rows.map(({ id }) => id);
/** A missing value comes before every other. */
const compare = (a: unknown, b: unknown) =>
	a == null || b == null ? Number(a != null) - Number(b != null) : Number(a > b) - Number(a < b);

const comparisons: Record<string, (stored: unknown, sought: unknown) => boolean> = {
	anything: () => true,
	equals: (stored, sought) => stored === sought,
	greater_than: (stored, sought) => compare(stored, sought) > 0,
	starts_with: (stored, sought) => typeof stored === 'string' && stored.startsWith(String(sought)),
};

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

const declared = (table: Table, name: string) => attributesOf(table).find(({ attribute }) => attribute === name);

/**
 * What `rows` of a table in `tables` bring. With a schema, `'*'` brings a record as it is stored. Any other read brings
 * each attribute, null where the record lacks it. A relationship named after a leading `'*'` is left out.
 */
function read(tables: Record<string, Table>, table: Table, rows: Row[], wanted: Wanted[], searched: string[] = []) {
	const names = wanted.map(one => typeof one === 'string' ? one : one.name);
	const unknown = [...searched, ...names].find(name => name !== '*' && !declared(table, name));
	if (unknown) {
		return new Refusal(400, `unknown attribute '${unknown}'`);
	}
	const bring = (row: Row, one: Wanted): object => {
		if (typeof one !== 'string') {
			const related = tables[declared(table, one.name)!.type!].rows.find(({ id }) => id === row[`${one.name}Id`]);
			return { [one.name]: related ? Object.fromEntries(one.select.map(name => [name, related[name]])) : null };
		}
		if (one !== '*') {
			return { [one]: row[one] ?? null };
		}
		return table.attributes
			? row
			: Object.fromEntries(attributesOf(table).map(({ attribute }) => [attribute, row[attribute] ?? null]));
	};
	const brought = wanted[0] === '*' ? ['*'] : wanted;
	return rows.map(row => Object.assign({}, ...brought.map(one => bring(row, one))));
}

/** What Harper 5.4.6 answers for `databases`, each holding tables by name. A write changes the tables passed in. */
export function tablesInHarper(databases: Record<string, Record<string, Table>>) {
	const describe = (schema: string, name: string, counted: boolean) => ({
		schema,
		name,
		primary_key: 'id',
		audit: true,
		schema_defined: Boolean(databases[schema][name].attributes),
		attributes: attributesOf(databases[schema][name]),
		record_count: counted ? databases[schema][name].rows.length : undefined,
	});
	const onTable =
		(answer: (table: Table, operation: TableOperation) => unknown, missing = 404) => (operation: Operation) => {
			const request = operation as Operation & TableOperation;
			const tables = databases[request.database];
			if (!tables) {
				return new Refusal(missing, `database '${request.database}' does not exist`);
			}
			if (!tables[request.table]) {
				return request.operation === 'search_by_conditions'
					? new Refusal(400, `Table ${request.table} not found`)
					: new Refusal(missing, `Table '${request.database}.${request.table}' does not exist`);
			}
			return answer(tables[request.table], request);
		};
	const search = (conditionsOf: (operation: TableOperation) => Condition[] | Refusal) =>
		onTable((table, operation) => {
			const { database, get_attributes = ['*'], sort, offset = 0, limit } = operation;
			const conditions = conditionsOf(operation);
			if (conditions instanceof Refusal) {
				return conditions;
			}
			const badNumber = refusedNumber('limit', limit ?? 1, 1) ?? refusedNumber('offset', offset, 0);
			if (badNumber) {
				return new Refusal(400, badNumber);
			}
			const searched = conditions.map(({ search_attribute }) => search_attribute);
			const { attribute, descending } = sort ?? { attribute: searched[0], descending: false };
			if (sort && !declared(table, attribute)) {
				return new Refusal(404, `${attribute} is not a defined attribute`);
			}
			const found = table.rows
				.filter(row =>
					conditions.every(({ search_attribute, search_type, search_value }) =>
						comparisons[search_type](row[search_attribute], search_value)
					)
				)
				.sort((a, b) => compare(a[attribute], b[attribute]) * (descending ? -1 : 1));
			return read(databases[database], table, found.slice(offset, limit && offset + limit), get_attributes, searched);
		});

	return {
		describe_all: ({ skip_record_count }: Operation) =>
			Object.fromEntries(
				Object.entries(databases).map(([schema, tables]) => [
					schema,
					Object.fromEntries(Object.keys(tables).map(name => [name, describe(schema, name, !skip_record_count)])),
				]),
			),
		describe_table: onTable((_table, { database, table: name }) => describe(database, name, true)),
		search_by_value: search(({ search_attribute, search_value }) =>
			search_attribute
				? [{ search_attribute, search_type: search_value === '*' ? 'anything' : 'equals', search_value }]
				: new Refusal(400, "'attribute' is required")
		),
		search_by_conditions: search(({ conditions }) =>
			conditions.length ? conditions : new Refusal(400, "'conditions' must contain at least 1 items")
		),
		search_by_id: onTable((table, { database, ids, get_attributes }) =>
			get_attributes
				? read(databases[database], table, table.rows.filter(({ id }) => ids.includes(id)), get_attributes)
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
