import type { InstanceClientIdConfig } from '@/config/instanceClientConfig';
import { authStore } from '@/features/auth/store/authStore';
import { isCancelledError, QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	fetchSchemaRelationships,
	getSchemaRelationshipsQueryOptions,
	getSchemaTableFilesQueryOptions,
	invalidateComponentSchemas,
	parseSchemaRelationships,
	parseSchemaTableFiles,
} from './schemaRelationships';

// The live anvils app schema this feature was built against.
const anvilsSchema = `type Category @table @export @sealed {
	id: ID @primaryKey
	name: String! @indexed
	products: [Product] @relationship(to: "categoryId")
}

# Product catalog for the Anvils store
type Product @table @export @sealed {
	id: ID @primaryKey
	name: String! @indexed
	description: String
	priceCents: Int!
	tags: [String]
	embedding: [Float] @indexed(type: "HNSW", distance: "cosine", M: 16)
	categoryId: ID @indexed
	category: Category @relationship(from: "categoryId")
	createdAt: Date @createdTime
	updatedAt: Date @updatedTime
}
`;

describe('parseSchemaRelationships', () => {
	it('extracts relationships with exact from/to mappings', () => {
		const map = parseSchemaRelationships([anvilsSchema]);
		expect(map.data.Category).toEqual([
			{ attribute: 'products', relatedTableName: 'Product', isToMany: true, from: undefined, to: 'categoryId' },
		]);
		expect(map.data.Product).toEqual([
			{ attribute: 'category', relatedTableName: 'Category', isToMany: false, from: 'categoryId', to: undefined },
		]);
	});

	it('honors @table(table:, database:) overrides and same-database resolution', () => {
		const schema = `type Owner @table(table: "owners", database: "blog") {
	id: ID @primaryKey
	posts: [Post] @relationship(to: "ownerId")
}

type Post @table(database: "blog") {
	id: ID @primaryKey
	ownerId: ID @indexed
	owner: Owner @relationship(from: "ownerId")
}
`;
		const map = parseSchemaRelationships([schema]);
		expect(map.blog.owners[0]).toMatchObject({ attribute: 'posts', relatedTableName: 'Post' });
		expect(map.blog.Post[0]).toMatchObject({ attribute: 'owner', relatedTableName: 'owners' });
		expect(map.data).toBeUndefined();
	});

	it('resolves types across separate schema files, and skips unknown types', () => {
		const categoryOnly = `type Category @table {
	id: ID @primaryKey
	products: [Product] @relationship(to: "categoryId")
	ghosts: [Ghost] @relationship(to: "categoryId")
}
`;
		const productOnly = `type Product @table {
	id: ID @primaryKey
	categoryId: ID @indexed
}
`;
		const map = parseSchemaRelationships([categoryOnly, productOnly]);
		expect(map.data.Category).toEqual([
			{ attribute: 'products', relatedTableName: 'Product', isToMany: true, from: undefined, to: 'categoryId' },
		]);
	});

	it('keeps a database named __proto__ or constructor as its own entry, touching no prototype', () => {
		const schemaIn = (database: string) =>
			`type Owner @table(database: "${database}") {
	id: ID @primaryKey
	pets: [Pet] @relationship(to: "ownerId")
}

type Pet @table(database: "${database}") {
	id: ID @primaryKey
	ownerId: ID @indexed
}
`;
		const map = parseSchemaRelationships([schemaIn('__proto__'), schemaIn('constructor')]);

		expect(Object.keys(map).sort()).toEqual(['__proto__', 'constructor']);
		for (const database of ['__proto__', 'constructor']) {
			expect(map[database].Owner[0]).toMatchObject({ attribute: 'pets', relatedTableName: 'Pet' });
		}

		const tableNamedProto = `type Owner @table(table: "__proto__") {
	id: ID @primaryKey
	pets: [Pet] @relationship(to: "ownerId")
}

type Pet @table {
	id: ID @primaryKey
	ownerId: ID @indexed
}
`;
		const tables = parseSchemaRelationships([tableNamedProto]).data;
		expect(Object.keys(tables)).toEqual(['__proto__']);
		expect(Object.getPrototypeOf(tables)).toBeNull();
		expect(({} as Record<string, unknown>).Owner).toBeUndefined();
		expect((Object as unknown as Record<string, unknown>).Owner).toBeUndefined();
	});

	it('keeps a __proto__ database an entry across a refetch that changes the map', () => {
		const ownerIn = (database: string, pets: string) =>
			`type Owner @table(database: "${database}") {
	id: ID @primaryKey
	${pets}: [Pet] @relationship(to: "ownerId")
}

type Pet @table(database: "${database}") {
	id: ID @primaryKey
	ownerId: ID @indexed
}
`;
		const options = getSchemaRelationshipsQueryOptions({ entityId: 'instance-1' } as never);
		const queryClient = new QueryClient();
		queryClient.getQueryCache().build(queryClient, options as never);
		queryClient.setQueryData(options.queryKey, parseSchemaRelationships([ownerIn('__proto__', 'pets')]));
		queryClient.setQueryData(options.queryKey, parseSchemaRelationships([ownerIn('__proto__', 'animals')]));

		const map = queryClient.getQueryData(options.queryKey)!;
		expect(Object.hasOwn(map, '__proto__')).toBe(true);
		expect(map['__proto__'].Owner[0]).toMatchObject({ attribute: 'animals' });
	});

	it('ignores unparseable sources and tables without relationships', () => {
		expect(parseSchemaRelationships(['type Broken @table {'])).toEqual({});
		expect(parseSchemaRelationships(['type Plain @table { id: ID @primaryKey }'])).toEqual({});
	});
});

