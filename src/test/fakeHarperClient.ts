import axios, { AxiosError, AxiosHeaders, type AxiosInstance } from 'axios';
import { Decoder, Encoder } from 'cbor-x';

// The options Harper's operations API answers with (`server/serverHelpers/contentTypes.ts`).
const harperEncoder = new Encoder({ useRecords: false, useToJSON: true });
const decoder = new Decoder({ useRecords: false });

interface FakeHarperReply {
	status?: number;
	body: unknown;
	/** Answer in JSON even to a CBOR request, as an intermediary or an error page would. */
	json?: boolean;
	drop?: boolean;
}

export interface FakeHarperRequest {
	body: Record<string, unknown>;
	cbor: boolean;
	/** Set on a CBOR request whose `Accept` asked for a JSON answer. */
	jsonAnswer?: true;
}

/**
 * A real axios client whose adapter stands in for a directly connected Harper: it decodes each request as
 * CBOR or JSON and answers as its `Accept` asks (JSON to a JSON request), so axios's own transforms run as in the app.
 */
export function fakeHarperClient(
	answer: (request: Record<string, unknown>, cbor: boolean) => FakeHarperReply,
	baseURL = 'https://ins-1.example.com:9925/',
): { client: AxiosInstance; requests: FakeHarperRequest[] } {
	const requests: FakeHarperRequest[] = [];
	const client = axios.create({
		baseURL,
		headers: { 'Content-Type': 'application/json' },
		adapter: async (config) => {
			const cbor = config.data instanceof Uint8Array;
			const body = (cbor ? decoder.decode(config.data as Uint8Array) : JSON.parse(String(config.data))) as Record<
				string,
				unknown
			>;
			const jsonAnswer = cbor
				&& !String(AxiosHeaders.from(config.headers as AxiosHeaders).get('Accept') ?? '').includes('application/cbor');
			requests.push(jsonAnswer ? { body, cbor, jsonAnswer } : { body, cbor });
			const reply = answer(body, cbor);
			if (reply.drop) {
				throw new AxiosError('Network Error', AxiosError.ERR_NETWORK, config);
			}
			const status = reply.status ?? 200;
			const json = reply.json || !cbor || jsonAnswer;
			const text = json ? writeJson(reply.body) : undefined;
			const response = {
				// `Uint8Array.from`: cbor-x hands back a view into a larger shared buffer under Node.
				data: config.responseType === 'arraybuffer'
					? Uint8Array.from(text === undefined ? harperEncoder.encode(reply.body) : new TextEncoder().encode(text))
						.buffer
					: text,
				status,
				statusText: String(status),
				headers: new AxiosHeaders({ 'content-type': json ? 'application/json' : 'application/cbor' }),
				config,
			};
			// A custom adapter settles the status itself; axios's built-in ones do it in `settle()`.
			const validateStatus = config.validateStatus ?? ((code: number) => code >= 200 && code < 300);
			if (!validateStatus(status)) {
				throw new AxiosError(
					`Request failed with status code ${status}`,
					AxiosError.ERR_BAD_RESPONSE,
					config,
					undefined,
					response,
				);
			}
			return response;
		},
	});
	return { client, requests };
}

/** JSON as Harper writes it, with a BigInt as its digits, which a JSON reader then rounds past 2^53. */
function writeJson(body: unknown): string {
	return JSON.stringify(body, (_key, value: unknown) => typeof value === 'bigint' ? `\u0000${value}\u0000` : value)
		.replace(/"\\u0000(-?\d+)\\u0000"/g, '$1');
}
