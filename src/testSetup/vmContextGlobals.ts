import webStreams from 'node:stream/web';
import { runInThisContext } from 'node:vm';
import { aroundAll, vi } from 'vitest';

// In the `vm` project a jsdom file sees only what jsdom's window has, and that has no web streams.
const WEB_STREAMS = [
	'ByteLengthQueuingStrategy',
	'CompressionStream',
	'CountQueuingStrategy',
	'DecompressionStream',
	'ReadableByteStreamController',
	'ReadableStream',
	'ReadableStreamBYOBReader',
	'ReadableStreamBYOBRequest',
	'ReadableStreamDefaultController',
	'ReadableStreamDefaultReader',
	'TextDecoderStream',
	'TextEncoderStream',
	'TransformStream',
	'TransformStreamDefaultController',
	'WritableStream',
	'WritableStreamDefaultController',
	'WritableStreamDefaultWriter',
] as const;
for (const name of WEB_STREAMS) {
	(globalThis as Record<string, unknown>)[name] ??= webStreams[name];
}

// Errors from Node itself (fetch, URL, fs) are made outside the file's VM context, by Node's own `Error` class.
// `instanceof Error` must still see them, as it does in a browser.
const NodeError: unknown = runInThisContext('Error');
const isInstance = Function.prototype[Symbol.hasInstance];
Object.defineProperty(Error, Symbol.hasInstance, {
	configurable: true,
	value(this: unknown, value: unknown) {
		return isInstance.call(this, value) || (this === Error && isInstance.call(NodeError, value));
	},
});

// `process.env` belongs to the worker, not the file, so a stub left behind would reach the next file.
aroundAll(async (runSuite) => {
	try {
		await runSuite();
	} finally {
		vi.unstubAllEnvs();
	}
});
