import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { firstDownloadBudget } from './tools/vite-plugins/firstDownloadBudget';

/**
 * Fix the monaco-yaml language worker dropping every provider call (studio#1376).
 *
 * monaco-yaml runs its YAML language service in a web worker, bootstrapped by
 * `monaco-worker-manager`. That bootstrap (node_modules/monaco-worker-manager/worker.js)
 * imports Monaco's `initialize` from `monaco-editor/esm/vs/editor/editor.worker.js`.
 *
 * `editor.worker.js` is meant to be Monaco's *default* editor worker, so it has a
 * top-level side effect: it installs a `self.onmessage` handler that boots the worker
 * with an EMPTY foreign module (`start(() => ({}))`). monaco-worker-manager only wants
 * that file's `initialize` re-export and immediately overwrites `self.onmessage` with
 * its own handler — but the empty-module handler is set first, during the worker's async
 * module evaluation, so it can win the startup race. When it does, the worker exposes no
 * YAML methods and every monaco-yaml provider call rejects with
 * "Missing requestHandler or method: <getFoldingRanges|findDocumentSymbols|findLinks|doValidation|getCodeAction>".
 *
 * Monaco's own language workers (css/json/html/ts) sidestep this by importing the
 * identical `initialize` from `monaco-editor/internal/common/initialize.js`, which has no
 * such side effect. We rewrite monaco-worker-manager's import to point there too. This is
 * the only consumer of `editor.worker.js`'s `initialize` re-export; the default editor
 * worker still imports `editor.worker.js` directly and keeps its (correct) empty module.
 *
 * As of monaco-editor 0.56 the rewrite is load-bearing for a second reason: the package's
 * new `exports` map re-roots everything at `esm/vs`, so monaco-worker-manager's hard-coded
 * `monaco-editor/esm/vs/…` specifier no longer resolves at all (it would double the prefix).
 * 0.56 also guards the empty-module boot behind `isWorkerInitialized()`, but that flag is
 * only set once monaco's `initialize` has run — which for monaco-worker-manager happens on
 * the first message, i.e. after the race window — so the workaround still stands on its own.
 *
 * Done at build time rather than via a node_modules patch because the install is shared
 * across git worktrees. monaco-worker-manager is unmaintained at 2.0.1 (no upstream fix).
 * The transform throws if the expected import disappears so a dependency bump can't
 * silently reintroduce the bug.
 *
 * Registered in BOTH `plugins` and `worker.plugins` because the two commands reach worker
 * modules through different pipelines: `vite build` bundles each worker with `worker.plugins`
 * only, while `vite dev` serves `?worker_file` modules through the main pipeline, where only
 * the top-level `plugins` run. Registering just one of them leaves the other command broken
 * — and under 0.56 that is a hard "Failed to resolve import" for the whole YAML worker, not
 * the subtle provider-drop of #1376. Only one copy matches per command (the main graph never
 * contains monaco-worker-manager), and the transform is idempotent regardless.
 */
function fixMonacoYamlWorkerInit(): Plugin {
	// Allow a trailing query (e.g. Vite's `?v=…` cache hash) so the match isn't
	// silently skipped when the module id carries one.
	const TARGET = /monaco-worker-manager\/worker\.js(?:\?|$)/;
	const FROM = 'monaco-editor/esm/vs/editor/editor.worker.js';
	const TO = 'monaco-editor/internal/common/initialize.js';
	return {
		name: 'fix-monaco-yaml-worker-init',
		enforce: 'pre',
		transform(code, id) {
			if (!TARGET.test(id.replace(/\\/g, '/'))) { return null; }
			if (!code.includes(FROM)) {
				// Already rewritten (both plugin registrations saw this module) — leave it be.
				if (code.includes(TO)) { return null; }
				throw new Error(
					`[fix-monaco-yaml-worker-init] Expected import of "${FROM}" in monaco-worker-manager/worker.js `
						+ 'was not found — the package changed. Re-verify whether studio#1376 (empty-foreign-module '
						+ 'worker race) is still present before removing this workaround.',
				);
			}
			return { code: code.replace(FROM, TO), map: null };
		},
	};
}

function wantsHtml(accept: string): boolean {
	return accept.toLowerCase().split(',').some((range) => {
		const [type, ...params] = range.split(';').map((part) => part.trim());
		if (type !== 'text/html' && type !== 'application/xhtml+xml') { return false; }
		const quality = params.find((param) => param.startsWith('q='));
		return !quality || Number(quality.slice(2)) > 0;
	});
}

/**
 * Answers an unknown path with `public/404.html`, matching a deployed Studio
 * (.github/deploy-template/fastify/static.js); `appType: 'mpa'` below turns off the SPA fallback
 * that otherwise returns the app shell for every path.
 *
 * Skipping `/` explicitly is load-bearing: Vite registers its own index.html middleware AFTER
 * plugin post hooks, so an unconditional catch-all here 404s the app itself.
 */
