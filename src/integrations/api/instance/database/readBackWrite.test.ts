import { getInstanceClient } from '@/config/getInstanceClient';
import { authStore } from '@/features/auth/store/authStore';
import {
	isUnknownWriteOutcome,
	ReadBackInconclusiveError,
	UnconfirmedWriteError,
	WriteNotAppliedError,
} from '@/integrations/api/unansweredWrite';
import { fakeHarperClient } from '@/test/fakeHarperClient';
import axios, { AxiosError, AxiosHeaders, type InternalAxiosRequestConfig } from 'axios';
import { Decoder, Encoder } from 'cbor-x';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deleteTableRecords } from './deleteTableRecords';
import {
	CONFIRMED_BY_READ_BACK,
	READ_BACK_TIMEOUT_MS,
	type ReadBack,
	readBackByKeys,
	readBackFailed,
	type ReadBackTarget,
	refreshesOpenRecordAfter,
	refreshesTableAfter,
	settleByReadBack,
} from './readBackWrite';
import { updateTableRecords } from './updateTableRecords';

const COPY = { title: "The record wasn't updated", message: 'Your edit is still in the editor.' };

function unanswered(): AxiosError {
	const config = { data: JSON.stringify({ operation: 'update' }), headers: new AxiosHeaders() };
	return new AxiosError('Network Error', AxiosError.ERR_NETWORK, config as InternalAxiosRequestConfig);
}

function readingBack(read: ReadBack['read']): ReadBack {
	return { read, connectionGeneration: () => 1 };
}

describe('settleByReadBack', () => {
	it("passes Harper's answer through and never reads back when the write is answered", async () => {
		const read = vi.fn();

		await expect(settleByReadBack(async () => ({ update_hashes: [1] }), readingBack(read), COPY)).resolves.toEqual({
			update_hashes: [1],
		});
		expect(read).not.toHaveBeenCalled();
	});

	it('leaves an ordinary failure alone: it says what happened, so there is nothing to settle', async () => {
		const refused = new Error('Harper refused the record');
		const read = vi.fn();

		await expect(settleByReadBack(() => Promise.reject(refused), readingBack(read), COPY)).rejects.toBe(refused);
		expect(read).not.toHaveBeenCalled();
	});

	it('reports success when the stored records show a write whose answer never arrived', async () => {
		await expect(
			settleByReadBack(() => Promise.reject(unanswered()), readingBack(async () => ({ kind: 'applied' })), COPY),
		).resolves.toBe(CONFIRMED_BY_READ_BACK);
	});

	it('turns an unknown outcome into a plain, titled failure when nothing landed', async () => {
		const lost = new UnconfirmedWriteError("Harper's answer couldn't be read");

		const error = await settleByReadBack(
			() => Promise.reject(lost),
			readingBack(async () => ({ kind: 'notApplied', sameNode: true })),
			COPY,
		).catch((caught: unknown) => caught);

		expect(error).toBeInstanceOf(WriteNotAppliedError);
		expect(error).toMatchObject({ title: COPY.title, message: COPY.message, cause: lost });
		// No longer an unknown outcome, so the global toast doesn't call it one.
		expect(isUnknownWriteOutcome(error)).toBe(false);
	});

	it('keeps an unreadable answer unknown when the read may not have reached the node that answered', async () => {
		const lost = new UnconfirmedWriteError("Harper's answer couldn't be read");

		const error = await settleByReadBack(
			() => Promise.reject(lost),
			readingBack(async () => ({ kind: 'notApplied' })),
			COPY,
		)
			.catch((caught: unknown) => caught);

		expect(error).toBeInstanceOf(ReadBackInconclusiveError);
		expect(error).toMatchObject({ storedUnchanged: true, cause: lost });
	});

	it('keeps an unknown outcome unknown when the stored records match neither side, in the verdict’s words', async () => {
		const error = await settleByReadBack(
			() => Promise.reject(unanswered()),
			readingBack(async () => ({ kind: 'inconclusive', message: '1 of 2 records are still stored.' })),
			COPY,
		).catch((caught: unknown) => caught);

		expect(error).toBeInstanceOf(ReadBackInconclusiveError);
		expect(isUnknownWriteOutcome(error)).toBe(true);
		expect((error as Error).message).toBe('1 of 2 records are still stored.');
		expect(readBackFailed(error)).toBe(false);

		const generic = await settleByReadBack(
			() => Promise.reject(unanswered()),
			readingBack(async () => ({ kind: 'inconclusive' })),
			COPY,
		).catch((caught: unknown) => caught);
		expect((generic as Error).message).toBe(
			"Harper didn't confirm the change, and the stored records match neither the change nor what was there before.",
		);
		expect(generic).toMatchObject({ storedUnchanged: false });

		const unchanged = await settleByReadBack(
			() => Promise.reject(unanswered()),
			readingBack(async () => ({ kind: 'inconclusive', storedUnchanged: true })),
			COPY,
		).catch((caught: unknown) => caught);
		expect(unchanged).toMatchObject({ storedUnchanged: true });
	});

	it('keeps it unknown when nothing landed but Harper never answered, since the write may still land', async () => {
		const original = unanswered();

		const error = await settleByReadBack(
			() => Promise.reject(original),
			readingBack(async () => ({ kind: 'notApplied' })),
			COPY,
		)
			.catch((caught: unknown) => caught);

		expect(error).toBeInstanceOf(ReadBackInconclusiveError);
		expect(error).toMatchObject({ storedUnchanged: true, cause: original });
		expect((error as Error).message).toContain('It may still land');
	});

	it("rethrows the write's own error when the read fails, and marks it so callers don't refetch", async () => {
		const original = unanswered();

		const error = await settleByReadBack(
			() => Promise.reject(original),
			readingBack(() => Promise.reject(new Error('read failed too'))),
			COPY,
		).catch((caught: unknown) => caught);

		expect(error).toBe(original);
		expect(readBackFailed(error)).toBe(true);
		expect(readBackFailed(unanswered())).toBe(false);
	});

	it('leaves an unknown outcome as it is when nothing could identify the records', async () => {
		const original = unanswered();

		await expect(settleByReadBack(() => Promise.reject(original), undefined, COPY)).rejects.toBe(original);
		expect(readBackFailed(original)).toBe(false);
	});
});

