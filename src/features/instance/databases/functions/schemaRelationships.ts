import { InstanceClientIdConfig } from '@/config/instanceClientConfig';
import { authStore } from '@/features/auth/store/authStore';
import { parseSchema } from '@/features/instance/applications/lib/schema/parseSchema';
import {
	baseTypeName,
	findArg,
	findDirective,
	isListType,
	stringArgValue,
	TableModel,
} from '@/features/instance/applications/lib/schema/types';
import { getComponentFile } from '@/integrations/api/instance/applications/getComponentFile';
import { APIDirectoryEntry, APIFileEntry, getComponents } from '@/integrations/api/instance/applications/getComponents';
import { isCancelledError, type Query, type QueryClient, queryOptions } from '@tanstack/react-query';

/**
 * Relationship declared in a component's `schema.graphql`.
 *
 * Harper 5.1 omits relationship attributes from `describe_table` entirely (they are runtime-only,
 * never persisted to the attribute registry), so on those servers the schema files are the only
 * place browse can learn that relationships exist — and they carry more than describe ever did:
 * the exact `@relationship(from:/to:)` key mappings.
 */
export interface SchemaRelationship {
	attribute: string;
	relatedTableName: string;
	isToMany: boolean;
	/** `@relationship(from:)` — the attribute on this table storing the related key(s). */
	from?: string;
	/** `@relationship(to:)` — the attribute on the related table pointing back at this table. */
	to?: string;
}

/** database → table → relationships declared for that table. */
export type SchemaRelationshipMap = Record<string, Record<string, SchemaRelationship[]>>;

/** As `?open=` in the Applications editor addresses a file. */
export interface SchemaFile {
	project: string;
	file: string;
}

export type SchemaTableFileMap = Record<string, Record<string, SchemaFile[]>>;

interface SchemaTable {
	table: TableModel;
	tableName: string;
	database: string;
}

interface ComponentSchema extends SchemaFile {
	tables: SchemaTable[];
}

const DEFAULT_DATABASE = 'data';
/** Backstop against pathological component trees; a real instance has a handful of schemas. */
const MAX_SCHEMA_FILES = 25;

function getComponentSchemasQueryOptions(params: InstanceClientIdConfig) {
	return queryOptions({
		queryKey: [params.entityId, 'component-schemas'] as const,
		staleTime: 60_000,
		retry: false,
		structuralSharing: false,
		queryFn: async (): Promise<ComponentSchema[]> => {
			// Best-effort: browse must keep working for users who can't read component files
			// (or on servers without these operations), so any failure yields no sources.
			try {
				const tree = await getComponents(params);
				const files = collectGraphqlFiles(tree).slice(0, MAX_SCHEMA_FILES);
				const sources = await Promise.all(
					files.map((schemaFile) =>
						getComponentFile({ ...params, ...schemaFile })
							.then(({ message }) =>
								typeof message === 'string' ? { ...schemaFile, tables: schemaTables(message) } : undefined
							)
							.catch(() => undefined)
					),
				);
				return sources.filter((source) => source !== undefined);
			} catch {
				return [];
			}
		},
	});
}

export function getSchemaRelationshipsQueryOptions(params: InstanceClientIdConfig & { enabled?: boolean }) {
	return queryOptions({
		queryKey: [params.entityId, 'schema-relationships'] as const,
		staleTime: 60_000,
		retry: false,
		// Structural sharing would rebuild changed levels as plain objects, where a `__proto__` key
		// sets the prototype instead of staying an entry.
		structuralSharing: false,
		enabled: params.enabled !== false,
		queryFn: async ({ client }): Promise<SchemaRelationshipMap> =>
			relationshipMap(
				(await client.fetchQuery(getComponentSchemasQueryOptions(params))).flatMap(({ tables }) => tables),
			),
	});
}

/**
 * For a read outside a query, which `invalidateComponentSchemas` would otherwise fail by cancelling it, or answer with the
 * map it reverts to. Such a read is asked again, in the same session only. One cancelled for another reason, such as a
 * sign-out clearing the cache, is not. Each extra read needs another change during the last one, so the loop ends.
 */
export async function fetchSchemaRelationships(queryClient: QueryClient, params: InstanceClientIdConfig) {
	const options = getSchemaRelationshipsQueryOptions(params);
	const signOutGeneration = authStore.getSignOutGeneration(params.entityId);
	for (;;) {
		const changesBefore = schemaChanges;
		try {
			const map = await queryClient.fetchQuery(options);
			if (schemaChanges === changesBefore) {
				return map;
			}
		} catch (error) {
			if (!isCancelledError(error) || schemaChanges === changesBefore) {
				throw error;
			}
		}
		if (authStore.getSignOutGeneration(params.entityId) !== signOutGeneration) {
			throw new Error('The session ended before the schemas were read.');
		}
	}
}

export function getSchemaTableFilesQueryOptions(params: InstanceClientIdConfig & { enabled?: boolean }) {
	return queryOptions({
		queryKey: [params.entityId, 'schema-table-files'] as const,
		staleTime: 60_000,
		retry: false,
		structuralSharing: false,
		enabled: params.enabled !== false,
		queryFn: async ({ client }): Promise<SchemaTableFileMap> =>
			tableFileMap(await client.fetchQuery(getComponentSchemasQueryOptions(params))),
	});
}

