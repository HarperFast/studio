import { describe, expect, it } from 'vitest';
import {
	judgeDeleteReadBack,
	judgeInsertReadBack,
	judgeMergeReadBack,
	judgeReplaceReadBack,
	SERVER_OWNED_ATTRIBUTES,
} from './readBackVerdict';

const ignored = [...SERVER_OWNED_ATTRIBUTES];

describe('judgeMergeReadBack', () => {
	const before = [{ id: 1, name: 'Fido', breed: 'pug', __updatedtime__: 100 }];

	it('is applied when every attribute sent is stored at the value sent, whatever else the record holds', () => {
		expect(
			judgeMergeReadBack({
				answer: [{ id: 1, name: 'Rex', breed: 'pug', __updatedtime__: 200 }],
				sent: [{ id: 1, name: 'Rex' }],
				before,
				primaryKey: 'id',
				ignored,
			}),
		).toEqual({ kind: 'applied' });
	});

	it('compares Dates, Maps, binary and BigInts by value, as the CBOR decoder hands them back', () => {
		const sent = {
			id: 1,
			created: new Date('2026-12-07T18:00:00.000Z'),
			tags: new Map<string, unknown>([['color', 'red'], ['size', 3]]),
			thumbnail: Uint8Array.from([0x00, 0xff, 0x10]),
			views: 9007199254740993n,
		};
		const stored = {
			id: 1,
			created: new Date('2026-12-07T18:00:00.000Z'),
			tags: new Map<string, unknown>([['color', 'red'], ['size', 3]]),
			thumbnail: Uint8Array.from([0x00, 0xff, 0x10]),
			views: 9007199254740993n,
		};

		expect(judgeMergeReadBack({ answer: [stored], sent: [sent], before, primaryKey: 'id', ignored })).toEqual({
			kind: 'applied',
		});
	});

	it('is not applied when the stored record is still the one the editor loaded, timestamps aside', () => {
		expect(
			judgeMergeReadBack({
				answer: [{ id: 1, name: 'Fido', breed: 'pug', __updatedtime__: 150 }],
				sent: [{ id: 1, name: 'Rex' }],
				before,
				primaryKey: 'id',
				ignored,
			}),
		).toEqual({ kind: 'notApplied' });
	});

	it('is inconclusive when the record moved some other way, since "your edit is still in the editor" would be untrue', () => {
		expect(
			judgeMergeReadBack({
				answer: [{ id: 1, name: 'Fido', breed: 'beagle' }],
				sent: [{ id: 1, name: 'Rex' }],
				before,
				primaryKey: 'id',
				ignored,
			}),
		).toEqual({ kind: 'inconclusive' });
	});

	it.each([
		['reads it back as null, as search_by_id does for a table attribute', { id: 1, name: 'Fido', nickname: null }],
		['lacks it', { id: 1, name: 'Fido' }],
	])('counts an attribute sent as undefined as held by a record that %s', (_, stored) => {
		expect(
			judgeMergeReadBack({
				answer: [stored],
				sent: [{ id: 1, nickname: undefined }],
				before: [{ ...before[0], nickname: 'Spot' }],
				primaryKey: 'id',
				ignored,
			}),
		).toEqual({ kind: 'applied' });
	});

	it('is inconclusive when a record the editor never loaded is stored, since its starting point is unknown', () => {
		expect(
			judgeMergeReadBack({
				answer: [{ id: 1, name: 'Fido', breed: 'pug' }, { id: 2, name: 'Max' }],
				sent: [{ id: 1, name: 'Rex' }, { id: 2, name: 'Bo' }],
				before,
				primaryKey: 'id',
				ignored,
			}),
		).toEqual({ kind: 'inconclusive' });
	});

	it('is inconclusive when the loaded record already held the change, since the read looks the same either way', () => {
		expect(
			judgeMergeReadBack({
				answer: [{ id: 1, name: 'Fido', breed: 'pug', nickname: null, __updatedtime__: 100 }],
				sent: [{ id: 1, nickname: null }],
				before,
				primaryKey: 'id',
				ignored,
			}),
		).toEqual(expect.objectContaining({ kind: 'inconclusive', storedUnchanged: true }));
	});

	it('is inconclusive when the read leaves out an attribute the edit set, which it would whether or not it landed', () => {
		expect(
			judgeMergeReadBack({
				answer: [{ id: 1, name: 'Fido', breed: 'pug', __updatedtime__: 100 }],
				sent: [{ id: 1, pin: '1234' }],
				before,
				primaryKey: 'id',
				ignored,
			}),
		).toEqual(expect.objectContaining({ kind: 'inconclusive', storedUnchanged: true }));
	});

	it('is inconclusive without a loaded record to compare against', () => {
		expect(
			judgeMergeReadBack({
				answer: [{ id: 1, name: 'Fido', breed: 'pug' }],
				sent: [{ id: 1, name: 'Rex' }],
				before: undefined,
				primaryKey: 'id',
				ignored,
			}),
		).toEqual({ kind: 'inconclusive' });
	});

	it('is inconclusive when the record is gone, rather than claiming either outcome', () => {
		expect(
			judgeMergeReadBack({ answer: [], sent: [{ id: 1, name: 'Rex' }], before, primaryKey: 'id', ignored }),
		).toEqual({ kind: 'inconclusive' });
	});

	it('throws on an answer that is not a list of records, so the read counts as failed', () => {
		for (const answer of [undefined, null, 'ok', { id: 1 }, [1], [null], [[]]]) {
			expect(() => judgeMergeReadBack({ answer, sent: [{ id: 1 }], before, primaryKey: 'id', ignored })).toThrow(
				"Harper's answer wasn't a list of records.",
			);
		}
	});
});

