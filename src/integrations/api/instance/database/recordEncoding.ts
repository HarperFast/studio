import { connectionGenerationOf } from '@/integrations/api/connectionGeneration';
import { isReadOperation } from '@/integrations/api/isReadOperation';
import { UnconfirmedWriteError } from '@/integrations/api/unansweredWrite';
import { isProxiedOperationsPath } from '@/lib/urls/isDirectOperationsUrl';
import { AxiosError, isAxiosError } from 'axios';
import type {
	AxiosInstance,
	AxiosRequestConfig,
	AxiosResponse,
	AxiosResponseHeaders,
	RawAxiosResponseHeaders,
} from 'axios';

/**
 * How an operation's records travel. CBOR keeps what JSON can't — Date, Map, binary, BigInt — and
 * Harper's operations API has accepted and returned it since 4.2. JSON stays the default so callers that
 * never see such values (the chat agent's tools, imports) are unchanged.
 */
export type RecordEncoding = 'json' | 'cbor';

interface CborCodec {
	encode: (value: unknown) => Uint8Array;
	decode: (bytes: Uint8Array) => unknown;
}

let codec: Promise<CborCodec> | undefined;

/** Loaded on first use, so cbor-x ships with the record editor rather than the app shell. */
function loadCborCodec(): Promise<CborCodec> {
	codec ??= import('cbor-x').then(({ Encoder, Decoder }) => {
		// `tagUint8Array: false` sends bytes as a plain CBOR byte string, which Harper decodes to a Buffer.
		// Tagged, it decodes to a bare Uint8Array, which a `Blob` attribute refuses
		// (`resources/Table.ts` only turns a string or a Buffer into a Blob).
		const encoder = new Encoder({ useRecords: false, tagUint8Array: false });
		const decoder = new Decoder({ useRecords: false });
		return {
			encode: (value) => encoder.encode(value),
			decode: (bytes) => decoder.decode(bytes),
		};
	}).catch((error: unknown) => {
		codec = undefined;
		throw error;
	});
	return codec;
}

/**
 * So the first CBOR read or write doesn't wait on the codec chunk: the grid's first page, or a Save already pressed.
 */
export function preloadRecordCodec(): void {
	loadCborCodec().catch(() => undefined);
}

/**
 * CBOR for a client that reaches the instance directly; JSON through Fabric's proxy, which is JSON past
 * central manager whatever Studio sends (host-manager `helpers/common.js` stringifies the body). Read from
 * the client's own `baseURL`, which is where its requests actually go. A missing or relative one resolves
 * against the page: production Local Studio is served by the instance it talks to.
 */
export function recordEncodingFor(instanceClient: Pick<AxiosInstance, 'defaults'>): RecordEncoding {
	let pathname: string;
	try {
		pathname = new URL(instanceClient.defaults.baseURL ?? '', globalThis.location?.href).pathname;
	} catch {
		return 'json';
	}
	return isProxiedOperationsPath(pathname) ? 'json' : 'cbor';
}

/** POST an operation, encoded as asked. Never falls back to JSON on its own: a CBOR write may have landed. */
export async function postOperation<T>(
	instanceClient: AxiosInstance,
	body: object,
	encoding: RecordEncoding = 'json',
	options?: {
		timeout?: number;
		skipGatewayRetry?: boolean;
		validateStatus?: AxiosRequestConfig['validateStatus'];
		/** A read's answer as JSON (or JSON text) while its body stays CBOR, for a list holding a Blob (harper#127). */
		answer?: 'json' | 'text';
	},
): Promise<AxiosResponse<T>> {
	// Read before any wait: the request must not go out on a connection made meanwhile.
	const generation = connectionGenerationOf(instanceClient);
	// Only when asked: an explicit `undefined` would read as a change to the client's default.
	const timeoutConfig = options?.timeout === undefined ? undefined : { timeout: options.timeout };
	const retryConfig = options?.skipGatewayRetry ? { skipGatewayRetry: true } : undefined;
	const statusConfig = options?.validateStatus ? { validateStatus: options.validateStatus } : undefined;
	if (encoding === 'json') {
		return instanceClient.post<T>('/', body, {
			__connectionGeneration: generation,
			...timeoutConfig,
			...retryConfig,
			...statusConfig,
		});
	}
	const { encode, decode } = await loadCborCodec();
	if (connectionGenerationOf(instanceClient) !== generation) {
		throw new Error(
			'The connection to this instance changed before the request was sent, so it was not sent. Try again.',
		);
	}
	const { operation } = body as { operation?: unknown };
	const shared = {
		__connectionGeneration: generation,
		...timeoutConfig,
		...retryConfig,
		...statusConfig,
		// The restart gate, gateway retry and unknown-outcome copy tell reads from writes by operation.
		harperOperation: typeof operation === 'string' ? operation : undefined,
		transformRequest: [(data: unknown) => data],
	};
	if (options?.answer) {
		// A write's JSON answer would skip the checks below that report an unconfirmed write.
		if (!isReadOperation(operation)) {
			throw new Error(`Only a read can take a JSON answer to a CBOR request, not ${String(operation)}.`);
		}
		return instanceClient.post<T>('/', new Uint8Array(encode(body)), {
			...shared,
			headers: { 'Content-Type': 'application/cbor', Accept: 'application/json' },
			responseType: options.answer,
		});
	}
	// A copy: the encoder returns a view into its reusable buffer, and the next encode overwrites it.
	return instanceClient.post<T>('/', new Uint8Array(encode(body)), {
		...shared,
		headers: { 'Content-Type': 'application/cbor', Accept: 'application/cbor' },
		responseType: 'arraybuffer',
		// Also applied to error responses, so `describeError` and the response interceptors see the same
		// decoded body they would for JSON.
		transformResponse: [
			(data: unknown, headers?: AxiosResponseHeaders, status?: number) =>
				decodeResponseBody(data, headers, decode, status, operation),
		],
	});
}