describe('readBackByKeys', () => {
	const target: ReadBackTarget = {
		instanceClient: axios.create(),
		entityType: 'instance',
		databaseName: 'dev',
		tableName: 'dog',
		encoding: 'json',
		primaryKeyType: undefined,
	};
	const judge = () => ({ kind: 'applied' }) as const;

	it('reads back the keys search_by_id can look up', () => {
		expect(readBackByKeys(target, ['a', 1, 2.5, Number.MAX_SAFE_INTEGER], judge)).toBeDefined();
	});

	it.each([undefined, 'ID', 'Id', 'String', 'string', 'Int', 'Long', 'Float'])(
		'reads back a %s key',
		(primaryKeyType) => {
			expect(readBackByKeys({ ...target, primaryKeyType }, ['a'], judge)).toBeDefined();
		},
	);

	it.each(['Date', 'Bytes', 'BigInt', 'Boolean', 'Any'])(
		'skips a declared %s key, which the grid holds as a string search_by_id finds nothing under',
		(primaryKeyType) => {
			expect(readBackByKeys({ ...target, primaryKeyType }, ['2026-12-08T10:00:00.000Z'], judge)).toBeUndefined();
		},
	);

	it.each([
		['no keys', []],
		['a missing key', ['a', undefined]],
		['a composite key', [['a', 1]]],
		['a BigInt', [9007199254740993n]],
		['a Date', [new Date(0)]],
		['binary', [Uint8Array.from([1])]],
		['a number the grid may have rounded', [2 ** 53]],
		['a non-finite number', [Number.NaN]],
	])('skips %s', (_case, keys) => {
		expect(readBackByKeys(target, keys, judge)).toBeUndefined();
	});

	describe('a BigInt key', () => {
		const key = 2n ** 54n + 1n;

		it.each([undefined, 'BigInt', 'Any'])(
			'reads one back with an exact search, since search_by_id refuses it (%s key)',
			async (primaryKeyType) => {
				const { client, requests } = fakeHarperClient(() => ({ body: [{ id: key, name: 'Rex' }] }));
				const seen = vi.fn(() => ({ kind: 'applied' }) as const);
				const readBack = readBackByKeys(
					{ ...target, instanceClient: client, encoding: 'cbor', primaryKey: 'id', primaryKeyType },
					[key],
					seen,
				);

				await expect(readBack?.read()).resolves.toEqual({ kind: 'applied' });
				expect(seen).toHaveBeenCalledWith([{ id: key, name: 'Rex' }]);
				expect(requests).toEqual([{
					cbor: true,
					body: expect.objectContaining({
						operation: 'search_by_conditions',
						conditions: [{ search_attribute: 'id', search_type: 'equals', search_value: key }],
					}),
				}]);
			},
		);

		it.each([
			['over JSON', { encoding: 'json' as const, primaryKey: 'id' }, [key]],
			['without the primary key to search', { encoding: 'cbor' as const }, [key]],
			['among several keys', { encoding: 'cbor' as const, primaryKey: 'id' }, [key, key + 1n]],
			['on a String key, which refuses one', {
				encoding: 'cbor' as const,
				primaryKey: 'id',
				primaryKeyType: 'String',
			}, [key]],
		])('skips one %s', (_case, change, keys) => {
			expect(readBackByKeys({ ...target, ...change }, keys, judge)).toBeUndefined();
		});
	});
});

