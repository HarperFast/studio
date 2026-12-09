/** @vitest-environment jsdom */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RelationshipCell } from './RelationshipCell';

vi.mock('@tanstack/react-router', () => ({
	useParams: () => ({}),
	Link: ({ children, search, title }: { children?: React.ReactNode; search?: unknown; title?: string }) => (
		<a href="#" data-search={JSON.stringify(search)} title={title}>{children}</a>
	),
}));

afterEach(cleanup);

const info = {
	relatedTableName: 'Owner',
	relatedPrimaryKey: 'id',
	relatedAttributes: [{ attribute: 'id', type: 'BigInt' }],
	foreignKeyAttribute: 'ownerId',
	reverseForeignKey: 'petId',
	isToMany: false,
	resolvable: true,
};

describe('RelationshipCell with keys past 2^53', () => {
	it('links and labels a BigInt key, and a double past 2^53, by the digits its cell shows', () => {
		render(<RelationshipCell value={[{ id: 2n ** 53n + 1n }, { id: 2 ** 55 }]} info={{ ...info, isToMany: true }} />);

		const [bigint, double] = screen.getAllByRole('link');
		expect(bigint.textContent).toBe('9007199254740993');
		expect(bigint.getAttribute('data-search')).toBe('{"filters":{"id":"9007199254740993"}}');
		expect(bigint.getAttribute('title')).toBe('Owner where id = 9007199254740993');
		// `String(2 ** 55)` is 36028797018963970.
		expect(double.textContent).toBe('36028797018963968');
		expect(double.getAttribute('data-search')).toBe('{"filters":{"id":"36028797018963968"}}');
	});

	it.each([[2n ** 53n + 1n, '9007199254740993'], [2 ** 55, '36028797018963968']])(
		'links back to the related records by this row’s exact key, %s',
		(id, text) => {
			render(<RelationshipCell value={null} record={{ id }} primaryKey="id" info={info} />);

			const link = screen.getByRole('link');
			expect(link.getAttribute('data-search')).toBe(`{"filters":{"petId":"${text}"}}`);
			expect(link.getAttribute('title')).toBe(`Owner where petId = ${text}`);
		},
	);
});
