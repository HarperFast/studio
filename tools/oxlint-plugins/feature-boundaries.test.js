import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { locateInFeatures, resolveSpecifier } from './feature-boundaries.js';

const REPO = resolve(import.meta.dirname, '../..');
const PLUGIN = resolve(import.meta.dirname, 'feature-boundaries.js');
// The bin is a node script; running it through node keeps the test off the POSIX `.bin` shim.
const OXLINT = resolve(REPO, 'node_modules/oxlint/bin/oxlint');
const RULE = 'feature-boundaries/no-internal-imports';
const MESSAGE = /is internal to the (\S+) feature\. .* add '(.+)' to \S+ public list/;

/**
 * Lint `target` under `cwd` with only this rule enabled, through the real oxlint: it is the only
 * way to prove the rule still works against oxlint's own AST, which is where breakage would come from.
 *
 * @returns {{ at: string, message: string }[]}
 */
function lint(cwd, ruleOptions, target) {
	const configDir = mkdtempSync(join(tmpdir(), 'feature-boundaries-config-'));
	try {
		const config = join(configDir, '.oxlintrc.json');
		writeFileSync(
			config,
			JSON.stringify({
				jsPlugins: [PLUGIN],
				categories: { correctness: 'off' },
				rules: { [RULE]: ['error', ruleOptions] },
			}),
		);
		let stdout;
		try {
			stdout = execFileSync(process.execPath, [OXLINT, '-c', config, '--format', 'json', target], {
				cwd,
				encoding: 'utf8',
				maxBuffer: 64 * 1024 * 1024,
			});
		} catch (error) {
			// A run that reports anything exits non-zero; the report is still on stdout.
			stdout = error.stdout;
			if (!stdout) {
				throw error;
			}
		}
		return JSON.parse(stdout).diagnostics
			.filter((diagnostic) => diagnostic.code === 'feature-boundaries(no-internal-imports)')
			.map((diagnostic) => ({
				at: `${relative(cwd, resolve(cwd, diagnostic.filename)).replaceAll('\\', '/')}:${
					diagnostic.labels[0].span.line
				}`,
				message: diagnostic.message,
			}));
	} finally {
		rmSync(configDir, { recursive: true, force: true });
	}
}

// Each fixture line ends `// bad` when the rule must report it and `// ok` when it must not.
const FIXTURES = {
	'src/features/instance/page.ts': [
		"import { a } from '@/features/auth/store/authStore'; // ok",
		"import { b } from '@/features/auth/store/internal'; // bad",
		"import type { C } from '@/features/auth/types'; // bad",
		"export { d } from '../auth/d'; // bad",
		"export * from '../auth/e'; // bad",
		"export const f = import('../auth/f'); // bad",
		"export type G = import('../auth/g').G; // bad",
		"vi.mock('@/features/auth/h', () => ({})); // bad",
		"import { i } from '../auth/i'; // bad",
		"import { j } from './own/j'; // ok",
		"import { k } from '@/features/instance/k'; // ok",
		"import { l } from '@/lib/l'; // ok",
		"import { m } from '@/features/auth/hooks/index'; // ok",
		"import n from '@/features/auth/n.sql?raw'; // bad",
		"import { o } from '@/features/auth'; // bad",
		'vi.importActual(`../auth/p`); // bad',
		"other.mock('../auth/q'); // ok",
		"vi.mock('../auth/h2', () => ({})); // bad",
		"import 'react'; // ok",
		"import { r } from '@/features/auth/hooks/'; // ok",
		"vi['mock']('../auth/s'); // bad",
		"vi[name]('../auth/t'); // ok",
		"{ const vi = { mock() {} }; vi.mock('../auth/z'); } // ok",
		"{ const vi = { mock() {} }; vi.mock('@/features/auth/z2'); } // ok",
		"const STUBBED = { '@/features/auth/u': {} }; // bad",
		"const PATHS = { w: '@/features/auth/w' }; // bad",
		"const PUBLIC_PATH = '@/features/auth/store/authStore'; // ok",
		"const note = 'see @/features/auth/x'; // ok",
		"import { up } from '..'; // ok",
		"const RELATIVE = '../auth/private'; // ok",
		'vi.mock(RELATIVE); // bad',
		"const JOINED = '@/features/auth/hooks/' + name; // ok",
		'vi.doMock(JOINED); // bad',
		'vi.importActual(`@/features/auth/hooks/${name}`); // bad',
		"vi.mock(import('../auth/imported')); // bad",
		"vi.mock(import('@/features/auth/store/authStore')); // ok",
		'vi.mock(import(RELATIVE)); // bad',
		'vi.doMock(import(`../auth/${name}`)); // bad',
		'{ const vi = { mock() {} }; vi.mock(RELATIVE); } // ok',
		'vi.unmock(); // ok',
		'export const used = [a, b, i, j, k, l, m, n, o, r, up];',
	],
	'src/features/instance/imported.test.ts': [
		"import { vi } from 'vitest'; // ok",
		"vi.mock('../auth/k'); // bad",
	],
	'src/features/instance/equals.ts': [
		'import vi = Foo.vi; // ok',
		"vi.mock('../auth/eq'); // ok",
	],
	'src/features/instance/deep/nested.ts': [
		"import { t } from '../../auth/t'; // bad",
		"import { s } from '../sibling'; // ok",
		'export const used = [t, s];',
	],
	'src/features/cluster/x.ts': [
		"import { y } from '@/features/clusters/internal/y'; // ok",
		'export const used = y;',
	],
	'src/features/clusters/z.ts': [
		"import { w } from '../cluster/w'; // ok",
		'export const used = w;',
	],
	'src/lib/util.ts': [
		"import { v } from '@/features/auth/internal'; // ok",
		'export const used = v;',
	],
	'src/features/stray.ts': [
		"import { u } from '@/features/auth/internal'; // ok",
		'export const used = u;',
	],
};