let schemaChanges = 0;

const SCHEMA_QUERIES: ReadonlySet<unknown> = new Set([
	'component-schemas',
	'schema-relationships',
	'schema-table-files',
]);

/**
 * Call after Studio changes component files. Every instance's and cluster's schemas go stale, not only the page's: a
 * replicated write changes the files of each member, and which cached entities those are isn't known here. Only a read
 * Browse is observing runs again at once. The maps read the schemas through `fetchQuery`, which would hand back schemas
 * still fresh by their `staleTime`, so all three go stale together. A read in flight was sent before the change, so it
 * is cancelled rather than left to land as current.
 */
export async function invalidateComponentSchemas(queryClient: QueryClient) {
	schemaChanges += 1;
	const filters = { predicate: ({ queryKey }: Query) => SCHEMA_QUERIES.has(queryKey[1]) };
	await queryClient.cancelQueries(filters);
	return queryClient.invalidateQueries(filters);
}

export function isSchemaFile(file: string) {
	return file.endsWith('.graphql');
}

function collectGraphqlFiles(root: APIDirectoryEntry | undefined): Array<{ project: string; file: string }> {
	const files: Array<{ project: string; file: string }> = [];
	for (const component of root?.entries ?? []) {
		if (!('entries' in component)) {
			continue;
		}
		const walk = (entries: Array<APIDirectoryEntry | APIFileEntry>, prefix: string) => {
			for (const entry of entries) {
				if ('entries' in entry) {
					walk(entry.entries, `${prefix}${entry.name}/`);
				} else if (isSchemaFile(entry.name)) {
					files.push({ project: component.name, file: `${prefix}${entry.name}` });
				}
			}
		};
		walk(component.entries, '');
	}
	return files;
}

/** For tests: production builds this map from the shared component-schemas query. */
export function parseSchemaRelationships(sources: string[]): SchemaRelationshipMap {
	return relationshipMap(sources.flatMap(schemaTables));
}

function relationshipMap(declaredTables: readonly SchemaTable[]): SchemaRelationshipMap {
	interface ParsedTable {
		typeName: string;
		tableName: string;
		database: string;
		relationships: Array<Omit<SchemaRelationship, 'relatedTableName'> & { relatedTypeName: string }>;
	}
	const tables: ParsedTable[] = [];
	for (const { table, tableName, database } of declaredTables) {
		const relationships: ParsedTable['relationships'] = [];
		for (const field of table.fields) {
			const relationship = findDirective(field.directives, 'relationship');
			if (!relationship) {
				continue;
			}
			relationships.push({
				attribute: field.name,
				relatedTypeName: baseTypeName(field.type),
				isToMany: isListType(field.type),
				from: stringArgValue(findArg(relationship, 'from')?.value),
				to: stringArgValue(findArg(relationship, 'to')?.value),
			});
		}
		tables.push({ typeName: table.typeName, tableName, database, relationships });
	}

	// Without a prototype, a database or table named `__proto__` or `constructor` is an ordinary key
	// rather than a write into Object.prototype or onto Object itself.
	const map: SchemaRelationshipMap = Object.create(null);
	for (const table of tables) {
		if (!table.relationships.length) {
			continue;
		}
		const resolved: SchemaRelationship[] = [];
		for (const { relatedTypeName, ...relationship } of table.relationships) {
			// Related types live in the same database; resolve the GraphQL type name to the
			// (possibly @table(table:)-renamed) table name.
			const related = tables.find((candidate) =>
				candidate.typeName === relatedTypeName && candidate.database === table.database
			);
			if (related) {
				resolved.push({ ...relationship, relatedTableName: related.tableName });
			}
		}
		if (resolved.length) {
			(map[table.database] ??= Object.create(null))[table.tableName] = resolved;
		}
	}
	return map;
}

/**
 * For tests: production builds this map from the shared component-schemas query. A table can be declared
 * in more than one file, so every file is kept, in the order the component tree lists them.
 */
export function parseSchemaTableFiles(
	sources: ReadonlyArray<SchemaFile & { source: string }>,
): SchemaTableFileMap {
	return tableFileMap(sources.map(({ project, file, source }) => ({ project, file, tables: schemaTables(source) })));
}

function tableFileMap(schemas: readonly ComponentSchema[]): SchemaTableFileMap {
	const map: SchemaTableFileMap = Object.create(null);
	for (const { project, file, tables } of schemas) {
		for (const { tableName, database } of tables) {
			const files = ((map[database] ??= Object.create(null))[tableName] ??= []);
			if (!files.some((existing) => existing.project === project && existing.file === file)) {
				files.push({ project, file });
			}
		}
	}
	return map;
}

function schemaTables(source: string): SchemaTable[] {
	const { document, ok } = parseSchema(source);
	if (!ok) {
		return [];
	}
	const tables: SchemaTable[] = [];
	for (const segment of document.segments) {
		if (segment.kind !== 'table') {
			continue;
		}
		const { table } = segment;
		const tableDirective = findDirective(table.directives, 'table');
		tables.push({
			table,
			tableName: stringArgValue(findArg(tableDirective, 'table')?.value) ?? table.typeName,
			database: stringArgValue(findArg(tableDirective, 'database')?.value) ?? DEFAULT_DATABASE,
		});
	}
	return tables;
}
