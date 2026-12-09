import { describe, expect, it } from 'vitest';
import { listEncodingFor } from './listEncodingFor';

const table = (...types: string[]) => ({ attributes: types.map((type, index) => ({ attribute: `a${index}`, type })) });

describe('listEncodingFor', () => {
	it('reads a direct connection over CBOR', () => {
		expect(listEncodingFor('cbor', table('ID', 'String'))).toBe('cbor');
	});

	it('stays on JSON through the proxy', () => {
		expect(listEncodingFor('json', table('ID'))).toBe('json');
	});

	it('stays on JSON for a table with a Blob attribute, which Harper cannot put in a CBOR answer', () => {
		expect(listEncodingFor('cbor', table('ID', 'Blob'))).toBe('json');
		expect(listEncodingFor('cbor', { attributes: [{ attribute: 'files', type: 'array', elements: 'Blob' }] })).toBe(
			'json',
		);
	});

	it('stays on JSON until the attributes are known', () => {
		expect(listEncodingFor('cbor', undefined)).toBe('json');
		expect(listEncodingFor('cbor', {} as never)).toBe('json');
	});
});