describe('parseSchemaTableFiles', () => {
	const at = (project: string, source: string) => ({ project, file: 'schema.graphql', source });

	it('maps each table, under its database and @table name, to the files declaring it', () => {
		const map = parseSchemaTableFiles([
			at('anvils', anvilsSchema),
			at('other', 'type Widget @table(database: "inventory", table: "widgets") { id: ID @primaryKey }'),
		]);
		expect(map.data.Category).toEqual([{ project: 'anvils', file: 'schema.graphql' }]);
		expect(map.data.Product).toEqual([{ project: 'anvils', file: 'schema.graphql' }]);
		expect(map.inventory.widgets).toEqual([{ project: 'other', file: 'schema.graphql' }]);
		expect(Object.hasOwn(map.inventory, 'Widget')).toBe(false);
	});

	it('keeps every file that declares a table, once each', () => {
		const book = 'type Book @table { id: ID @primaryKey }';
		const map = parseSchemaTableFiles([at('a', book + '\n' + book), at('b', book)]);
		expect(map.data.Book).toEqual([{ project: 'a', file: 'schema.graphql' }, { project: 'b', file: 'schema.graphql' }]);
	});

	it('leaves out types without @table and unparseable sources', () => {
		expect(parseSchemaTableFiles([at('a', 'type Plain { id: ID }'), at('b', 'type Broken @table {')])).toEqual({});
	});

	it('keeps a __proto__ database or table an ordinary entry', () => {
		const map = parseSchemaTableFiles([
			at('a', 'type T @table(database: "__proto__", table: "constructor") { id: ID }'),
		]);
		expect(Object.hasOwn(map, '__proto__')).toBe(true);
		expect(Object.hasOwn(map['__proto__'], 'constructor')).toBe(true);
		expect(({} as Record<string, unknown>).constructor).toBe(Object);
	});
});

