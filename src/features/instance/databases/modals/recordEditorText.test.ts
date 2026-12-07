import { describe, expect, it } from 'vitest';
import { recordEditorText } from './recordEditorText';
import { MAX_EDITABLE_BYTES } from './recordLiteral';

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

	it('opens a record view-only when a text Blob is larger than the editor takes', () => {
		const notes = new Uint8Array(MAX_EDITABLE_BYTES + 1).fill(0x61);

		const { text, readOnly } = recordEditorText([{ id: 1, notes }], 'id', ['notes']);

		expect(text).toContain('"notes": /* more than 1 MiB of binary data */');
		expect(readOnly?.addressable).toBe(true);
	});

	it('does not change the records it was given', () => {
		const record = { id: 1, notes: new Uint8Array([0x61]) };

		recordEditorText([record], 'id', ['notes']);

		expect(record.notes).toBeInstanceOf(Uint8Array);
	});

	it('makes a record keyed by something other than a string or number unaddressable', () => {
		expect(recordEditorText([{ id: 5n, name: 'Ada' }], 'id', []).readOnly).toEqual({
			reason:
				"Its primary key, id, holds a BigInt rather than a string or a number, so an edit can't be matched to the stored record.",
			addressable: false,
		});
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