function serveNotFoundPage(): Plugin {
	return {
		name: 'serve-404-page',
		apply: 'serve',
		configureServer(server) {
			// Returning the registration defers it until after Vite's own middlewares are in place.
			return () => {
				server.middlewares.use((req, res, next) => {
					// GET/HEAD only, like the deployed catch-all: dev must not answer what production cascades.
					if (req.method !== 'GET' && req.method !== 'HEAD') { return next(); }
					const pathname = (req.url ?? '/').split('?')[0];
					if (pathname === '/' || pathname === '/index.html') { return next(); }
					if (!wantsHtml(String(req.headers.accept ?? ''))) { return next(); }
					readFile(path.resolve(__dirname, 'public/404.html')).then((page) => {
						res.statusCode = 404;
						res.setHeader('Content-Type', 'text/html');
						res.end(page);
					}).catch(next);
				});
			};
		},
	};
}

// The build-mode env files (dev/stage/prod for deploys, localstudio for the
// bundled-with-harper UI) are versioned in .github/deploy-public-env to keep the
// repo root uncluttered; the developer's own .env.local stays at the root where
// Vite looks by default. Vite's envDir is global, so we point it at that folder
// only for these build modes.
const DEPLOY_MODES = new Set(['dev', 'stage', 'prod']);
const PUBLIC_ENV_MODES = new Set([...DEPLOY_MODES, 'localstudio']);

/**
 * Sourcemaps are 76% of the build output — 71 MB of the 94 MB `build:local` used to emit —
 * because each one embeds `sourcesContent`, the full original text of every module it covers.
 * That is worth paying for where something actually consumes them, and pure weight everywhere
 * else, so the policy is per mode.
 *
 * `localstudio` — the UI bundled into the Harper distribution — gets **none**. The harper repo
 * builds it with `VITE_STUDIO_VERSION="v$(jq -r '.version' ../package.json)" pnpm run build:local`
 * and ships `web/` as-is; nothing on that path uploads maps to Datadog or reads them, so they
 * only inflate the published package. Emitting nothing here keeps the fix on this side of the
 * repo boundary — harper's build scripts need no change. (See AGENTS.md, "How Studio ships
 * inside Harper".)
 *
 * Deploy modes get `'hidden'`: the maps are written, the deploy workflow uploads them to Datadog
 * for RUM symbolication, and then deletes them before `mv web deploy/` — Datadog keeps its own
 * copy, so replicating ~71 MB to every node buys nothing. `'hidden'` — rather than `true` —
 * omits the trailing `//# sourceMappingURL=` comment, which would otherwise dangle onto a 404
 * once the maps are gone. `datadog-ci sourcemaps upload` pairs each `.js.map` with its bundle by
 * filename and never needs that comment.
 *
 * Everything else (a bare `vite build`, i.e. a developer inspecting a production build locally)
 * keeps ordinary linked sourcemaps so DevTools resolves them without extra setup.
 */
function sourcemapFor(mode: string): boolean | 'hidden' {
	if (mode === 'localstudio') { return false; }
	if (DEPLOY_MODES.has(mode)) { return 'hidden'; }
	return true;
}

/**
 * The most JavaScript a first visit may download before Studio can draw, minified and uncompressed. Its main chunk
 * had grown to 2 MB, and the first screen can't appear until all of it has arrived and run (#1405).
 */
const FIRST_DOWNLOAD_BUDGET = 1_450_000;

/** The named chunk for a library that Studio's first screen uses, or undefined for everything else. */
function vendorChunk(id: string): string | undefined {
	const file = id.replace(/\\/g, '/');
	// The translation DOM guard wraps `Node.prototype.insertBefore`, so it is on the stack of
	// every script that inserts a node, vendor tags included. `shouldKeepEvent` treats frames
	// from this chunk as neutral instrumentation; in the app entry they would read as Studio's.
	if (file.endsWith('/src/lib/installBrowserTranslationDomGuard.ts')) {
		return 'vendor-datadog';
	}
	if (!file.includes('node_modules')) { return; }

	// Resolve the npm package name from the module path so rules match on
	// exact names rather than greedy substrings. Taking the segment after
	// the LAST `node_modules/` handles pnpm's nested layout and nested
	// transitive deps alike.
	const segments = file.split('node_modules/');
	const pkg = segments[segments.length - 1].match(/^(@[^/]+\/[^/]+|[^/]+)/)?.[1] ?? '';

	if (pkg === 'react' || pkg === 'react-dom' || pkg === 'scheduler') {
		return 'vendor-react';
	}
	if (pkg.startsWith('@tanstack')) {
		return 'vendor-tanstack';
	}
	if (
		pkg.startsWith('@radix-ui') || pkg === 'vaul' || pkg === 'cmdk' || pkg === 'sonner'
		|| pkg === 'react-hook-form' || pkg.startsWith('@hookform')
	) {
		return 'vendor-ui';
	}
	if (pkg.startsWith('@datadog')) {
		return 'vendor-datadog';
	}
	if (
		pkg === 'zod' || pkg === 'axios' || pkg === 'clsx' || pkg === 'tailwind-merge'
		|| pkg === 'class-variance-authority'
	) {
		return 'vendor-core';
	}
}

