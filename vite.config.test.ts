import path from 'node:path';
import { describe, expect, it } from 'vitest';
import viteConfig from './vite.config';

function buildConfig() {
	const config = viteConfig({ mode: 'prod', command: 'build', isSsrBuild: false, isPreview: false });
	if (typeof config === 'function' || config instanceof Promise) {
		throw new Error('vite.config.ts no longer returns a plain config object');
	}
	return config;
}

function buildOutput() {
	return buildConfig().build?.rollupOptions?.output as { manualChunks?: unknown; chunkFileNames?: unknown };
}

// `shouldKeepEvent` reads a `vendor-datadog` frame as neutral instrumentation (#1696).
describe('manualChunks', () => {
	it('builds the translation DOM guard into the Datadog chunk', () => {
		const { manualChunks, chunkFileNames } = buildOutput();
		const guard = path.resolve(__dirname, 'src/lib/installBrowserTranslationDomGuard.ts');
		const chunkOf = manualChunks as (id: string) => string | undefined;

		expect(chunkOf(guard)).toBe('vendor-datadog');
		expect(chunkOf(path.resolve(__dirname, 'node_modules/@datadog/browser-rum/esm/index.js'))).toBe('vendor-datadog');
		expect(chunkFileNames).toBe('assets/[name]-[hash].js');
	});

	it('leaves the rest of Studio to the automatic split', () => {
		const chunkOf = buildOutput().manualChunks as (id: string) => string | undefined;

		expect(chunkOf(path.resolve(__dirname, 'src/main.tsx'))).toBeUndefined();
		expect(chunkOf(path.resolve(__dirname, 'src/lib/installStaleDeployReload.ts'))).toBeUndefined();
	});
});

// The Markdown worker has no `document`, which the package's `browser` build decodes entities with.
describe('decode-named-character-reference', () => {
	it('resolves to the build that decodes without a DOM', async () => {
		const aliases = buildConfig().resolve?.alias as Record<string, string> | undefined;
		const alias = aliases?.['decode-named-character-reference'] ?? '';
		expect(alias).toBe(path.resolve(__dirname, 'node_modules/decode-named-character-reference/index.js'));
		const { decodeNamedCharacterReference } = await import(alias);
		expect(decodeNamedCharacterReference('amp')).toBe('&');
		expect(decodeNamedCharacterReference('notAnEntity')).toBe(false);
	});
});
