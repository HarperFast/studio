import { describe, expect, it } from 'vitest';
import { recordEditorText } from './recordEditorText';
import { MAX_EDITABLE_BYTES } from './recordLiteral';

const text = (length: number) => new Uint8Array(length).fill(0x61);

describe('recordEditorText', () => {
	it('shows a Blob holding UTF-8 text as that text', () => {
		const { text, readOnly } = recordEditorText([{ id: 1, notes: new TextEncoder().encode('café\n') }], 'id', [
			'notes',
		]);

		expect(text).toContain('"notes": "café\\n"');
		expect(readOnly).toBeUndefined();
	});

	it('keeps a Blob that is not UTF-8, and binary that is not a Blob, as bytes', () => {
		const { text } = recordEditorText(
			[{ id: 1, notes: new Uint8Array([0xff, 0x00]), hash: new Uint8Array([0x61]) }],
			'id',
			[
				'notes',
			],
		);

		expect(text).toContain('"notes": Uint8Array.fromHex("ff00")');
		expect(text).toContain('"hash": Uint8Array.fromHex("61")');
	});

	it.each([
		['one text Blob over it', { notes: text(MAX_EDITABLE_BYTES + 1) }],
		['two text Blobs that pass it together', { notes: text(768 << 10), summary: text(768 << 10) }],
		['a text Blob and other binary that pass it together', {
			notes: text(900 << 10),
			hash: new Uint8Array(900 << 10),
		}],
	])('counts Blob text toward the binary budget, so %s opens view-only', (_case, attributes) => {
		const { text: shown, readOnly } = recordEditorText([{ id: 1, ...attributes }], 'id', ['notes', 'summary']);

		expect(shown).toContain('/* more than 1 MiB of binary data */');
		expect(readOnly?.addressable).toBe(true);
	});

	it('counts Blob text that arrives as a string, as it does over JSON', () => {
		const { readOnly } = recordEditorText([{ id: 1, notes: 'a'.repeat(MAX_EDITABLE_BYTES + 1) }], 'id', ['notes']);

		expect(readOnly?.addressable).toBe(true);
	});

	it('counts string Blob text by its UTF-8 size, not its length', () => {
		const notes = '漢'.repeat(400_000);
		expect(notes.length).toBeLessThan(MAX_EDITABLE_BYTES);

		expect(recordEditorText([{ id: 1, notes }], 'id', ['notes']).readOnly?.addressable).toBe(true);
		expect(recordEditorText([{ id: 1, notes: '漢'.repeat(300_000) }], 'id', ['notes']).readOnly).toBeUndefined();
	});

	it('shows a placeholder for string Blob text past the budget instead of writing it out', () => {
		const { text: shown } = recordEditorText(
			[{ id: 1, notes: 'a'.repeat(4 << 20), summary: 'short' }],
			'id',
			['notes', 'summary'],
		);

		expect(shown.length).toBeLessThan(1000);
		expect(shown).toContain('"notes": /* more than 1 MiB of binary data */');
		expect(shown).toContain('"summary": /* more than 1 MiB of binary data */');
	});

	it('shows text Blobs within the budget as text', () => {
		const { readOnly } = recordEditorText(
			[{ id: 1, notes: text(512 << 10), summary: text(400 << 10) }],
			'id',
			['notes', 'summary'],
		);

		expect(readOnly).toBeUndefined();
	});

	it('does not change the records it was given', () => {
		const record = { id: 1, notes: new Uint8Array([0x61]) };

		recordEditorText([record], 'id', ['notes']);

		expect(record.notes).toBeInstanceOf(Uint8Array);
	});

	it('makes a record keyed by something other than a string, a number or a BigInt unaddressable', () => {
		expect(recordEditorText([{ id: new Uint8Array([1]), name: 'Ada' }], 'id', []).readOnly).toEqual({
			reason:
				"Its primary key, id, holds binary data rather than a string, a number or a BigInt, so an edit can't be matched to the stored record.",
			addressable: false,
		});
	});

	it('opens a record keyed by a BigInt for editing', () => {
		expect(recordEditorText([{ id: 2n ** 54n + 1n, name: 'Ada' }], 'id', []).readOnly).toBeUndefined();
	});

	it('opens a composite-keyed record view-only, but still deletable', () => {
		expect(recordEditorText([{ id: ['a', 2], name: 'Ada' }], 'id', []).readOnly).toEqual({
			reason:
				"Its primary key, id, is composite, which Harper can't look up by id, so it's shown as the table listed it.",
			addressable: true,
		});
		expect(recordEditorText([{ id: ['a', true, null], name: 'Ada' }], 'id', []).readOnly?.addressable).toBe(true);
		expect(recordEditorText([{ id: ['a', 5n], name: 'Ada' }], 'id', []).readOnly?.addressable).toBe(true);
		expect(recordEditorText([{ id: ['a', new Date(5)], name: 'Ada' }], 'id', []).readOnly?.addressable).toBe(false);
		expect(recordEditorText([{ id: [], name: 'Ada' }], 'id', []).readOnly?.addressable).toBe(false);
	});

	it('leaves a missing key to the caller, which handles it separately', () => {
		expect(recordEditorText([{ name: 'Ada' }], 'id', []).readOnly).toBeUndefined();
	});

	it('makes a record holding a value with no literal view-only, but still addressable', () => {
		expect(recordEditorText([{ id: 'a', tags: new Set(['x']) }], 'id', []).readOnly).toEqual({
			reason:
				"This record holds a Set value, which the editor can't show as text. Saving it from the editor could change values you didn't edit, so it can't be edited here.",
			addressable: true,
		});
	});
});
