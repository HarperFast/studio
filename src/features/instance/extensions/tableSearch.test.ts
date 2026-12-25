import type { ExtensionColumn } from '@/features/instance/extensions/manifest';
import {
	containsAnywhere,
	isSortable,
	searchedColumns,
	sortSkipsRecords,
} from '@/features/instance/extensions/tableSearch';
import type { InstanceAttribute } from '@/integrations/api/api.patch';
import { describe, expect, it } from 'vitest';

const attributes: Record<string, InstanceAttribute> = Object.fromEntries(
	([
		{ attribute: 'id', type: 'ID', is_primary_key: true },
		{ attribute: 'source', type: 'String', indexed: {} },
		{ attribute: 'code', type: 'String', indexed: {}, nullable: false },
		{ attribute: 'status', type: 'Int' },
		{ attribute: 'untyped' },
		{ attribute: 'tags', type: 'array', elements: 'String', indexed: {} },
		{ attribute: 'dates', type: 'array', elements: 'Date' },
		{ attribute: 'enabled', type: 'Boolean' },
		{ attribute: 'created', type: 'Date', indexed: {} },
		{ attribute: 'file', type: 'Blob' },
		{ attribute: 'owner', type: 'Owner' },
		{ attribute: 'meaning', type: 'array', elements: 'Float', indexed: { type: 'HNSW' } },
	] as InstanceAttribute[]).map((attribute) => [attribute.attribute, attribute]),
);

const column = (attribute: string): ExtensionColumn => ({ attribute, label: attribute.toUpperCase() });

describe('searchedColumns', () => {
	it("searches the columns Harper's contains matches as they are shown, and names the rest", () => {
		expect(searchedColumns([...Object.keys(attributes), 'undeclared', 'toString'].map(column), attributes)).toEqual({
			attributes: ['id', 'source', 'code', 'status', 'untyped', 'tags'],
			notSearched: ['DATES', 'ENABLED', 'CREATED', 'FILE', 'OWNER', 'MEANING', 'UNDECLARED', 'TOSTRING'],
		});
	});

	it.each([['described', attributes], ['undescribed', undefined]])(
		'skips a column of a table %s whose format shows something other than the stored text',
		(_case, described) => {
			const columns: ExtensionColumn[] = [
				column('source'),
				{ ...column('code'), format: 'badge' },
				{ ...column('status'), format: 'datetime' },
				{ ...column('untyped'), format: 'boolean' },
				column('source'),
			];
			expect(searchedColumns(columns, described)).toEqual({
				attributes: ['source', 'code'],
				notSearched: ['STATUS', 'UNTYPED'],
			});
		},
	);
});

describe('containsAnywhere', () => {
	it('matches any of several attributes, and sends a single one plainly, since Harper refuses an or of one', () => {
		const source = { search_attribute: 'source', search_type: 'contains', search_value: '/old' };
		expect(containsAnywhere(['source', 'code'], '/old')).toEqual([
			{ operator: 'or', conditions: [source, { ...source, search_attribute: 'code' }] },
		]);
		expect(containsAnywhere(['source'], '/old')).toEqual([source]);
	});
});

describe('sorting', () => {
	it('is offered on what an index can serve', () => {
		const sortable = [...Object.keys(attributes), 'undeclared'].filter((name) => isSortable(attributes, name));
		expect(sortable).toEqual(['id', 'source', 'code', 'tags', 'created']);
		expect(isSortable(undefined, 'id')).toBe(false);
	});

	it('leaves out records without a value, which a key or a required attribute always has', () => {
		expect(['id', 'code', 'source', 'created'].filter((name) => sortSkipsRecords(attributes, name, 'id')))
			.toEqual(['source', 'created']);
		expect(sortSkipsRecords({ key: { attribute: 'key' } }, 'key', 'key')).toBe(false);
		expect(sortSkipsRecords(undefined, 'source', 'id')).toBe(false);
	});
});