describe('invalidateComponentSchemas', () => {
	const reviewSchema = `type Review @table {
	id: ID @primaryKey
	productId: ID @indexed
	product: Product @relationship(from: "productId")
}
`;

	function instanceServing(files: Record<string, string>) {
		const reads: { held?: Promise<void> } = {};
		const post = vi.fn(async (_url: string, body: { operation: string; file?: string }) => {
			if (body.operation === 'get_components') {
				const entries = Object.keys(files).map((name) => ({ name }));
				return { data: { name: 'components', entries: [{ name: 'shop', entries }] } };
			}
			const message = files[body.file!];
			await reads.held;
			return { data: { message } };
		});
		const params = { entityId: 'instance-1', instanceClient: { post } } as unknown as InstanceClientIdConfig;
		return { reads, params };
	}

	const unsubscribes: Array<() => void> = [];
	afterEach(() => {
		unsubscribes.splice(0).forEach((unsubscribe) => unsubscribe());
	});

	function browse(queryClient: QueryClient, params: InstanceClientIdConfig) {
		const relationships = new QueryObserver(queryClient, getSchemaRelationshipsQueryOptions(params));
		const tableFiles = new QueryObserver(queryClient, getSchemaTableFilesQueryOptions(params));
		unsubscribes.push(relationships.subscribe(() => {}), tableFiles.subscribe(() => {}));
		return {
			relationships: () => relationships.getCurrentResult().data,
			tableFiles: () => tableFiles.getCurrentResult().data,
		};
	}

	it('rebuilds both maps from the files as they are after a save, which invalidating a map alone does not', async () => {
		const files = { 'schema.graphql': anvilsSchema };
		const { params } = instanceServing(files);
		const queryClient = new QueryClient();
		const maps = browse(queryClient, params);
		await vi.waitFor(() => expect(maps.relationships()?.data.Product).toBeDefined());
		await vi.waitFor(() => expect(maps.tableFiles()?.data.Product).toBeDefined());

		files['schema.graphql'] = anvilsSchema + reviewSchema;
		await queryClient.invalidateQueries({ queryKey: ['instance-1', 'schema-relationships'] });
		await queryClient.invalidateQueries({ queryKey: ['instance-1', 'schema-table-files'] });
		expect(maps.relationships()?.data.Review).toBeUndefined();
		expect(maps.tableFiles()?.data.Review).toBeUndefined();

		await invalidateComponentSchemas(queryClient);

		expect(maps.relationships()?.data.Review).toEqual([
			{ attribute: 'product', relatedTableName: 'Product', isToMany: false, from: 'productId', to: undefined },
		]);
		expect(maps.tableFiles()?.data.Review).toEqual([{ project: 'shop', file: 'schema.graphql' }]);
	});

	it('drops a read sent before the change instead of letting it land as current', async () => {
		const files = { 'schema.graphql': anvilsSchema };
		const { reads, params } = instanceServing(files);
		let answerReads!: () => void;
		reads.held = new Promise((resolve) => (answerReads = resolve));
		const queryClient = new QueryClient();
		const maps = browse(queryClient, params);
		await vi.waitFor(() => expect(params.instanceClient.post).toHaveBeenCalledTimes(2));

		files['schema.graphql'] = anvilsSchema + reviewSchema;
		const invalidated = invalidateComponentSchemas(queryClient);
		answerReads();
		await invalidated;

		expect(maps.relationships()?.data.Review).toBeDefined();
		expect(maps.tableFiles()?.data.Review).toBeDefined();
	});

	it('reads again for a caller outside a query whose read a change cancelled', async () => {
		const files = { 'schema.graphql': anvilsSchema };
		const { reads, params } = instanceServing(files);
		let answerReads!: () => void;
		reads.held = new Promise((resolve) => (answerReads = resolve));
		const queryClient = new QueryClient();
		const exported = fetchSchemaRelationships(queryClient, params);
		await vi.waitFor(() => expect(params.instanceClient.post).toHaveBeenCalledTimes(2));

		files['schema.graphql'] = anvilsSchema + reviewSchema;
		await invalidateComponentSchemas(queryClient);
		answerReads();

		expect((await exported).data.Review).toBeDefined();
	});

	it('keeps reading through changes that overlap the read it asked again, such as an upload of several schemas', async () => {
		const files = { 'schema.graphql': anvilsSchema };
		const { reads, params } = instanceServing(files);
		let answerReads!: () => void;
		reads.held = new Promise((resolve) => (answerReads = resolve));
		const queryClient = new QueryClient();
		const exported = fetchSchemaRelationships(queryClient, params);
		await vi.waitFor(() => expect(params.instanceClient.post).toHaveBeenCalledTimes(2));

		for (const sent of [4, 6]) {
			await invalidateComponentSchemas(queryClient);
			await vi.waitFor(() => expect(params.instanceClient.post).toHaveBeenCalledTimes(sent));
		}
		files['schema.graphql'] = anvilsSchema + reviewSchema;
		await invalidateComponentSchemas(queryClient);
		answerReads();

		expect((await exported).data.Review).toBeDefined();
	});

	it('reads again when a change answers it with the map it reverts to, from before the change', async () => {
		const files = { 'schema.graphql': anvilsSchema };
		const { reads, params } = instanceServing(files);
		const queryClient = new QueryClient();
		await fetchSchemaRelationships(queryClient, params);
		await queryClient.invalidateQueries({ queryKey: ['instance-1'] });
		let answerReads!: () => void;
		reads.held = new Promise((resolve) => (answerReads = resolve));
		const exported = fetchSchemaRelationships(queryClient, params);
		await vi.waitFor(() => expect(params.instanceClient.post).toHaveBeenCalledTimes(4));

		files['schema.graphql'] = anvilsSchema + reviewSchema;
		await invalidateComponentSchemas(queryClient);
		answerReads();

		expect((await exported).data.Review).toBeDefined();
	});

	it('does not read again once the session ended, though a change cancelled the read', async () => {
		const { reads, params } = instanceServing({ 'schema.graphql': anvilsSchema });
		let answerReads!: () => void;
		reads.held = new Promise((resolve) => (answerReads = resolve));
		const queryClient = new QueryClient();
		const exported = fetchSchemaRelationships(queryClient, params);
		await vi.waitFor(() => expect(params.instanceClient.post).toHaveBeenCalledTimes(2));

		const changed = invalidateComponentSchemas(queryClient);
		authStore.signOutAllLocally();
		await changed;
		answerReads();

		await expect(exported).rejects.toThrow('The session ended before the schemas were read.');
		expect(params.instanceClient.post).toHaveBeenCalledTimes(2);
	});

	it('does not read again when a sign-out clears the cache, which changed no schema', async () => {
		const { reads, params } = instanceServing({ 'schema.graphql': anvilsSchema });
		let answerReads!: () => void;
		reads.held = new Promise((resolve) => (answerReads = resolve));
		const queryClient = new QueryClient();
		const exported = fetchSchemaRelationships(queryClient, params);
		await vi.waitFor(() => expect(params.instanceClient.post).toHaveBeenCalledTimes(2));

		queryClient.clear();
		answerReads();

		await expect(exported.catch(isCancelledError)).resolves.toBe(true);
		expect(params.instanceClient.post).toHaveBeenCalledTimes(2);
		expect(queryClient.getQueryCache().getAll()).toEqual([]);
	});

	it("marks every instance's and cluster's schemas stale, since a replicated write changes each member's files, and nothing else", async () => {
		const queryClient = new QueryClient();
		for (const entity of ['cluster-1', 'member-1']) {
			for (const name of ['component-schemas', 'schema-relationships', 'schema-table-files', 'get_components']) {
				queryClient.setQueryData([entity, name], {});
			}
		}

		await invalidateComponentSchemas(queryClient);

		for (const entity of ['cluster-1', 'member-1']) {
			for (const name of ['component-schemas', 'schema-relationships', 'schema-table-files']) {
				expect(queryClient.getQueryState([entity, name])?.isInvalidated).toBe(true);
			}
			expect(queryClient.getQueryState([entity, 'get_components'])?.isInvalidated).toBe(false);
		}
	});
});
