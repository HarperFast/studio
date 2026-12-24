import { Buffer } from 'node:buffer';
import type { Plugin, Rolldown } from 'vite';

type Bundle = Record<
	string,
	Pick<Rolldown.OutputChunk, 'type' | 'fileName' | 'code' | 'isEntry' | 'imports' | 'modules'> | { type: 'asset' }
>;

/** The entry chunks and everything they import statically: what a browser downloads before Studio can draw. */
function firstDownload(bundle: Bundle) {
	const chunks = new Map(
		Object.values(bundle).flatMap((output) => output.type === 'chunk' ? [[output.fileName, output] as const] : []),
	);
	const needed = new Set([...chunks.values()].filter((chunk) => chunk.isEntry).map((chunk) => chunk.fileName));
	// A Set visits what is added to it while it is being walked.
	for (const fileName of needed) {
		for (const imported of chunks.get(fileName)?.imports ?? []) {
			needed.add(imported);
		}
	}
	return [...needed].flatMap((fileName) => chunks.get(fileName) ?? []);
}

/** `node_modules/.pnpm/…/node_modules/zod/v4/x.js` → `zod`; `/repo/src/features/auth/SignIn.tsx` → `src/features/auth`. */
function sourceOf(moduleId: string): string {
	const id = moduleId.replace(/\\/g, '/');
	const inPackage = id.split('/node_modules/').slice(1).at(-1);
	if (inPackage) {
		return inPackage.split('/').slice(0, inPackage.startsWith('@') ? 2 : 1).join('/');
	}
	const inSource = id.slice(id.lastIndexOf('/src/') + 1);
	return inSource.split('/').slice(0, -1).slice(0, 4).join('/') || inSource;
}

const kilobytes = (bytes: number) => `${Math.round(bytes / 1000).toLocaleString('en-US')} kB`;

export function overBudgetMessage(bundle: Bundle, maxBytes: number): string | undefined {
	const chunks = firstDownload(bundle);
	const bytes = chunks.reduce((sum, chunk) => sum + Buffer.byteLength(chunk.code), 0);
	if (bytes <= maxBytes) {
		return undefined;
	}
	const sizes = new Map<string, number>();
	for (const chunk of chunks) {
		for (const [id, { renderedLength }] of Object.entries(chunk.modules)) {
			const source = sourceOf(id);
			sizes.set(source, (sizes.get(source) ?? 0) + renderedLength);
		}
	}
	const largest = [...sizes].sort(([, a], [, b]) => b - a).slice(0, 15);
	return [
		`Studio downloads ${kilobytes(bytes)} of JavaScript before it can draw anything, over the budget of ${
			kilobytes(maxBytes)
		} (FIRST_DOWNLOAD_BUDGET in vite.config.ts).`,
		'',
		'Move what the first screen does not need out of it: `lazyPage` (src/router/lazyPage.tsx) for a page, or '
		+ "React's `lazy` for a dialog, panel or heavy library. Raise the budget only for code every first visit needs.",
		'',
		'Largest sources in it, before minification:',
		...largest.map(([source, size]) => `  ${kilobytes(size).padStart(9)}  ${source}`),
	].join('\n');
}

/** Fails a production build whose first download outgrows `maxBytes` of minified, uncompressed JavaScript (#1405). */
export function firstDownloadBudget(maxBytes: number): Plugin {
	return {
		name: 'first-download-budget',
		apply: 'build',
		enforce: 'post',
		generateBundle(_options, bundle) {
			const message = overBudgetMessage(bundle, maxBytes);
			if (message) {
				this.error(message);
			}
		},
	};
}
