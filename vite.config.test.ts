import path from 'node:path';
import type { Rolldown } from 'vite';
import { describe, expect, it } from 'vitest';
import viteConfig from './vite.config';

function buildConfig() {
	const config = viteConfig({ mode: 'prod', command: 'build', isSsrBuild: false, isPreview: false });
	if (typeof config === 'function' || config instanceof Promise) {
		throw new Error('vite.config.ts no longer returns a plain config object');
	}
	return config;
}

type ChunkGroup = Rolldown.CodeSplittingGroup;

function chunkOutput() {
	const output = buildConfig().build?.rollupOptions?.output;
	if (!output || Array.isArray(output)) { throw new Error('vite.config.ts no longer has a single build output'); }
	const { codeSplitting, chunkFileNames } = output;
	if (typeof codeSplitting !== 'object') { throw new Error('vite.config.ts no longer groups chunks'); }
	return { groups: codeSplitting.groups ?? [], chunkFileNames };
}

const inRepo = (file: string) => path.resolve(__dirname, file);

/** The chunk `file` is built into, given whether Studio's first screen imports it; undefined leaves it to the bundler. */
function chunkOf(file: string, { firstScreen }: { firstScreen: boolean }): string | undefined {
	const id = inRepo(file);
	const nameFor = ({ name, tags, test }: ChunkGroup) => {
		if (tags?.includes('$initial') && !firstScreen) { return undefined; }
		if (typeof test === 'function' && !test(id)) { return undefined; }
		return (typeof name === 'function' ? name(id, { getModuleInfo: () => null }) : name) ?? undefined;
	};
	return chunkOutput().groups.map(nameFor).find((name) => name !== undefined);
}

describe('chunk groups', () => {
	// `shouldKeepEvent` reads a `vendor-datadog` frame as neutral instrumentation (#1696).
	it.each([true, false])(
		'builds Datadog and the translation DOM guard into one chunk (first screen: %s)',
		(firstScreen) => {
			expect(chunkOf('src/lib/installBrowserTranslationDomGuard.ts', { firstScreen })).toBe('vendor-datadog');
			expect(chunkOf('node_modules/@datadog/browser-rum/esm/index.js', { firstScreen })).toBe('vendor-datadog');
			expect(chunkOutput().chunkFileNames).toBe('assets/[name]-[hash].js');
		},
	);

	it('names a library chunk only for what the first screen imports', () => {
		const dialog = 'node_modules/@radix-ui/react-dialog/dist/index.mjs';

		expect(chunkOf(dialog, { firstScreen: true })).toBe('vendor-ui');
		expect(chunkOf(dialog, { firstScreen: false })).toBeUndefined();
	});

	it('gives lazy pages one file for the code they share, and leaves each page and Monaco to the bundler', () => {
		expect(chunkOf('src/components/DataTable.tsx', { firstScreen: false })).toBe('shared');
		expect(chunkOf('node_modules/lucide-react/dist/esm/icons/trash.js', { firstScreen: false })).toBe('shared');
		expect(chunkOf('src/features/instance/log/index.tsx', { firstScreen: false })).toBeUndefined();
		expect(chunkOf('src/lib/monaco/setup.ts', { firstScreen: false })).toBeUndefined();
		expect(chunkOf('node_modules/monaco-editor/esm/vs/editor/editor.api.js', { firstScreen: false })).toBeUndefined();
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
