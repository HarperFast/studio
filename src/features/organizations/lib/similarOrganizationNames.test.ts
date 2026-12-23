import { describe, expect, it } from 'vitest';
import { findSimilarOrganizationNames } from './similarOrganizationNames';

describe('findSimilarOrganizationNames', () => {
	it('matches an exact name', () => {
		expect(findSimilarOrganizationNames('Acme', ['Acme', 'Globex'])).toEqual(['Acme']);
	});

	it('matches names that differ only in case, accents, spacing or punctuation', () => {
		const existing = ['ACME INC', 'Acme, Inc.', 'acme-inc', 'Ácme Inc', 'AcmeInc', 'Acme Industries'];
		expect(findSimilarOrganizationNames('Acme Inc.', existing)).toEqual(existing.slice(0, 5));
	});

	it('matches nothing for a different name', () => {
		expect(findSimilarOrganizationNames('Acme', ['Acme Corp', 'Globex'])).toEqual([]);
	});

	it('lists each similar name once', () => {
		expect(findSimilarOrganizationNames('acme', ['Acme', 'Acme'])).toEqual(['Acme']);
	});

	it('keeps letters outside A–Z, so a name created before the allowlist does not match on its Latin part alone', () => {
		expect(findSimilarOrganizationNames('Org', ['李明 Org'])).toEqual([]);
		expect(findSimilarOrganizationNames('Org', ['Org'])).toEqual(['Org']);
	});

	it('skips memberships with no organization name', () => {
		expect(findSimilarOrganizationNames('Acme', [undefined, '', 'Acme'])).toEqual(['Acme']);
	});

	it('matches nothing for a name with no letters or digits', () => {
		expect(findSimilarOrganizationNames('', ['', '-'])).toEqual([]);
		expect(findSimilarOrganizationNames(' ', ['-'])).toEqual([]);
	});
});
