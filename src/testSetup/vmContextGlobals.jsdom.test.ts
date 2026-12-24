// @vitest-environment jsdom
import { expect, it } from 'vitest';

it('gives a jsdom test the web streams a browser has', async () => {
	const text = new Response('hi').body!.pipeThrough(new TextDecoderStream());
	expect(await text.getReader().read()).toEqual({ done: false, value: 'hi' });
});
