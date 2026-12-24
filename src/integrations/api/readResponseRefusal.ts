import { errorText } from '@/lib/errorText';

const MAX_REFUSAL_LENGTH = 1000;
const MAX_REFUSAL_BYTES = 64 * 1024;

/** Harper's own words refusing a request, which can quote what the customer sent: withheld from RUM. */
export class HarperRefusalError extends Error {
	constructor(message: string, options?: { cause?: unknown }) {
		super(message, options);
		this.name = 'HarperRefusalError';
	}
}

/** The start of a refused response's body, which can be any size. The rest is cancelled, and a failed read is ''. */
export async function readRefusalText(response: Response): Promise<string> {
	const reader = response.body?.getReader();
	if (!reader) {
		return '';
	}
	const decoder = new TextDecoder();
	let text = '';
	let left = MAX_REFUSAL_BYTES;
	try {
		while (left > 0) {
			const { done, value } = await reader.read();
			if (done) {
				return text + decoder.decode();
			}
			text += decoder.decode(value.subarray(0, left), { stream: true });
			left -= value.length;
		}
	} catch {
		return '';
	}
	void reader.cancel().catch(() => {});
	return text;
}

/** Harper's own words in a refusal's body, if it gave any. */
export function refusalMessage(body: string): string | undefined {
	const text = body.trim();
	if (!text) {
		return undefined;
	}
	const parsed = parseJson(text);
	if (parsed && typeof parsed === 'object') {
		const { error, message, detail, title } = parsed as Record<string, unknown>;
		const said = errorText(error) ?? errorText(message) ?? errorText(detail) ?? errorText(title);
		if (said) {
			return said.slice(0, MAX_REFUSAL_LENGTH);
		}
	}
	return text.slice(0, MAX_REFUSAL_LENGTH);
}

/** Harper's own words from a refused `fetch` response, if it gave any. */
export async function readResponseRefusal(response: Response): Promise<string | undefined> {
	return refusalMessage(await readRefusalText(response));
}

export function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}
