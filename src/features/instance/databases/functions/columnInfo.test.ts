import { RelationshipAttributeInfo } from '@/features/instance/databases/functions/relationshipAttributes';
import { InstanceAttribute } from '@/integrations/api/api.patch';
import { describe, expect, it } from 'vitest';
import { columnOffer, describeColumn } from './columnInfo';

const relationship = (overrides: Partial<RelationshipAttributeInfo>): RelationshipAttributeInfo => ({
	relatedTableName: 'Track',
	relatedPrimaryKey: 'id',
	relatedAttributes: [],
	isToMany: true,
	resolvable: true,
	...overrides,
});

describe('describeColumn', () => {
	it('writes an array type as a schema file does', () => {
		expect(describeColumn('tags', { attribute: 'tags', type: 'array', elements: 'String' }).type).toBe('[String]');
		expect(describeColumn('bag', { attribute: 'bag', type: 'array' }).type).toBe('[Any]');
	});

	it('says how the index serves a column', () => {
		const notes = (attribute: InstanceAttribute) => describeColumn(attribute.attribute, attribute).notes;
		expect(notes({ attribute: 'id', type: 'ID', is_primary_key: true })).toEqual([
			'Primary key',
			'Indexed: sortable, and most filters use the index',
		]);
		// 4.7 describes an ordinary index as `{}`.
		expect(notes({ attribute: 'name', type: 'String', indexed: {} })).toEqual([
			'Indexed: sortable, and most filters use the index',
		]);
		expect(notes({ attribute: 'note', type: 'String' })).toEqual([
			'Not indexed: no sort, and a filter reads every record',
		]);
		expect(notes({ attribute: 'photo', type: 'Blob' })).toEqual(['Not indexed: no filter or sort']);
		expect(notes({ attribute: 'v', type: 'array', elements: 'Float', indexed: { type: 'HNSW' } })).toEqual([
			'Vector index: searched by distance, so no filter or sort',
		]);
	});

	it('marks computed, embedded and required attributes', () => {
		expect(describeColumn('total', { attribute: 'total', type: 'Float', computed: true }).notes).toContain(
			'Computed: read-only, derived when read',
		);
		expect(
			describeColumn('v', {
				attribute: 'v',
				type: 'array',
				elements: 'Float',
				embed: { source: 'body', model: 'nomic' },
			}).notes,
		).toContain('Embedded from body with nomic');
		expect(describeColumn('name', { attribute: 'name', type: 'String', nullable: false }).notes).toContain('Required');
		expect(describeColumn('name', { attribute: 'name', type: 'String', nullable: true }).notes).not.toContain(
			'Required',
		);
	});

	it('describes a relationship from the map, even when describe lists it as a plain attribute', () => {
		expect(describeColumn(
			'tracks',
			{ attribute: 'tracks', type: 'array', elements: 'Track' },
			relationship({
				reverseForeignKey: 'albumId',
			}),
		)).toEqual({
			name: 'tracks',
			type: '[Track]',
			notes: [
				'Relationship to many Track records',
				'Found by Track.albumId',
				'Read-only: resolved when read, never stored',
				'Filter by any Track property (e.g. .id value); no sort',
			],
		});
		expect(
			describeColumn(
				'owner',
				undefined,
				relationship({ relatedTableName: 'User', isToMany: false, foreignKeyAttribute: 'ownerId' }),
			),
		).toEqual({
			name: 'owner',
			type: 'User',
			notes: [
				'Relationship to one User record',
				'Holds the User key in ownerId',
				'Read-only: resolved when read, never stored',
				'Filter by any User property (e.g. .id value); no sort',
			],
		});
	});

	it('says a relationship describe lists as indexed can be sorted, as its column can', () => {
		const owner = { attribute: 'owner', type: 'User', indexed: {} };
		const info = relationship({ relatedTableName: 'User', isToMany: false, foreignKeyAttribute: 'ownerId' });
		expect(columnOffer(owner, info)).toEqual({ sortable: true, filter: 'join' });
		expect(describeColumn('owner', owner, info).notes).toContain(
			'Filter by any User property (e.g. .id value), or sort',
		);
	});

	it('names no type for a property no schema declares', () => {
		const info = describeColumn('color', undefined);
		expect(info.type).toBeUndefined();
		expect(info.notes).toEqual([expect.stringMatching(/^Not declared in the schema/)]);
	});
});

describe('columnOffer', () => {
	it.each<[string, InstanceAttribute | undefined, ReturnType<typeof columnOffer>]>([
		['a primary key', { attribute: 'id', type: 'ID', is_primary_key: true }, { sortable: true, filter: 'index' }],
		['an indexed attribute', { attribute: 'name', type: 'String', indexed: {} }, { sortable: true, filter: 'index' }],
		['an unindexed attribute', { attribute: 'note', type: 'String' }, { sortable: false, filter: 'scan' }],
		['unindexed binary', { attribute: 'photo', type: 'Blob' }, { sortable: false, filter: 'none' }],
		['a vector index', { attribute: 'v', type: 'array', indexed: { type: 'HNSW' } }, {
			sortable: false,
			filter: 'none',
		}],
		['an undeclared property', undefined, { sortable: false, filter: 'none' }],
	])('offers %s', (_, attribute, offer) => {
		expect(columnOffer(attribute)).toEqual(offer);
	});

	it('offers a join filter on a relationship, whether or not describe lists it', () => {
		expect(columnOffer(undefined, relationship({}))).toEqual({ sortable: false, filter: 'join' });
		expect(columnOffer({ attribute: 'tracks', type: 'array' }, relationship({}))).toEqual({
			sortable: false,
			filter: 'join',
		});
	});
});
