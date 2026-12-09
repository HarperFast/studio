import axios, { AxiosError, AxiosHeaders, type AxiosRequestConfig } from 'axios';
import { Decoder, Encoder } from 'cbor-x';
import { describe, expect, it, vi } from 'vitest';
import { registerConnectionGeneration } from '../../connectionGeneration';
import { isReadRequest } from '../../isReadOperation';
import { UnconfirmedWriteError } from '../../unansweredWrite';
import { decodeResponseBody, postOperation, recordEncodingFor } from './recordEncoding';

// The same options Harper's operations API answers with (`server/serverHelpers/contentTypes.ts`).
const harperEncoder = new Encoder({ useRecords: false, useToJSON: true });
const decoder = new Decoder({ useRecords: false });

type Reply = { status: number; contentType?: string; body: Uint8Array | string };

function clientReplying(reply: Reply, sent: AxiosRequestConfig[] = []) {
	return axios.create({
		baseURL: 'https://instance.example.com:9925',
		headers: { 'Content-Type': 'application/json' },
		adapter: async (config) => {
			sent.push(config);
			const bytes = typeof reply.body === 'string' ? new TextEncoder().encode(reply.body) : reply.body;
			const response = {
				// As axios's XHR adapter hands over: text unless bytes were asked for. `Uint8Array.from`: cbor-x hands
				// back a view into a larger shared buffer under Node.
				data: config.responseType === 'arraybuffer' ? Uint8Array.from(bytes).buffer : new TextDecoder().decode(bytes),
				status: reply.status,
				statusText: String(reply.status),
				headers: new AxiosHeaders(reply.contentType ? { 'content-type': reply.contentType } : {}),
				config,
			};
			if (reply.status >= 400) {
				throw new AxiosError('failed', AxiosError.ERR_BAD_RESPONSE, config, undefined, response);
			}
			return response;
		},
	});
}

