import { afterEach, describe, expect, it, vi } from 'vitest';
import { legacyAbbreviatedName } from './legacyAbbreviatedName';

const label = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('legacyAbbreviatedName', () => {
	it('kebab-cases the display name', () => {
		expect(legacyAbbreviatedName('My Cluster')).toBe('my-cluster');
	});

	it('collapses a long name to the 20 characters central manager accepts', () => {
		const name = legacyAbbreviatedName('Production Analytics Cluster East');
		expect(name.length).toBeLessThanOrEqual(20);
		expect(name).toMatch(label);
	});

	it('falls back to a valid, distinct label when the display name has no letters or digits to use', () => {
		const first = legacyAbbreviatedName('東京');
		expect(first).toMatch(/^cluster-[0-9a-f]{8}$/);
		expect(first).toMatch(label);
		expect(legacyAbbreviatedName('東京')).not.toBe(first);
	});

	it('still falls back outside a secure context, where crypto.randomUUID does not exist', () => {
		vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) });
		expect(legacyAbbreviatedName('!!!')).toMatch(/^cluster-[0-9a-f]{8}$/);
	});
});