describe('what a failed write refreshes', () => {
	const unreadableFailedRead = async () =>
		settleByReadBack(
			() => Promise.reject(unanswered()),
			readingBack(() => Promise.reject(new Error('read failed'))),
			COPY,
		).catch((caught: unknown) => caught);

	it.each([
		['not applied', () => new WriteNotAppliedError('t', 'm'), true, false],
		['inconclusive, records changed', () => new ReadBackInconclusiveError('m'), true, true],
		[
			'inconclusive, records unchanged',
			() => new ReadBackInconclusiveError('m', { storedUnchanged: true }),
			true,
			false,
		],
		['unknown, no read-back', () => unanswered(), true, false],
		['unknown, read-back failed', unreadableFailedRead, false, false],
		['refused', () => new Error('refused'), false, false],
	])('%s', async (_case, error, table, openRecord) => {
		const failure = await error();
		expect([refreshesTableAfter(failure), refreshesOpenRecordAfter(failure)]).toEqual([table, openRecord]);
	});
});

describe('reading back on a connection replaced while the write waited', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	function directConnection() {
		const connection = { token: 'jwt-alice', generation: 1 };
		vi.spyOn(authStore, 'checkForBasicAuth').mockReturnValue(undefined);
		vi.spyOn(authStore, 'getOperationsUrl').mockReturnValue('https://clu-1.example.com:9925/');
		vi.spyOn(authStore, 'getOperationToken').mockImplementation(() => connection.token);
		vi.spyOn(authStore, 'getConnectionGeneration').mockImplementation(() => connection.generation);
		const reconnect = () => {
			connection.token = 'jwt-bob';
			connection.generation += 1;
		};
		return { reconnect, instanceClient: getInstanceClient({ id: 'clu-1' }) };
	}

	function held() {
		let release!: () => void;
		const released = new Promise<void>((resolve) => {
			release = resolve;
		});
		return { released, release };
	}

	function deleteHolding(instanceClient: ReturnType<typeof getInstanceClient>) {
		const write = held();
		const read = held();
		const reads: string[] = [];
		const sent = vi.fn();
		let readDropped = false;
		instanceClient.defaults.adapter = async (config) => {
			const { operation } = JSON.parse(String(config.data)) as { operation: string };
			if (operation === 'delete') {
				sent();
				await write.released;
				throw new AxiosError('timeout of 60000ms exceeded', AxiosError.ECONNABORTED, config);
			}
			reads.push(String(config.headers.Authorization));
			await read.released;
			if (readDropped) {
				throw new AxiosError('Network Error', AxiosError.ERR_NETWORK, config);
			}
			return { data: [], status: 200, statusText: 'OK', headers: {}, config };
		};
		const settled = settleByReadBack(
			() => deleteTableRecords({ instanceClient, databaseName: 'dev', tableName: 'dog', hashValues: ['a'] }),
			readBackByKeys(
				{
					instanceClient,
					entityType: 'cluster',
					databaseName: 'dev',
					tableName: 'dog',
					encoding: 'json',
					primaryKeyType: 'ID',
				},
				['a'],
				(answer) => (answer as unknown[]).length === 0 ? { kind: 'applied' } : { kind: 'notApplied' },
			),
			COPY,
		).catch((caught: unknown) => caught);
		const dropRead = () => {
			readDropped = true;
			read.release();
		};
		return { settled, reads, sent, timeOut: write.release, answerRead: read.release, dropRead };
	}

	it('confirms a timed-out delete from an empty read on the same connection', async () => {
		const { instanceClient } = directConnection();
		const { settled, reads, sent, timeOut, answerRead } = deleteHolding(instanceClient);

		await vi.waitFor(() => expect(sent).toHaveBeenCalled());
		timeOut();
		answerRead();

		await expect(settled).resolves.toBe(CONFIRMED_BY_READ_BACK);
		expect(reads).toEqual(['Bearer jwt-alice']);
	});

	it("keeps the delete's outcome unknown and sends no read once the connection is replaced", async () => {
		const { instanceClient, reconnect } = directConnection();
		const { settled, reads, sent, timeOut, answerRead } = deleteHolding(instanceClient);

		await vi.waitFor(() => expect(sent).toHaveBeenCalled());
		reconnect();
		timeOut();
		answerRead();

		const error = await settled;
		expect(reads).toEqual([]);
		expect(error).toMatchObject({ code: AxiosError.ECONNABORTED });
		expect(isUnknownWriteOutcome(error)).toBe(true);
	});

	it('keeps it unknown when the connection is replaced while the read is out', async () => {
		const { instanceClient, reconnect } = directConnection();
		const { settled, reads, sent, timeOut, answerRead } = deleteHolding(instanceClient);

		await vi.waitFor(() => expect(sent).toHaveBeenCalled());
		timeOut();
		await vi.waitFor(() => expect(reads).toHaveLength(1));
		reconnect();
		answerRead();

		const error = await settled;
		expect(error).toMatchObject({ code: AxiosError.ECONNABORTED });
		expect(isUnknownWriteOutcome(error)).toBe(true);
		expect(readBackFailed(error)).toBe(false);
	});

	it('still refreshes the grid when the read fails after the connection is replaced', async () => {
		const { instanceClient, reconnect } = directConnection();
		const { settled, reads, sent, timeOut, dropRead } = deleteHolding(instanceClient);

		await vi.waitFor(() => expect(sent).toHaveBeenCalled());
		timeOut();
		await vi.waitFor(() => expect(reads).toHaveLength(1));
		reconnect();
		dropRead();

		const error = await settled;
		expect(error).toMatchObject({ code: AxiosError.ECONNABORTED });
		expect(readBackFailed(error)).toBe(false);
		expect(refreshesTableAfter(error)).toBe(true);
	});

	it('marks a read that fails on the same connection, so the grid does not refetch', async () => {
		const { instanceClient } = directConnection();
		const { settled, reads, sent, timeOut, dropRead } = deleteHolding(instanceClient);

		await vi.waitFor(() => expect(sent).toHaveBeenCalled());
		timeOut();
		await vi.waitFor(() => expect(reads).toHaveLength(1));
		dropRead();

		const error = await settled;
		expect(error).toMatchObject({ code: AxiosError.ECONNABORTED });
		expect(readBackFailed(error)).toBe(true);
		expect(refreshesTableAfter(error)).toBe(false);
	});
});

