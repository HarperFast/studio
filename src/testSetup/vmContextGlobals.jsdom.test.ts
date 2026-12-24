// @vitest-environment jsdom
import { expect, it } from 'vitest';

it('gives a jsdom test the web streams a browser has', async () => {
	const reader = new Response('hi').body!.pipeThrough(new TextDecoderStream()).getReader();
	expect(reader).toBeInstanceOf(ReadableStreamDefaultReader);
	expect(await reader.read()).toEqual({ done: false, value: 'hi' });
});

it('counts an error from Node itself as an Error', async () => {
	const failure = await new Response('{').json().catch((error: unknown) => error);
	expect(failure instanceof Error).toBe(true);
	expect(failure instanceof RangeError).toBe(false);
});