describe('judgeReplaceReadBack', () => {
	const before = [{ id: 1, name: 'Fido', breed: 'pug' }];

	it('is applied when the stored record is exactly the one sent, ignored attributes aside', () => {
		expect(
			judgeReplaceReadBack({
				answer: [{ id: 1, name: 'Rex', __createdtime__: 1, __updatedtime__: 2, photo: 'blob' }],
				sent: [{ id: 1, name: 'Rex' }],
				before,
				primaryKey: 'id',
				ignored: [...ignored, 'photo'],
			}),
		).toEqual({ kind: 'applied' });
	});

	it('is applied when a dropped attribute reads back as null, as search_by_id fills every table attribute', () => {
		expect(
			judgeReplaceReadBack({
				answer: [{ id: 1, name: 'Fido', breed: null }],
				sent: [{ id: 1, name: 'Fido' }],
				before,
				primaryKey: 'id',
				ignored,
			}),
		).toEqual({ kind: 'applied' });
	});

	it('is not applied when a dropped attribute is still stored and nothing else moved', () => {
		expect(
			judgeReplaceReadBack({
				answer: [{ id: 1, name: 'Fido', breed: 'pug' }],
				sent: [{ id: 1, name: 'Fido' }],
				before,
				primaryKey: 'id',
				ignored,
			}),
		).toEqual({ kind: 'notApplied' });
	});

	it("is inconclusive when the put only drops a value the read can't compare, such as a Blob", () => {
		const photo = { size: 3 };
		expect(
			judgeReplaceReadBack({
				answer: [{ id: 1, name: 'Fido', breed: 'pug', photo }],
				sent: [{ id: 1, name: 'Fido', breed: 'pug' }],
				before: [{ id: 1, name: 'Fido', breed: 'pug', photo }],
				primaryKey: 'id',
				ignored: [...ignored, 'photo'],
			}),
		).toEqual(expect.objectContaining({ kind: 'inconclusive', storedUnchanged: true }));
	});

	it('is inconclusive when the read leaves out an attribute the put set', () => {
		expect(
			judgeReplaceReadBack({
				answer: [{ id: 1, name: 'Fido', breed: 'pug' }],
				sent: [{ id: 1, name: 'Fido', breed: 'pug', pin: '1234' }],
				before,
				primaryKey: 'id',
				ignored,
			}),
		).toEqual(expect.objectContaining({ kind: 'inconclusive', storedUnchanged: true }));
	});

	it('is inconclusive when the stored record matches neither', () => {
		expect(
			judgeReplaceReadBack({
				answer: [{ id: 1, name: 'Rex', breed: 'pug' }],
				sent: [{ id: 1, name: 'Rex' }],
				before: [{ id: 1, name: 'Fido', breed: 'beagle' }],
				primaryKey: 'id',
				ignored,
			}),
		).toEqual({ kind: 'inconclusive' });
	});
});