describe('recordEncodingFor', () => {
	it('uses CBOR for a client that reaches the instance directly', () => {
		expect(recordEncodingFor({ defaults: { baseURL: 'https://ins-1.example.com:9925/' } } as never)).toBe('cbor');
		expect(recordEncodingFor({ defaults: { baseURL: 'http://localhost:9925' } } as never)).toBe('cbor');
	});

	it('uses JSON through the Fabric proxy, which re-encodes as JSON whatever is sent', () => {
		expect(recordEncodingFor({ defaults: { baseURL: 'https://cm.example.com/Cluster/clu-1/operation' } } as never))
			.toBe('json');
		expect(recordEncodingFor({ defaults: { baseURL: 'https://cm.example.com/HDBInstance/ins-1/operation' } } as never))
			.toBe('json');
	});

	it('treats a missing base URL as the page itself, which is the instance in production Local Studio', () => {
		vi.stubGlobal('location', { href: 'https://instance.example.com:9925/studio/' });
		try {
			expect(recordEncodingFor({ defaults: {} } as never)).toBe('cbor');
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it('falls back to JSON for a base URL it cannot read', () => {
		expect(recordEncodingFor({ defaults: { baseURL: 'http://[' } } as never)).toBe('json');
	});
});

describe('postOperation', () => {
	const body = {
		operation: 'update',
		records: [{ id: 'o1', when: new Date(0), lookup: new Map([[1, 'a']]), big: 2n ** 70n }],
	};

	it('posts JSON by default', async () => {
		const client = { post: vi.fn().mockResolvedValue({ data: 'ok' }) };
		await postOperation(client as never, { operation: 'describe_all' });
		expect(client.post).toHaveBeenCalledWith('/', { operation: 'describe_all' }, { __connectionGeneration: undefined });
	});

	it('sends CBOR and decodes the CBOR answer', async () => {
		const sent: AxiosRequestConfig[] = [];
		const answer = { message: 'updated 1 of 1 records', bytes: new Uint8Array([1, 2]), when: new Date(5) };
		const client = clientReplying(
			{ status: 200, contentType: 'application/cbor', body: harperEncoder.encode(answer) },
			sent,
		);

		const response = await postOperation(client, body, 'cbor');

		expect(response.data).toEqual(answer);
		expect(sent[0].headers?.['Content-Type']).toBe('application/cbor');
		expect(sent[0].headers?.Accept).toBe('application/cbor');
		expect(decoder.decode(sent[0].data as Uint8Array)).toEqual(body);
	});

	it("takes a read's answer as JSON or text when asked, with the body still CBOR", async () => {
		const sent: AxiosRequestConfig[] = [];
		const client = clientReplying(
			{ status: 200, contentType: 'application/json', body: '[{"id":9007199254740993}]' },
			sent,
		);
		const search = { operation: 'search_by_conditions', conditions: [{ search_value: 2n ** 53n + 1n }] };

		const json = await postOperation(client, search, 'cbor', { answer: 'json' });
		const text = await postOperation(client, search, 'cbor', { answer: 'text' });

		expect(json.data).toEqual([{ id: 2 ** 53 }]);
		expect(text.data).toBe('[{"id":9007199254740993}]');
		expect(sent[0].headers?.Accept).toBe('application/json');
		expect(decoder.decode(sent[0].data as Uint8Array)).toEqual(search);
		expect(isReadRequest(sent[0])).toBe(true);
	});

	it('keeps a JSON error body readable in that mode', async () => {
		const client = clientReplying({ status: 400, contentType: 'application/json', body: '{"error":"bad"}' });

		await expect(postOperation(client, { operation: 'search_by_conditions' }, 'cbor', { answer: 'json' })).rejects
			.toMatchObject({ response: { status: 400, data: { error: 'bad' } } });
	});

	// A write answered in JSON would skip the checks that report an unconfirmed write.
	it('refuses a JSON answer for a write, without sending it', async () => {
		const sent: AxiosRequestConfig[] = [];
		const client = clientReplying({ status: 200, contentType: 'application/json', body: '{}' }, sent);

		await expect(postOperation(client, body, 'cbor', { answer: 'json' })).rejects.toThrow(
			'Only a read can take a JSON answer to a CBOR request, not update.',
		);
		expect(sent).toEqual([]);
	});

	// A CBOR body is bytes, so the restart gate, gateway retry and unknown-outcome copy can't read its operation.
	it('names its operation on the request, so a read is still treated as a read', async () => {
		const sent: AxiosRequestConfig[] = [];
		const client = clientReplying(
			{ status: 200, contentType: 'application/cbor', body: harperEncoder.encode({}) },
			sent,
		);

		await postOperation(client, { operation: 'search_by_id', ids: ['o1'] }, 'cbor');
		await postOperation(client, body, 'cbor');

		expect(isReadRequest(sent[0])).toBe(true);
		expect(isReadRequest(sent[1])).toBe(false);
	});

	it('sends bytes as a plain byte string, which Harper turns into a Blob, not a tagged typed array it refuses', async () => {
		const sent: AxiosRequestConfig[] = [];
		const client = clientReplying(
			{ status: 200, contentType: 'application/cbor', body: harperEncoder.encode({}) },
			sent,
		);

		await postOperation(client, { bytes: new Uint8Array([0xff]) }, 'cbor');

		// `41 ff`: a one-byte byte string (major type 2), with no tag 64 (`d8 40`) in front of it.
		const sentBytes = Array.from(sent[0].data as Uint8Array);
		expect(sentBytes.slice(-3)).toEqual([0x73, 0x41, 0xff]);
		expect(Buffer.from(sentBytes).toString('hex')).not.toContain('d840');
	});

	// With `useRecords: false` an untagged CBOR map decodes as a plain object, so a Map survives only as tag 259.
	it('keeps empty, string-keyed and nested Maps as Maps both ways', async () => {
		const sent: AxiosRequestConfig[] = [];
		const record = {
			empty: new Map(),
			strMap: new Map<string, unknown>([['k', 1], ['j', { x: 2 }]]),
			obj: { k: 1 },
			nested: { inner: new Map([['a', 'b']]) },
		};
		const client = clientReplying(
			{ status: 200, contentType: 'application/cbor', body: harperEncoder.encode({ records: [record] }) },
			sent,
		);

		const response = await postOperation<{ records: (typeof record)[] }>(client, { records: [record] }, 'cbor');

		expect(Buffer.from(sent[0].data as Uint8Array).toString('hex')).toContain('d90103');
		expect(decoder.decode(sent[0].data as Uint8Array)).toEqual({ records: [record] });
		const [answer] = response.data.records;
		expect(answer.empty).toBeInstanceOf(Map);
		expect(answer.strMap).toEqual(record.strMap);
		expect(answer.strMap).toBeInstanceOf(Map);
		expect(answer.obj).not.toBeInstanceOf(Map);
		expect(answer.nested.inner).toBeInstanceOf(Map);
	});

	it('sends its own copy of the encoded bytes, which the next encode cannot overwrite', async () => {
		const sent: AxiosRequestConfig[] = [];
		const client = clientReplying(
			{ status: 200, contentType: 'application/cbor', body: harperEncoder.encode({}) },
			sent,
		);

		await postOperation(client, { first: 'x'.repeat(40) }, 'cbor');
		await postOperation(client, { second: 'y'.repeat(40) }, 'cbor');

		expect(decoder.decode(sent[0].data as Uint8Array)).toEqual({ first: 'x'.repeat(40) });
	});

	it('keeps the status and the decoded Harper error on a failed write', async () => {
		const client = clientReplying({
			status: 400,
			contentType: 'application/cbor',
			body: harperEncoder.encode({ error: 'Value in property bytes must be a Buffer or Uint8Array' }),
		});

		const failure = await failureOf(postOperation(client, body, 'cbor'));

		expect(failure.response?.status).toBe(400);
		expect(failure.response?.data).toEqual({
			error: 'Value in property bytes must be a Buffer or Uint8Array',
		});
	});

	it('reads an error that arrives as JSON or as text, whatever was asked for', async () => {
		const json = await failureOf(postOperation(
			clientReplying({ status: 401, contentType: 'application/json; charset=utf-8', body: '{"error":"Login failed"}' }),
			body,
			'cbor',
		));
		expect(json.response?.data).toEqual({ error: 'Login failed' });

		const html = await failureOf(postOperation(
			clientReplying({ status: 502, contentType: 'text/html', body: '<h1>Bad Gateway</h1>' }),
			body,
			'cbor',
		));
		expect(html.response?.status).toBe(502);
		expect(html.response?.data).toBe('<h1>Bad Gateway</h1>');
	});

	it('sends nothing when the connection is replaced while the codec loads', async () => {
		const sent: AxiosRequestConfig[] = [];
		const client = clientReplying(
			{ status: 200, contentType: 'application/cbor', body: harperEncoder.encode({}) },
			sent,
		);
		let generation = 1;
		registerConnectionGeneration(client, () => generation);

		const pending = postOperation(client, { operation: 'insert', records: [{ id: 'o1' }] }, 'cbor');
		generation = 2;

		await expect(pending).rejects.toThrow(/connection to this instance changed/);
		expect(sent).toHaveLength(0);
		await postOperation(client, { operation: 'insert', records: [{ id: 'o1' }] }, 'cbor');
		expect(sent).toHaveLength(1);
	});

	it.each(['json', 'cbor'] as const)(
		'stamps a %s request with the connection it was issued under, so a reconnect before it is sent cancels it',
		async (encoding) => {
			const sent: AxiosRequestConfig[] = [];
			const client = clientReplying(
				{ status: 200, contentType: 'application/cbor', body: harperEncoder.encode({}) },
				sent,
			);
			registerConnectionGeneration(client, () => 7);

			await postOperation(client, { operation: 'insert', records: [{ id: 'o1' }] }, encoding);

			expect(sent[0].__connectionGeneration).toBe(7);
		},
	);
});

async function failureOf(request: Promise<unknown>): Promise<AxiosError> {
	const failure = await request.then(() => undefined, (error: unknown) => error);
	expect(failure).toBeInstanceOf(AxiosError);
	return failure as AxiosError;
}

describe('decodeResponseBody', () => {
	const decode = (bytes: Uint8Array) => decoder.decode(bytes);

	it('returns a malformed CBOR error body as text, so the status still reaches the caller', () => {
		const bytes = new Uint8Array([0xff, 0x41]);
		expect(
			typeof decodeResponseBody(bytes.buffer, new AxiosHeaders({ 'content-type': 'application/cbor' }), decode, 500),
		).toBe('string');
	});

	it('fails a successful request whose CBOR body is malformed, rather than handing on text as records', async () => {
		const client = clientReplying({ status: 200, contentType: 'application/cbor', body: new Uint8Array([0xff, 0x41]) });

		await expect(postOperation(client, { operation: 'search_by_id' }, 'cbor')).rejects.toThrow(
			"Harper's answer couldn't be decoded as CBOR",
		);
	});

	it('reports a write whose successful answer is malformed as unconfirmed, since it may have landed', async () => {
		const client = clientReplying({ status: 200, contentType: 'application/cbor', body: new Uint8Array([0xff, 0x41]) });

		await expect(postOperation(client, { operation: 'update', records: [{ id: 'o1' }] }, 'cbor')).rejects
			.toBeInstanceOf(UnconfirmedWriteError);
	});

	it('reports a successful write answered with no record as unconfirmed, before any interceptor reads it', async () => {
		const answers: Reply[] = [
			{ status: 200, contentType: 'application/cbor', body: harperEncoder.encode(null) },
			{ status: 204, body: new Uint8Array() },
			{ status: 200, contentType: 'text/plain', body: 'ok' },
			{ status: 200, contentType: 'application/cbor', body: harperEncoder.encode([]) },
			{ status: 200, contentType: 'application/cbor', body: harperEncoder.encode(new Uint8Array([1])) },
			{ status: 200, contentType: 'application/cbor', body: harperEncoder.encode(new Map([['a', 1]])) },
		];
		for (const answer of answers) {
			await expect(postOperation(clientReplying(answer), { operation: 'insert', records: [{ id: 'o1' }] }, 'cbor'))
				.rejects.toBeInstanceOf(UnconfirmedWriteError);
		}
		const read = clientReplying({ status: 200, contentType: 'application/cbor', body: harperEncoder.encode(null) });
		expect((await postOperation(read, { operation: 'search_by_id', ids: ['o1'] }, 'cbor')).data).toBeNull();
	});

	it('refuses a successful read answered in anything but CBOR, whose types are already lost', async () => {
		for (
			const reply of [
				{ status: 200, contentType: 'application/json', body: '[{"id":"o1","when":"1970-01-01T00:00:00.000Z"}]' },
				{ status: 200, body: new Uint8Array() },
			]
		) {
			await expect(postOperation(clientReplying(reply), { operation: 'search_by_id', ids: ['o1'] }, 'cbor'))
				.rejects.toThrow("Harper didn't answer in CBOR");
		}
	});

	it('refuses a read whose media type only mentions CBOR', async () => {
		const client = clientReplying({
			status: 200,
			contentType: 'application/cbor-seq',
			body: harperEncoder.encode([{ id: 'o1' }]),
		});
		await expect(postOperation(client, { operation: 'search_by_id', ids: ['o1'] }, 'cbor')).rejects.toThrow(
			"Harper didn't answer in CBOR",
		);
	});

	it('reads a CBOR answer whatever the case of its content type, or its parameters', async () => {
		const answer = [{ id: 'o1' }];
		const client = clientReplying({
			status: 200,
			contentType: 'Application/CBOR; charset=binary',
			body: harperEncoder.encode(answer),
		});
		await expect(postOperation(client, { operation: 'search_by_id', ids: ['o1'] }, 'cbor')).resolves.toMatchObject({
			data: answer,
		});
	});

	it('returns an empty body as an empty string, as axios does', () => {
		expect(decodeResponseBody(new ArrayBuffer(0), new AxiosHeaders({ 'content-type': 'application/cbor' }), decode))
			.toBe('');
	});

	it('leaves a body that is not bytes alone', () => {
		expect(decodeResponseBody({ already: 'decoded' }, undefined, decode)).toEqual({ already: 'decoded' });
	});

	it('reads raw header objects too', () => {
		expect(
			decodeResponseBody(new TextEncoder().encode('{"a":1}').buffer, { 'Content-Type': 'application/json' }, decode),
		)
			.toEqual({ a: 1 });
	});
});