describe('settling a CBOR update whose answer could not be decoded', () => {
	const encoder = new Encoder({ useRecords: false, tagUint8Array: false });
	const decoder = new Decoder({ useRecords: false });

	// Harper applies the update, then its answer arrives cut short: a map that promises three entries and ends inside
	// the first key. The read-back that follows gets the stored record.
	function client(stored: Record<string, unknown>[], seen: InternalAxiosRequestConfig[]) {
		return axios.create({
			baseURL: 'https://ins-1.example.com:9925/',
			adapter: async (config) => {
				seen.push(config);
				const { operation } = decoder.decode(config.data as Uint8Array) as { operation: string };
				const body = operation === 'update'
					? Uint8Array.from([0xa3, 0x67, 0x6d, 0x65, 0x73])
					: Uint8Array.from(encoder.encode(stored));
				return {
					data: body.buffer,
					status: 200,
					statusText: 'OK',
					headers: new AxiosHeaders({ 'content-type': 'application/cbor' }),
					config,
				};
			},
		});
	}

	function save(
		instanceClient: ReturnType<typeof axios.create>,
		sent: Record<string, unknown>,
		entityType: ReadBackTarget['entityType'] = 'instance',
	) {
		return settleByReadBack(
			() =>
				updateTableRecords({
					instanceClient,
					databaseName: 'dev',
					tableName: 'dog',
					records: [sent],
					encoding: 'cbor',
				}),
			readBackByKeys(
				{ instanceClient, entityType, databaseName: 'dev', tableName: 'dog', encoding: 'cbor', primaryKeyType: 'ID' },
				[sent.id],
				(answer) =>
					(answer as Record<string, unknown>[]).some((record) => record.name === sent.name)
						? { kind: 'applied' }
						: { kind: 'notApplied' },
			),
			COPY,
		);
	}

	it('confirms the save from the stored record instead of reporting an unknown outcome', async () => {
		const seen: InternalAxiosRequestConfig[] = [];

		await expect(save(client([{ id: 1, name: 'Rex' }], seen), { id: 1, name: 'Rex' })).resolves.toBe(
			CONFIRMED_BY_READ_BACK,
		);
		// One write and one short read, by key.
		expect(seen.map((config) => (decoder.decode(config.data as Uint8Array) as { operation: string }).operation))
			.toEqual(['update', 'search_by_id']);
		expect(seen[0].timeout).toBe(0);
		expect(seen[1]).toMatchObject({ timeout: READ_BACK_TIMEOUT_MS, skipGatewayRetry: true });
	});

	it('says the save did not land when the instance that answered still holds the old value', async () => {
		await expect(save(client([{ id: 1, name: 'Fido' }], []), { id: 1, name: 'Rex' })).rejects.toBeInstanceOf(
			WriteNotAppliedError,
		);
	});

	it("keeps the outcome unknown through a cluster's address, whose read may reach a node without the write yet", async () => {
		const error = await save(client([{ id: 1, name: 'Fido' }], []), { id: 1, name: 'Rex' }, 'cluster').catch((
			caught: unknown,
		) => caught);

		expect(error).toBeInstanceOf(ReadBackInconclusiveError);
		expect(error).toMatchObject({ storedUnchanged: true });
	});
});
