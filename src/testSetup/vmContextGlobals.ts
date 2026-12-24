import webStreams from 'node:stream/web';
import { afterAll, vi } from 'vitest';

// In the `vm` project a jsdom file sees only what jsdom's window has, and that has no web streams.
for (const [name, value] of Object.entries(webStreams)) {
	(globalThis as Record<string, unknown>)[name] ??= value;
}

// `process.env` belongs to the worker, not the file, so a stub left behind would reach the next file.
afterAll(() => {
	vi.unstubAllEnvs();
});