describe('feature-boundaries/no-internal-imports under oxlint', () => {
	let base;
	let dir;
	let reports;

	beforeAll(() => {
		base = mkdtempSync(join(tmpdir(), 'feature-boundaries-'));
		// Under an unrelated src/features, so the rule has to find the fixture tree's own root.
		dir = join(base, 'src/features/cache/fixture');
		for (const [file, lines] of Object.entries(FIXTURES)) {
			mkdirSync(dirname(join(dir, file)), { recursive: true });
			writeFileSync(join(dir, file), lines.join('\n'));
		}
		reports = lint(dir, { groups: [['cluster', 'clusters']], public: { auth: ['store/authStore', 'hooks'] } }, 'src');
	});

	afterAll(() => {
		rmSync(base, { recursive: true, force: true });
	});

	it('reports exactly the lines marked bad', () => {
		const expected = Object.entries(FIXTURES).flatMap(([file, lines]) =>
			lines.flatMap((line, index) => line.endsWith('// bad') ? [`${file}:${index + 1}`] : [])
		);
		expect(reports.map((report) => report.at).sort()).toEqual(expected.sort());
	});

	it('still checks every file when oxlint runs from a subdirectory', () => {
		const fromSrc = lint(join(dir, 'src'), {
			groups: [['cluster', 'clusters']],
			public: { auth: ['store/authStore', 'hooks'] },
		}, 'features');
		expect(fromSrc.map((report) => `src/${report.at}`).sort()).toEqual(reports.map((report) => report.at).sort());
	});

	it('names the feature, the module and where to declare it', () => {
		expect(reports.find((report) => report.at === 'src/features/instance/page.ts:2')?.message).toBe(
			"'@/features/auth/store/internal' is internal to the auth feature. Use one of its public modules, "
				+ "promote this one to src/lib or src/components, or add 'store/internal' to auth's public list "
				+ 'in .oxlintrc.json.',
		);
	});

	it('asks for a literal path where a mock names its module some other way', () => {
		const line = FIXTURES['src/features/instance/page.ts'].indexOf('vi.doMock(JOINED); // bad') + 1;
		expect(reports.find((report) => report.at === `src/features/instance/page.ts:${line}`)?.message).toBe(
			'Give vi.doMock its module path as a string literal, so this rule can check it. A path held in a '
				+ 'variable or built at runtime is never checked.',
		);
	});
});

describe('feature-boundaries helpers', () => {
	it('names a directory index by its directory, and the feature root as index', () => {
		expect(locateInFeatures('src/features/notifications/hooks/index.ts')).toEqual({
			feature: 'notifications',
			module: 'hooks',
		});
		expect(locateInFeatures('src/features/auth/index.tsx')).toEqual({ feature: 'auth', module: 'index' });
		expect(locateInFeatures('src/features/auth')).toEqual({ feature: 'auth', module: 'index' });
		expect(locateInFeatures('src/features/auth/hooks/')).toEqual({ feature: 'auth', module: 'hooks' });
		expect(locateInFeatures('src/features/')).toBeNull();
		expect(locateInFeatures('src/features/auth/types.d.ts')).toEqual({ feature: 'auth', module: 'types' });
		expect(locateInFeatures('src/lib/cn.ts')).toBeNull();
	});

	it('resolves the alias and relative paths, and leaves packages alone', () => {
		expect(resolveSpecifier('src/features/a/b/c.ts', '@/features/d/e')).toBe('src/features/d/e');
		expect(resolveSpecifier('src/features/a/b/c.ts', '../../d/e?raw')).toBe('src/features/d/e');
		expect(resolveSpecifier('src/features/a/b/c.ts', '.')).toBe('src/features/a/b');
		expect(resolveSpecifier('src/features/a/b/c.ts', 'react')).toBeNull();
	});
});

// A stale entry is how an internal module quietly becomes public.
describe('the public list in .oxlintrc.json', () => {
	const options = JSON.parse(readFileSync(join(REPO, '.oxlintrc.json'), 'utf8')).rules[RULE][1];
	const featuresDir = join(REPO, 'src/features');
	const features = readdirSync(featuresDir).filter((name) => statSync(join(featuresDir, name)).isDirectory());
	const entries = Object.entries(options.public).flatMap(([feature, modules]) =>
		modules.map((module) => `${feature}/${module}`)
	);

	it('names only features that exist', () => {
		expect(features).toEqual(expect.arrayContaining([...options.groups.flat(), ...Object.keys(options.public)]));
	});

	it('names each module the way the rule does, and only modules that exist', () => {
		const modules = new Set();
		const walk = (path) => {
			for (const name of readdirSync(path)) {
				const child = join(path, name);
				if (statSync(child).isDirectory()) {
					walk(child);
				} else {
					const located = locateInFeatures(relative(REPO, child).replaceAll('\\', '/'));
					modules.add(`${located.feature}/${located.module}`);
				}
			}
		};
		walk(featuresDir);
		expect(entries.filter((entry) => !modules.has(entry))).toEqual([]);
	});

	// Lints the whole of src/features, which outlasts the default 5s on a busy machine.
	it('names only modules another feature imports', { timeout: 60_000 }, () => {
		// With nothing public, the rule reports every cross-feature import there is.
		const used = new Set(
			lint(REPO, { groups: options.groups, public: {} }, 'src/features').map((report) => {
				expect(report.message).toMatch(MESSAGE);
				const [, feature, module] = report.message.match(MESSAGE);
				return `${feature}/${module}`;
			}),
		);
		expect(used.size).toBeGreaterThan(0);
		expect(entries.filter((entry) => !used.has(entry))).toEqual([]);
	});
});