/**
 * Harper can't put a Blob in a CBOR answer (harper#127): on 5.4.3 `search_by_value` answers 500 naming it, and
 * `search_by_conditions` drops the connection mid-answer. A table can hold a Blob it doesn't declare, so a list
 * read that fails either way is read again as JSON. Only for reads: a write's outcome would be unknown.
 */
export async function readListFallingBackToJson<T>(
	instanceClient: AxiosInstance,
	encoding: RecordEncoding,
	read: (encoding: RecordEncoding) => Promise<T>,
): Promise<{ result: T; encoding: RecordEncoding }> {
	if (encoding === 'json') {
		return { result: await read('json'), encoding };
	}
	const generation = connectionGenerationOf(instanceClient);
	try {
		return { result: await read('cbor'), encoding };
	} catch (error) {
		if (!failedOnBlob(error) || connectionGenerationOf(instanceClient) !== generation) {
			throw error;
		}
		return { result: await read('json'), encoding: 'json' };
	}
}

function failedOnBlob(error: unknown): boolean {
	if (!isAxiosError(error)) {
		return false;
	}
	if (!error.response) {
		return error.code === AxiosError.ERR_NETWORK;
	}
	const message = (error.response.data as { error?: unknown } | undefined)?.error;
	return error.response.status === 500 && typeof message === 'string' && /\bblob\b/i.test(message);
}

/**
 * Decode by the response's content type, not the `Accept` sent: an intermediary's error, or a server that
 * ignored `Accept`, answers in JSON or text. An error body that won't decode comes back as text, so the
 * status still reaches the caller. A successful write answered with anything but a plain object is
 * unconfirmed, since Harper may have applied it. A successful read must be CBOR: a JSON copy has already
 * lost the types the editor would diff and write against.
 */
export function decodeResponseBody(
	data: unknown,
	headers: AxiosResponseHeaders | RawAxiosResponseHeaders | undefined,
	decode: (bytes: Uint8Array) => unknown,
	status?: number,
	operation?: unknown,
): unknown {
	const succeeded = status !== undefined && status >= 200 && status < 300;
	if (
		succeeded && isReadOperation(operation)
		&& mediaType(headers) !== 'application/cbor'
	) {
		throw new Error("Harper didn't answer in CBOR, so the record's types couldn't be read");
	}
	const answer = decodeBody(data, headers, decode, succeeded, operation);
	if (succeeded && !isReadOperation(operation) && !isPlainObject(answer)) {
		throw unconfirmedWrite();
	}
	return answer;
}

function isPlainObject(value: unknown): boolean {
	if (typeof value !== 'object' || value === null) {
		return false;
	}
	const prototype: unknown = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
}

function decodeBody(
	data: unknown,
	headers: AxiosResponseHeaders | RawAxiosResponseHeaders | undefined,
	decode: (bytes: Uint8Array) => unknown,
	succeeded: boolean,
	operation: unknown,
): unknown {
	let bytes: Uint8Array;
	if (data instanceof ArrayBuffer) {
		bytes = new Uint8Array(data);
	} else if (ArrayBuffer.isView(data)) {
		bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
	} else {
		return data;
	}
	if (bytes.byteLength === 0) {
		return '';
	}
	const contentType = mediaType(headers);
	if (contentType === 'application/cbor') {
		try {
			return decode(bytes);
		} catch (error) {
			if (succeeded) {
				throw isReadOperation(operation)
					? new Error("Harper's answer couldn't be decoded as CBOR", { cause: error })
					: unconfirmedWrite(error);
			}
		}
	}
	const text = new TextDecoder().decode(bytes);
	if (contentType.includes('json')) {
		try {
			return JSON.parse(text);
		} catch {
			return text;
		}
	}
	return text;
}

function unconfirmedWrite(cause?: unknown): UnconfirmedWriteError {
	return new UnconfirmedWriteError("Harper's answer couldn't be read, so the change may or may not have been saved.", {
		cause,
	});
}

function mediaType(headers: AxiosResponseHeaders | RawAxiosResponseHeaders | undefined): string {
	return String(headerValue(headers, 'content-type') ?? '').split(';')[0].trim().toLowerCase();
}

function headerValue(headers: AxiosResponseHeaders | RawAxiosResponseHeaders | undefined, name: string): unknown {
	if (!headers) {
		return undefined;
	}
	if (typeof (headers as AxiosResponseHeaders).get === 'function') {
		return (headers as AxiosResponseHeaders).get(name);
	}
	return Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1];
}
