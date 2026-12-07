import { execFileSync } from 'node:child_process';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileOptions, locateInFeatures, resolveSpecifier } from './feature-boundaries.js';

const REPO = resolve(import.meta.dirname, '../..');
const PLUGIN = resolve(import.meta.dirname, 'feature-boundaries.js');
// The bin is a node script; running it through node keeps the test off the POSIX `.bin` shim.
const OXLINT = resolve(REPO, 'node_modules/oxlint/bin/oxlint');
const RULE = 'feature-boundaries/no-internal-imports';

// Each fixture line ends `// bad` when the rule must report it and `// ok` when it must not.
const FIXTURES = {
	'src/features/instance/page.ts': [
		"import { a } from '@/features/auth/store/authStore'; // ok",
		"import { b } from '@/features/auth/store/internal'; // bad",
		"import type { C } from '@/features/auth/types'; // bad",
		"export { d } from '@/features/auth/d'; // bad",
		"export * from '@/features/auth/e'; // bad",
		"export const f = import('@/features/auth/f'); // bad",
		"export type G = import('@/features/auth/g').G; // bad",
		"vi.mock('@/features/auth/h', () => ({})); // bad",
		"import { i } from '../auth/i'; // bad",
		"import { j } from './own/j'; // ok",
		"import { k } from '@/features/instance/k'; // ok",
		"import { l } from '@/lib/l'; // ok",
		"import { m } from '@/features/auth/hooks/index'; // ok",
		"import n from '@/features/auth/n.sql?raw'; // bad",
		"import { o } from '@/features/auth'; // bad",
		'vi.importActual(`@/features/auth/p`); // bad',
		"other.mock('@/features/auth/q'); // ok",
		"import 'react'; // ok",
		'export const used = [a, b, i, j, k, l, m, n, o];',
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
	let dir;
	let reports;

	beforeAll(() => {
		dir = mkdtempSync(join(tmpdir(), 'feature-boundaries-'));
		writeFileSync(
			join(dir, '.oxlintrc.json'),
			JSON.stringify({
				jsPlugins: [PLUGIN],
				rules: {
					[RULE]: ['error', {
						groups: [['cluster', 'clusters']],
						public: { auth: ['store/authStore', 'hooks'] },
					}],
				},
			}),
		);
		for (const [file, lines] of Object.entries(FIXTURES)) {
			mkdirSync(dirname(join(dir, file)), { recursive: true });
			writeFileSync(join(dir, file), lines.join('\n'));
		}

		let stdout;
		try {
			stdout = execFileSync(process.execPath, [OXLINT, '-c', '.oxlintrc.json', '--format', 'json', 'src'], {
				cwd: dir,
				encoding: 'utf8',
			});
		} catch (error) {
			// The rule is an error, so a correct run exits non-zero; the report is still on stdout.
			stdout = error.stdout;
			if (!stdout) {
				throw error;
			}
		}
		reports = JSON.parse(stdout).diagnostics
			.filter((diagnostic) => diagnostic.code === 'feature-boundaries(no-internal-imports)')
			.map((diagnostic) => ({
				at: `${relative(dir, resolve(dir, diagnostic.filename)).replaceAll('\\', '/')}:${
					diagnostic.labels[0].span.line
				}`,
				message: diagnostic.message,
			}));
	});

	afterAll(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it('reports exactly the lines marked bad', () => {
		const expected = Object.entries(FIXTURES).flatMap(([file, lines]) =>
			lines.flatMap((line, index) => line.endsWith('// bad') ? [`${file}:${index + 1}`] : [])
		);
		expect(reports.map((report) => report.at).sort()).toEqual(expected.sort());
	});

	it('names the feature, the module and where to declare it', () => {
		expect(reports.find((report) => report.at === 'src/features/instance/page.ts:2')?.message).toBe(
			"'@/features/auth/store/internal' is internal to the auth feature. Use one of its public modules, "
				+ "promote this one to src/lib or src/components, or add 'store/internal' to auth's public list "
				+ 'in .oxlintrc.json.',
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
		expect(locateInFeatures('src/lib/cn.ts')).toBeNull();
	});

	it('resolves the alias and relative paths, and leaves packages alone', () => {
		expect(resolveSpecifier('src/features/a/b/c.ts', '@/features/d/e')).toBe('src/features/d/e');
		expect(resolveSpecifier('src/features/a/b/c.ts', '../../d/e?raw')).toBe('src/features/d/e');
		expect(resolveSpecifier('src/features/a/b/c.ts', '.')).toBe('src/features/a/b');
		expect(resolveSpecifier('src/features/a/b/c.ts', 'react')).toBeNull();
	});
});

// The public list is the contract between features, so it must name only modules that exist and
// that another feature actually uses. A stale entry is how an internal quietly becomes public.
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

	it('names only modules that exist', () => {
		const missing = entries.filter((entry) => {
			const base = entry.replace(/\/index$/, '');
			return !['.ts', '.tsx', '/index.ts', '/index.tsx'].some((ext) => existsSync(join(featuresDir, base + ext)));
		});
		expect(missing).toEqual([]);
	});

	it('names only modules another feature imports', () => {
		const compiled = compileOptions(options);
		const specifier =
			/(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"`]([^'"`]+)['"`]|import\s+['"]([^'"]+)['"]|vi\.\w+\(\s*['"`]([^'"`]+)['"`]/g;
		const used = new Set();
		const walk = (path) => {
			for (const name of readdirSync(path)) {
				const child = join(path, name);
				if (statSync(child).isDirectory()) {
					walk(child);
					continue;
				}
				if (!/\.[cm]?[jt]sx?$/.test(name)) {
					continue;
				}
				const importer = relative(REPO, child).replaceAll('\\', '/');
				const own = compiled.ownerOf(locateInFeatures(importer).feature);
				for (const match of readFileSync(child, 'utf8').matchAll(specifier)) {
					const resolved = resolveSpecifier(importer, match.slice(1).find(Boolean));
					const target = resolved && locateInFeatures(resolved);
					if (target && compiled.ownerOf(target.feature) !== own) {
						used.add(`${target.feature}/${target.module}`);
					}
				}
			}
		};
		walk(featuresDir);
		expect(entries.filter((entry) => !used.has(entry))).toEqual([]);
	});
});
