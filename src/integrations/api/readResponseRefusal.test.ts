import { describe, expect, it, vi } from 'vitest';
import { readResponseRefusal } from './readResponseRefusal';

function answer(body: string): Response {
	return new Response(body, { status: 400 });
}

describe('readResponseRefusal', () => {
	it.each([
		['{"error":"no such project"}', 'no such project'],
		['{"message":"bad request"}', 'bad request'],
		['{"type":"about:blank","title":"Forbidden","detail":"not allowed"}', 'not allowed'],
		['{"title":"Forbidden"}', 'Forbidden'],
		['{"error":{"message":"nested"}}', 'nested'],
		['plain words', 'plain words'],
		['{"unrelated":1}', '{"unrelated":1}'],
	])('%s → %s', async (body, expected) => {
		expect(await readResponseRefusal(answer(body))).toBe(expected);
	});

	it('says nothing for an empty body', async () => {
		expect(await readResponseRefusal(answer('  '))).toBeUndefined();
	});

	it('decodes characters split between chunks', async () => {
		const bytes = new TextEncoder().encode('accès refusé');
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				bytes.forEach((_, i) => controller.enqueue(bytes.slice(i, i + 1)));
				controller.close();
			},
		});

		expect(await readResponseRefusal(new Response(body, { status: 400 }))).toBe('accès refusé');
	});

	it('says nothing when the body fails partway', async () => {
		const body = new ReadableStream<Uint8Array>({
			pull(controller) {
				controller.enqueue(new TextEncoder().encode('{"error":"half'));
				controller.error(new TypeError('network error'));
			},
		});

		expect(await readResponseRefusal(new Response(body, { status: 400 }))).toBeUndefined();
	});

	it('stops reading a body that never ends', async () => {
		const cancel = vi.fn();
		const pull = vi.fn((controller: ReadableStreamDefaultController<Uint8Array>) =>
			controller.enqueue(new Uint8Array(10_000).fill(120))
		);
		const body = new ReadableStream<Uint8Array>({
			pull,
			cancel,
		});

		expect(await readResponseRefusal(new Response(body, { status: 400 }))).toBe('x'.repeat(1000));
		expect(cancel).toHaveBeenCalledOnce();
		expect(pull.mock.calls.length).toBeLessThan(10);
	});

	it('caps a long answer', async () => {
		expect((await readResponseRefusal(answer('x'.repeat(5000))))?.length).toBe(1000);
	});
});
