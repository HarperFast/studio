import axios, { AxiosHeaders, type AxiosRequestConfig } from 'axios';
import { Decoder, Encoder } from 'cbor-x';
import { describe, expect, it } from 'vitest';
import { insertTableRecords } from './insertTableRecords';

const answer = { message: 'inserted 1 of 1 records', inserted_hashes: ['a'], skipped_hashes: [] };

function capturingClient(sent: AxiosRequestConfig[], cbor: boolean) {
	return axios.create({
		baseURL: 'https://instance.example.com:9925',
		adapter: async (config) => {
			sent.push(config);
			return {
				data: cbor ? Uint8Array.from(new Encoder({ useRecords: false }).encode(answer)).buffer : JSON.stringify(answer),
				status: 200,
				statusText: 'OK',
				headers: new AxiosHeaders({ 'content-type': cbor ? 'application/cbor' : 'application/json' }),
				config,
			};
		},
	});
}

describe('insertTableRecords', () => {
	it('inserts over CBOR when asked, so a Date arrives as a Date', async () => {
		const sent: AxiosRequestConfig[] = [];
		const born = new Date('2020-01-02T03:04:05.000Z');

		const data = await insertTableRecords({
			instanceClient: capturingClient(sent, true),
			databaseName: 'dev',
			tableName: 'dog',
			records: [{ born }],
			encoding: 'cbor',
		});

		expect(data).toEqual(answer);
		expect(sent[0].headers?.['Content-Type']).toBe('application/cbor');
		expect(new Decoder({ useRecords: false }).decode(sent[0].data as Uint8Array)).toEqual({
			operation: 'insert',
			database: 'dev',
			table: 'dog',
			records: [{ born }],
		});
	});

	it('inserts as JSON by default, as the chat agent tool still does', async () => {
		const sent: AxiosRequestConfig[] = [];

		await insertTableRecords({
			instanceClient: capturingClient(sent, false),
			databaseName: 'dev',
			tableName: 'dog',
			records: [{ name: 'Rex' }],
		});

		expect(JSON.parse(sent[0].data as string)).toEqual({
			operation: 'insert',
			database: 'dev',
			table: 'dog',
			records: [{ name: 'Rex' }],
		});
	});
});