/**
 * Studio's general-purpose code and icons, which nearly every page draws on. Whatever these modules import comes
 * along, so the heavy integrations stay out: Monaco's registration order depends on its own chunks (#1614).
 */
function isSharedByPages(id: string): boolean {
	const file = id.replace(/\\/g, '/');
	return /\/src\/(?:components|config|hooks|integrations|lib|react-query)\//.test(file)
		? !/\/src\/(?:lib\/monaco|integrations\/stripe)\//.test(file)
		: file.includes('/node_modules/lucide-react/');
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => ({
	envDir: PUBLIC_ENV_MODES.has(mode) ? path.resolve(__dirname, '.github/deploy-public-env') : undefined,
	// `fixMonacoYamlWorkerInit` is also in `worker.plugins` below; see its doc comment for
	// why it has to be registered in both places.
	plugins: [
		react(),
		tailwindcss(),
		fixMonacoYamlWorkerInit(),
		serveNotFoundPage(),
		firstDownloadBudget(FIRST_DOWNLOAD_BUDGET),
	],
	appType: 'mpa',
	// Monaco's language workers (bundled locally — see src/lib/monaco/setup.ts) are ES
	// modules; the default 'iife' worker format breaks them. `plugins` here applies to the
	// worker bundles specifically — Vite does not run the top-level `plugins` against them
	// during `vite build` — which is where the monaco-yaml worker fix has to live.
	worker: {
		format: 'es',
		plugins: () => [fixMonacoYamlWorkerInit()],
	},
	resolve: {
		alias: {
			'@': path.resolve(__dirname, './src'),
			// monaco-yaml's worker imports path-browserify (CommonJS). Vite doesn't
			// convert CommonJS for worker-internal imports, so the YAML worker throws
			// "module is not defined" in dev. Alias it to a vendored ESM build.
			'path-browserify': path.resolve(__dirname, './src/lib/monaco/path-browserify-esm.js'),
			// micromark decodes `&amp;` and the like with this package, whose `browser` build sets an
			// element's innerHTML to do it. Markdown sections are parsed in a worker (see
			// src/features/instance/extensions/content/markdownWorker.ts), which has no `document`, so
			// that build fails the worker as it loads. Its default build decodes from a table instead;
			// alias it everywhere, since `vite dev` hands workers the same prebundled modules as the page.
			'decode-named-character-reference': path.resolve(
				__dirname,
				'node_modules/decode-named-character-reference/index.js',
			),
		},
	},
	build: {
		outDir: 'web',
		emptyOutDir: true,
		sourcemap: sourcemapFor(mode),
		// Every chunk on the initial critical path is now well under 500 kB. The
		// chunks that exceed it are all loaded on demand — the Monaco editor core
		// (~2.7 MB, lazy <MonacoEditor>) and mermaid
		// (markdown diagrams) — and can't be split further without loading them all
		// anyway. Monaco's language workers are larger still but run off-thread and
		// don't count toward this limit. Raise the threshold above the largest of
		// these so the warning only fires on genuinely new bloat. (monaco-editor
		// 0.56 grew the editor core from ~2.2 MB to ~2.7 MB.)
		chunkSizeWarningLimit: 2800,
		rollupOptions: {
			external: ['**/*.test.*', '**/*.spec.*'],
			output: {
				chunkFileNames: 'assets/[name]-[hash].js',
				entryFileNames: 'assets/[name]-[hash].js',
				assetFileNames: 'assets/[name]-[hash].[ext]',
				codeSplitting: {
					// A module goes to the first group that takes it.
					groups: [
						// Whole, lazy parts included: `shouldKeepEvent` knows Datadog's frames by this name.
						{ name: (id) => vendorChunk(id) === 'vendor-datadog' ? 'vendor-datadog' : null },
						// Libraries that change less often than Studio stay cached across a deploy. Only what the
						// first screen imports: naming the rest would add it to the first download.
						{ name: (id) => vendorChunk(id) ?? null, tags: ['$initial'] },
						// The rest of the first download is one file. Left alone, every icon and helper that a lazy
						// page also uses gets a file of its own, and they queue six at a time over HTTP/1.1. It holds
						// main.tsx, so Vite calls it `index`, which is where the deploy check reads Studio's version.
						{ name: 'studio', tags: ['$initial'] },
						// The same for what lazy pages share.
						{ name: 'shared', test: isSharedByPages, minShareCount: 2 },
					],
				},
			},
		},
	},
}));