describe('judgeInsertReadBack', () => {
	it('is applied when each record is stored with the values sent', () => {
		expect(
			judgeInsertReadBack({
				answer: [{ id: 'a', name: 'Rex', __createdtime__: 1 }, { id: 'b', name: 'Fido', __createdtime__: 1 }],
				sent: [{ id: 'a', name: 'Rex' }, { id: 'b', name: 'Fido' }],
				primaryKey: 'id',
				ignored,
			}),
		).toEqual({ kind: 'applied' });
	});

	it('is applied when attributes the record lacks read back as null, as search_by_id fills every table attribute', () => {
		expect(
			judgeInsertReadBack({
				answer: [{ id: 'a', name: 'Rex', balance: null, when: null, __createdtime__: 1 }],
				sent: [{ id: 'a', name: 'Rex' }],
				primaryKey: 'id',
				ignored,
			}),
		).toEqual({ kind: 'applied' });
	});

	it('is not applied when none of the keys is stored', () => {
		expect(judgeInsertReadBack({ answer: [], sent: [{ id: 'a', name: 'Rex' }], primaryKey: 'id', ignored })).toEqual({
			kind: 'notApplied',
		});
	});

	it('is inconclusive when a key holds other values, which an insert would have skipped', () => {
		expect(
			judgeInsertReadBack({
				answer: [{ id: 'a', name: 'Fido' }],
				sent: [{ id: 'a', name: 'Rex' }],
				primaryKey: 'id',
				ignored,
			}),
		).toEqual({ kind: 'inconclusive' });
	});

	it('is inconclusive when the stored record holds more than was sent, as one an insert skipped would', () => {
		expect(
			judgeInsertReadBack({
				answer: [{ id: 'a', name: 'Rex', balance: 500 }],
				sent: [{ id: 'a', name: 'Rex' }],
				primaryKey: 'id',
				ignored,
			}),
		).toEqual({ kind: 'inconclusive' });
	});

	it("is inconclusive when a record sets an attribute the read can't compare, such as text into a Blob", () => {
		expect(
			judgeInsertReadBack({
				answer: [{ id: 'a', name: 'Rex', notes: { size: 3 } }],
				sent: [{ id: 'a', name: 'Rex', notes: 'new' }],
				primaryKey: 'id',
				ignored: [...ignored, 'notes'],
			}),
		).toEqual({ kind: 'inconclusive' });
	});

	it("is inconclusive when a stored record holds a value the read can't compare, as one an insert skipped could", () => {
		const insert = (photo: unknown) =>
			judgeInsertReadBack({
				answer: [{ id: 'a', name: 'Rex', photo }],
				sent: [{ id: 'a', name: 'Rex' }],
				primaryKey: 'id',
				ignored: [...ignored, 'photo'],
			});

		expect(insert({ size: 3 })).toEqual({ kind: 'inconclusive' });
		expect(insert(null)).toEqual({ kind: 'applied' });
	});

	it('is inconclusive when a batch repeats a key, since Harper skipped all but one', () => {
		expect(
			judgeInsertReadBack({
				answer: [{ id: 'a', name: 'Rex' }],
				sent: [{ id: 'a', name: 'Rex' }, { id: 'a', name: 'Rex' }],
				primaryKey: 'id',
				ignored,
			}),
		).toEqual({ kind: 'inconclusive' });
	});

	it('is inconclusive when only some of the records are stored', () => {
		expect(
			judgeInsertReadBack({
				answer: [{ id: 'a', name: 'Rex' }],
				sent: [{ id: 'a', name: 'Rex' }, { id: 'b', name: 'Fido' }],
				primaryKey: 'id',
				ignored,
			}),
		).toEqual({ kind: 'inconclusive' });
	});
});

describe('judgeDeleteReadBack', () => {
	it('is applied when none of the keys is stored', () => {
		expect(judgeDeleteReadBack({ answer: [], keys: [1, 2], primaryKey: 'id' })).toEqual({ kind: 'applied' });
	});

	it('is not applied when every key is still stored', () => {
		expect(judgeDeleteReadBack({ answer: [{ id: 1 }, { id: 2 }], keys: [1, 2], primaryKey: 'id' })).toEqual({
			kind: 'notApplied',
		});
	});

	it('says how many records are left when only some went', () => {
		expect(judgeDeleteReadBack({ answer: [{ id: 2 }], keys: [1, 2, 3], primaryKey: 'id' })).toEqual({
			kind: 'inconclusive',
			message: "Harper didn't confirm the delete, and 1 of 3 records are still stored.",
		});
	});

	it('never calls a delete applied while records are stored, even under keys that came back as another type', () => {
		expect(judgeDeleteReadBack({ answer: [{ id: 42n }], keys: [42], primaryKey: 'id' })).toEqual({
			kind: 'inconclusive',
		});
	});

	it('matches binary keys by value', () => {
		expect(
			judgeDeleteReadBack({
				answer: [{ id: Uint8Array.from([1, 2]) }],
				keys: [Uint8Array.from([1, 2])],
				primaryKey: 'id',
			}),
		).toEqual({ kind: 'notApplied' });
	});
});
