import webStreams from 'node:stream/web';
import { afterAll, vi } from 'vitest';

// In the `vm` project a jsdom file sees only what jsdom's window has, and that has no web streams.
const WEB_STREAMS = [
	'CompressionStream',
	'DecompressionStream',
	'ReadableStream',
	'TextDecoderStream',
	'TextEncoderStream',
	'TransformStream',
	'WritableStream',
] as const;
for (const name of WEB_STREAMS) {
	(globalThis as Record<string, unknown>)[name] ??= webStreams[name];
}

// `process.env` belongs to the worker, not the file, so a stub left behind would reach the next file.
afterAll(() => {
	vi.unstubAllEnvs();
});
