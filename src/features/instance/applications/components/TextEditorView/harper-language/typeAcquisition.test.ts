import {
	ExtraLibBudget,
	MAX_EXTRA_LIB_CHARS_TOTAL,
	MAX_EXTRA_LIB_FILES_TOTAL,
	MAX_WORKER_MODEL_CHARS,
} from '@/lib/monaco/workerLimits';
import { afterEach, describe, expect, it, vi } from 'vitest';

// `typeAcquisition` re-exports monaco's language-service registrations at module
// scope, which need a DOM. Only `addExtraLib` is reached, by acquired declarations.
vi.mock('@/lib/monaco/languageServices', () => ({
	json: {},
	typescript: {
		typescriptDefaults: { addExtraLib: vi.fn() },
		javascriptDefaults: { addExtraLib: vi.fn() },
	},
}));

const { findAcquirableSpecifiers, createBudgetedFetcher, MAX_CDN_REQUESTS_IN_FLIGHT } = await import(
	'./typeAcquisition'
);

describe('findAcquirableSpecifiers', () => {
	describe('real imports it must keep finding', () => {
		it.each([
			['default import', `import React from 'react'`, ['react']],
			['named imports', `import { useState, useEffect } from 'react'`, ['react']],
			['namespace import', `import * as path from 'node:path'`, []],
			['star re-export', `export * from 'lodash'`, ['lodash']],
			['named re-export', `export { debounce } from 'lodash'`, ['lodash']],
			['type-only import', `import type { Config } from 'vite'`, ['vite']],
			['default + named', `import ky, { HTTPError } from 'ky'`, ['ky']],
			['aliased named', `import { a as b } from 'zod'`, ['zod']],
			['bare side-effect import', `import 'reflect-metadata'`, ['reflect-metadata']],
			['dynamic import', `const m = await import('nanoid')`, ['nanoid']],
			['require call', `const x = require('uuid')`, ['uuid']],
			['scoped package', `import { z } from '@scope/pkg'`, ['@scope/pkg']],
			['deep import', `import { merge } from 'lodash/fp'`, ['lodash/fp']],
			['double quotes', `import React from "react"`, ['react']],
		])('%s', (_label, code, expected) => {
			expect(findAcquirableSpecifiers(code)).toEqual(expected);
		});

		it('spans newlines inside a multi-line named import', () => {
			const code = `import {\n\tuseState,\n\tuseEffect,\n} from 'react'`;
			expect(findAcquirableSpecifiers(code)).toEqual(['react']);
		});

		// A comment is legal anywhere in an import clause, and annotating a named
		// import is common. The clause matcher excludes a bare `/` to stop it walking
		// out of a statement, so it has to recognise comments as units or it misses
		// the whole import — the package silently stops getting types.
		it.each([
			['line comment inside a named block', `import {\n\tuseState, // hooks\n\tuseEffect,\n} from 'react'`],
			['block comment inside a named block', `import {\n\tuseState, /* hooks */\n\tuseEffect,\n} from 'react'`],
			['jsdoc between the clause and `from`', `import { useState } /** why */ from 'react'`],
			['line comment between the clause and `from`', `import { useState } // why\nfrom 'react'`],
			['comment before a type modifier', `import /* types only */ type { FC } from 'react'`],
			['CRLF line endings around a comment', "import {\r\n\tuseState, // hooks\r\n} from 'react'"],
			['multi-line jsdoc inside a named block', `import {\n\ta,\n\t/**\n\t * why\n\t */\n\tuseState,\n} from 'react'`],
		])('%s', (_label, code) => {
			expect(findAcquirableSpecifiers(code)).toEqual(['react']);
		});

		// The clause is bounded so a failed match stays cheap (see MAX_IMPORT_CLAUSE).
		// The bound has to clear real code by a wide margin: the longest clause in this
		// repo is 351 chars, and the longest across ~13k `node_modules` declaration
		// files is a 1.6 KB barrel re-export, which is the shape measured here.
		it('resolves a barrel re-export far larger than any in node_modules', () => {
			const names = Array.from({ length: 200 }, (_, i) => `exportedName${i}`).join(', ');
			const code = `export { ${names} } from './route.js'`;
			expect(code.length).toBeGreaterThan(2800);
			expect(findAcquirableSpecifiers(code)).toEqual([]); // relative, but it must still parse
			expect(findAcquirableSpecifiers(`export { ${names} } from 'lodash'`)).toEqual(['lodash']);
		});

		it('finds every import in a realistic Harper resource file', () => {
			const code = [
				`import { tables } from 'harper';`,
				`import { z } from 'zod';`,
				`import lodash from 'lodash';`,
				``,
				`export const { Dog } = tables;`,
			].join('\n');
			// `harper` is provided by the editor's own globals, never acquired from npm.
			expect(findAcquirableSpecifiers(code)).toEqual(['zod', 'lodash']);
		});
	});

	describe('non-packages it must never send to the CDN', () => {
		it.each([
			['relative path', `import x from './local'`],
			['parent-relative path', `import x from '../local'`],
			['absolute path', `import x from '/abs'`],
			['@/ alias', `import x from '@/lib/thing'`],
			['harper global', `import { tables } from 'harper'`],
			['harperdb global', `import { tables } from 'harperdb'`],
			['node: builtin', `import fs from 'node:fs'`],
			['bare node builtin', `import fs from 'fs'`],
			['css asset', `import './styles.css'`],
			['json asset', `import data from './data.json'`],
		])('%s', (_label, code) => {
			expect(findAcquirableSpecifiers(code)).toEqual([]);
		});

		// A builtin's subpath is as much a builtin as its bare name, and every one of these
		// satisfies npm's name grammar, so exact membership let them through to jsDelivr.
		it.each([
			['fs/promises', `import fs from 'fs/promises'`],
			['assert/strict', `import assert from 'assert/strict'`],
			['timers/promises', `import { setTimeout } from 'timers/promises'`],
			['dns/promises', `import dns from 'dns/promises'`],
			['stream/promises', `import { pipeline } from 'stream/promises'`],
			['stream/web', `import { ReadableStream } from 'stream/web'`],
			['util/types', `import types from 'util/types'`],
			['path/posix', `import posix from 'path/posix'`],
			['readline/promises', `import rl from 'readline/promises'`],
			['node: subpath', `import fs from 'node:fs/promises'`],
		])('builtin subpath %s', (_label, code) => {
			expect(findAcquirableSpecifiers(code)).toEqual([]);
		});

		it.each([
			['inspector', `import inspector from 'inspector'`],
			['dgram', `import dgram from 'dgram'`],
			['diagnostics_channel', `import dc from 'diagnostics_channel'`],
			['punycode', `import punycode from 'punycode'`],
			['repl', `import repl from 'repl'`],
			['constants', `import constants from 'constants'`],
		])('bare builtin %s', (_label, code) => {
			expect(findAcquirableSpecifiers(code)).toEqual([]);
		});

		it('still acquires packages whose names only resemble a builtin', () => {
			expect(findAcquirableSpecifiers(`import x from 'fs-extra'`)).toEqual(['fs-extra']);
			expect(findAcquirableSpecifiers(`import x from '@types/fs'`)).toEqual(['@types/fs']);
			expect(findAcquirableSpecifiers(`import x from 'path-browserify'`)).toEqual(['path-browserify']);
			// `node:test` and `node:sqlite` are rejected by the `node:` prefix, so the npm
			// packages of those names keep resolving.
			expect(findAcquirableSpecifiers(`import x from 'sqlite'`)).toEqual(['sqlite']);
			expect(findAcquirableSpecifiers(`import x from 'node:sqlite'`)).toEqual([]);
		});
	});

	// Regression for the daily RUM review of 2026-07-28: 18 requests to
	// data.jsdelivr.com/v1/package/resolve/npm/… 404'd in a single session, one of
	// them for the specifier `Known Fraudster Risk`. A lazy `[^'";]*?` between
	// `import`/`export` and `from` crossed newlines, so a lowercase `from "…"` in a
	// following comment or SQL/GraphQL template literal was scanned as a package
	// name — sending user-authored table and type names off-origin to jsDelivr.
	describe('does not mine package names out of prose (RUM 2026-07-28)', () => {
		it.each([
			[
				'line comment after a semicolon-free export',
				`export const { Dog } = tables\n// everything below reads from "Known Fraudster Risk"\n`,
			],
			[
				'jsdoc block after an exported interface',
				`export interface Risk {\n\t/** derived from "Known Fraudster Risk" table */\n\tid: string\n}`,
			],
			[
				'lowercase SQL in a template literal',
				'export const q = `select * from "Known Fraudster Risk"`',
			],
			[
				'GraphQL SDL in a template literal',
				'export const typeDefs = `type Query { risks: [Risk] }`\n// generated from "Known Fraudster Risk"',
			],
			[
				'prose mentioning a table after an import',
				`import { tables } from 'harper'\n// we select from "Known Fraudster Risk" on demand`,
			],
		])('%s', (_label, code) => {
			expect(findAcquirableSpecifiers(code)).not.toContain('Known Fraudster Risk');
		});

		// The npm-grammar gate only stops phrases it can recognise as impossible names.
		// A single lowercase table name — `customers`, and Harper apps are full of them
		// — is a perfectly legal package name, so for these the clause matcher is the
		// only thing standing between user content and the CDN.
		//
		// That makes them the cases to pin now that the clause matcher consumes comments
		// so annotated named imports keep resolving. A comment alternative that can be
		// partially consumed (a plain `//[^\n]*`, which backtracks) lets the matcher stop
		// mid-comment and take the `from "…"` out of the rest of it — every shape below
		// resolves to `customers` again under that spelling, and did before this fix.
		it.each([
			['line comment after a named export', `export { Dog }\n// each row is read from "customers"`],
			['block comment after a named export', `export { Dog }\n/* each row is read from "customers" */`],
			['line comment after a star export', `export *\n// projected from "customers"`],
			['line comment after an empty export', `export {}\n// hydrated from "customers"`],
			['comment where `from` itself is commented out', `import { Dog }\n// from "customers"`],
			[
				'jsdoc prose in a downloaded declaration file',
				`export {}\n/**\n * Read from "customers".\n */\nexport declare const x: string`,
			],
		])('%s', (_label, code) => {
			expect(findAcquirableSpecifiers(code)).toEqual([]);
		});

		it('keeps the legitimate import from a file that also contains such prose', () => {
			const code = `import { z } from 'zod'\n// hydrated from "Known Fraudster Risk"\nexport const s = z.string()`;
			expect(findAcquirableSpecifiers(code)).toEqual(['zod']);
		});

		it.each([
			['whitespace', 'Known Fraudster Risk'],
			['leading dot in a name position', 'not a package'],
			['uppercase phrase with punctuation', 'Some Table (v2)'],
			['tab', 'pkg\tname'],
			['newline', 'pkg\nname'],
			['colon', 'weird:name'],
			['empty scope', '@/'],
		])('rejects the invalid specifier %s even when quoted as an import target', (_label, specifier) => {
			expect(findAcquirableSpecifiers(`import x from '${specifier}'`)).toEqual([]);
		});

		// npm's 214 bounds the package *name*. Applying it to the whole specifier discarded
		// valid deep imports, which is why the package portion and the subpath are bounded
		// separately.
		it('rejects a package name longer than npm allows', () => {
			expect(findAcquirableSpecifiers(`import x from '${'a'.repeat(215)}'`)).toEqual([]);
			expect(findAcquirableSpecifiers(`import x from '${'a'.repeat(215)}/sub'`)).toEqual([]);
			expect(findAcquirableSpecifiers(`import x from '${'a'.repeat(214)}'`)).toEqual(['a'.repeat(214)]);
		});

		it('allows a deep import past 214 chars whose package name is within the limit', () => {
			const deep = `pkg/${'segment/'.repeat(30)}index`;
			expect(deep.length).toBeGreaterThan(214);
			expect(findAcquirableSpecifiers(`import x from '${deep}'`)).toEqual([deep]);
		});

		it('rejects a specifier past the whole-specifier ceiling', () => {
			expect(findAcquirableSpecifiers(`import x from 'pkg/${'a/'.repeat(700)}end'`)).toEqual([]);
		});

		it('still allows legacy mixed-case package names', () => {
			expect(findAcquirableSpecifiers(`import JSONStream from 'JSONStream'`)).toEqual(['JSONStream']);
		});
	});

	// The root of what the RUM review found. Searching raw text for keywords meant
	// ordinary English in a comment parsed as an import: `// we import rows from
	// "customers"` sent a user's table name to jsDelivr. `customers` is a legal npm name,
	// so nothing downstream can catch it — the fix is to not read non-code as code.
	//
	// Every specifier below is npm-shaped on purpose, so these fail unless the scanner is
	// genuinely lexical. Each case also carries a real import, because "acquire nothing"
	// would pass otherwise.
	describe('does not read keywords out of comments or literals', () => {
		it.each([
			['a line comment', `// we import rows from "customers"\nimport { z } from 'zod'`],
			['a block comment', `/* we import rows from "customers" */\nimport { z } from 'zod'`],
			['a jsdoc block', `/**\n * we import rows from "customers"\n */\nimport { z } from 'zod'`],
			['a single-quoted string', `const s = 'import rows from "customers"'\nimport { z } from 'zod'`],
			['a double-quoted string', `const s = "import rows from 'customers'"\nimport { z } from 'zod'`],
			['a template literal', 'const q = `import rows from "customers"`\nimport { z } from \'zod\''],
			[
				'a multi-line SQL template',
				'const q = `\n\tselect *\n\timport rows from "customers"\n`\nimport { z } from \'zod\'',
			],
			['a regex literal', `const r = /import rows from "customers"/\nimport { z } from 'zod'`],
			[
				'a regex with a slash in a character class',
				`const r = /[/]import x from "customers"/g\nimport { z } from 'zod'`,
			],
			['a require in a comment', `// const c = require("customers")\nimport { z } from 'zod'`],
			[
				'a nested template',
				'const h = `<b>${xs.map((x) => `import y from "customers"`)}</b>`\nimport { z } from \'zod\'',
			],
		])('%s', (_label, code) => {
			expect(findAcquirableSpecifiers(code)).toEqual(['zod']);
		});

		it.each([
			['a property named import', `const x = obj.import\nimport { z } from 'zod'`],
			['a key named require', `const o = { require: 1 }\nimport { z } from 'zod'`],
		])('does not treat %s as a statement', (_label, code) => {
			expect(findAcquirableSpecifiers(code)).toEqual(['zod']);
		});

		it('still scans a template substitution, which is real code', () => {
			expect(findAcquirableSpecifiers('const m = `${await import("nanoid")}`')).toEqual(['nanoid']);
		});

		// A `)` alone cannot tell division from a regex: it closes a call, whose result
		// divides, but it also closes an `if`/`while`/`for` head, whose body may be a bare
		// regex statement. Reading that body as code leaks the specifier inside it.
		it.each([
			['an if head', `if (ready) /import rows from 'customers'/.test(source)\nimport { z } from 'zod'`],
			['a while head', `while (more) /import rows from 'customers'/.test(source)\nimport { z } from 'zod'`],
			['a for head', `for (;;) /import rows from 'customers'/.test(source)\nimport { z } from 'zod'`],
			['a nested head', `if (a) while (b) /import x from 'customers'/.test(s)\nimport { z } from 'zod'`],
		])('does not read a regex statement after %s as code', (_label, code) => {
			expect(findAcquirableSpecifiers(code)).toEqual(['zod']);
		});

		it('still treats a `/` after a call as division', () => {
			expect(findAcquirableSpecifiers(`const ratio = total(a) / count(b)\nimport { z } from 'zod'`)).toEqual(['zod']);
		});

		// `.jsx`/`.tsx` reach the scanner: the caller filters on `\.(tsx?|jsx?|mjs|cjs|mts|cts)$`.
		it.each([
			['JSX text', `const V = () => <p>we import rows from 'customers'</p>\nimport { z } from 'zod'`],
			[
				'JSX text on its own line',
				`const V = () => (\n\t<p>\n\t\timport rows from 'customers'\n\t</p>\n)\nimport { z } from 'zod'`,
			],
			['a JSX attribute', `const V = () => <p title="we import rows from 'customers'" />\nimport { z } from 'zod'`],
			[
				'nested JSX children',
				`const V = () => <div><span>import x from 'customers'</span></div>\nimport { z } from 'zod'`,
			],
			['a JSX fragment', `const V = () => <>import x from 'customers'</>\nimport { z } from 'zod'`],
			['a returned element', `function V() {\n\treturn <p>import x from 'customers'</p>\n}\nimport { z } from 'zod'`],
		])('does not read %s as code', (_label, code) => {
			expect(findAcquirableSpecifiers(code)).toEqual(['zod']);
		});

		it('still scans a JSX expression container, which is real code', () => {
			expect(findAcquirableSpecifiers(`const V = () => <p>{require('uuid')}</p>`)).toEqual(['uuid']);
			expect(findAcquirableSpecifiers(`const V = () => <img src={require('uuid')} />`)).toEqual(['uuid']);
		});

		it('does not mistake a type argument or comparison for JSX', () => {
			expect(findAcquirableSpecifiers(`const m = new Map<string, number>()\nimport { z } from 'zod'`)).toEqual(['zod']);
			expect(findAcquirableSpecifiers(`const ok = a < b && c > d\nimport { z } from 'zod'`)).toEqual(['zod']);
		});

		it('keeps working on half-typed code, where a real parser would reject the file', () => {
			// ata scans on every keystroke; a lexer that throws here stops acquisition.
			expect(findAcquirableSpecifiers(`import { z } from 'zod'\nimport { a } fr`)).toEqual(['zod']);
			expect(findAcquirableSpecifiers(`import { z } from 'zod'\nconst s = 'unterminated`)).toEqual(['zod']);
			expect(findAcquirableSpecifiers(`import { z } from 'zod'\n/* unterminated`)).toEqual(['zod']);
		});
	});

	// An attempt that can never succeed must not walk toward end-of-input, because
	// every later `import`/`export` walks it again — that is quadratic, on the main
	// thread. `acquireApplicationTypes` scans every project script joined together and
	// ata re-scans every downloaded `.d.ts`, and neither needs a hostile file: a
	// mid-edit save with an open block comment or a truncated CDN response will do.
	//
	// These assert the *bound* rather than wall-clock time, deliberately. Timing can't
	// discriminate here: CI runs with `--coverage`, and V8 instruments this scanner's
	// per-character walk while leaving a regex's work inside the engine uninstrumented
	// — 310ms locally became 4.5s under coverage and 18.7s on CI, so any budget loose
	// enough to be portable is too loose to catch the regression. Every case below is
	// instead a behavioural difference that appears the moment the length bound goes.
	//
	// One gap worth knowing about: swapping `indexOfWithin`/`indexOfPairWithin` for a
	// plain `indexOf` is *not* observable here, because the length bound rejects the
	// clause either way and only the scan cost changes. Those helpers carry the reason
	// they exist in their own doc comment; nothing below will catch their removal.
	describe('bounds the clause so a failed match cannot scan the file', () => {
		const overBound = 'exportedName, '.repeat(400); // ~5.6 KB, past MAX_IMPORT_CLAUSE

		it('does not resolve a clause longer than the bound', () => {
			expect(findAcquirableSpecifiers(`export { ${overBound} } from 'lodash'`)).toEqual([]);
		});

		it('does not let a block comment close beyond the bound', () => {
			const code = `import /* unterminated\n${'filler '.repeat(800)}\n*/ from 'lodash'`;
			expect(code.length).toBeGreaterThan(5000);
			expect(findAcquirableSpecifiers(code)).toEqual([]);
		});

		it('does not let a line comment reach a `from` beyond the bound', () => {
			const code = `import { a } // why\n${'filler '.repeat(800)}\nfrom 'lodash'`;
			expect(findAcquirableSpecifiers(code)).toEqual([]);
		});

		// The bound has to cover the whitespace run after `from` too, not just the clause:
		// otherwise a `from` inside the bound reaches a quote arbitrarily far past it, and
		// every keyword candidate rescans that same run.
		it('does not resolve a `from` inside the bound whose quote is beyond it', () => {
			const code = `import a from${' '.repeat(500_000)}'react'`;
			expect(findAcquirableSpecifiers(code)).toEqual([]);
		});

		it('does not rescan the same long tail once per keyword candidate', () => {
			const code = `${'import '.repeat(500)}from${' '.repeat(500_000)}'react'`;
			expect(findAcquirableSpecifiers(code)).toEqual([]);
		}, 30_000);

		it('bounds the whitespace inside a call form too', () => {
			expect(findAcquirableSpecifiers(`import(${' '.repeat(500_000)}'react')`)).toEqual([]);
			expect(findAcquirableSpecifiers(`require(${' '.repeat(500_000)}'react')`)).toEqual([]);
		});

		// Every comment here is large and properly terminated — nothing is malformed, the
		// clause just never resolves. Bounding the clause with a `{0,n}` quantifier made
		// this throw `RangeError: Maximum call stack size exceeded`, because V8 keeps a
		// backtracking frame per repetition. A throw is worse than a slow scan: it aborts
		// acquisition for every source joined into the pass, so these pin the return value.
		it.each([
			['a long run of large terminated comments', 1400, ' nofrom\n'],
			['the same run followed by a real `from`', 1600, ` from 'react'`],
		])('%s', (_label, count, tail) => {
			const bigComment = `/*${'x'.repeat(4090)}*/`;
			const code = `import ${bigComment.repeat(count)}${tail}`;
			expect(code.length).toBeGreaterThan(5_000_000);
			expect(findAcquirableSpecifiers(code)).toEqual([]);
		});

		// A canary for an outright hang, not a budget: the timeout is the assertion, and
		// it is loose enough to survive coverage instrumentation on slow CI hardware.
		it.each([
			['unterminated block comment', 'import /* unterminated\n'.repeat(8_000)],
			['unterminated block comment, no newlines', 'import /* unterminated '.repeat(8_000)],
			['line comment at the end of a truncated file', 'import a\n'.repeat(8_000) + 'import // truncated'],
			['a long run of clause-legal characters', 'import a '.repeat(8_000)],
		])('completes on a large file of %s', (_label, code) => {
			expect(code.length).toBeGreaterThan(60_000);
			expect(findAcquirableSpecifiers(code)).toEqual([]);
		}, 30_000);

		it('still finds every import in a file that large which does match', () => {
			expect(findAcquirableSpecifiers(`import { a } from 'react'\n`.repeat(8_000))).toHaveLength(8_000);
		}, 30_000);
	});
});

describe('createBudgetedFetcher', () => {
	function deferredFetch() {
		const pending: Array<() => void> = [];
		const fetchImpl = vi.fn(() => new Promise<Response>((resolve) => pending.push(() => resolve(new Response('ok')))));
		return { fetchImpl: fetchImpl as unknown as typeof fetch, calls: fetchImpl, pending };
	}

	it('never has more than its limit of requests on the network at once', async () => {
		const { fetchImpl, calls, pending } = deferredFetch();
		const fetcher = createBudgetedFetcher(new ExtraLibBudget(), fetchImpl);
		const responses = Array.from({ length: 30 }, (_, index) => fetcher(`https://cdn.test/${index}`));
		await Promise.resolve();
		expect(calls).toHaveBeenCalledTimes(MAX_CDN_REQUESTS_IN_FLIGHT);

		pending.shift()?.();
		await vi.waitFor(() => expect(calls).toHaveBeenCalledTimes(MAX_CDN_REQUESTS_IN_FLIGHT + 1));

		while (pending.length) {
			pending.shift()?.();
			await new Promise((resolve) => setTimeout(resolve));
		}
		await Promise.all(responses);
		expect(calls).toHaveBeenCalledTimes(30);
	});

	it('answers queued requests, and ones whose headers land after the spend, without a body', async () => {
		const { fetchImpl, calls, pending } = deferredFetch();
		const budget = new ExtraLibBudget();
		const fetcher = createBudgetedFetcher(budget, fetchImpl);
		const responses = Array.from({ length: 30 }, (_, index) => fetcher(`https://cdn.test/${index}`));
		await vi.waitFor(() => expect(calls).toHaveBeenCalledTimes(MAX_CDN_REQUESTS_IN_FLIGHT));
		while (!budget.isSpent) {
			budget.admit(MAX_WORKER_MODEL_CHARS);
		}
		pending.splice(0).forEach((resolve) => resolve());

		const statuses = (await Promise.all(responses)).map((response) => response.status);
		expect(calls).toHaveBeenCalledTimes(MAX_CDN_REQUESTS_IN_FLIGHT);
		expect(statuses.every((status) => status === 503)).toBe(true);
		await expect(fetcher('https://cdn.test/late')).resolves.toHaveProperty('ok', false);
		expect(calls).toHaveBeenCalledTimes(MAX_CDN_REQUESTS_IN_FLIGHT);
	});

	it('answers a request made after the budget is spent without waiting for a slot', async () => {
		const { fetchImpl, calls } = deferredFetch();
		const budget = new ExtraLibBudget();
		const fetcher = createBudgetedFetcher(budget, fetchImpl);
		Array.from({ length: MAX_CDN_REQUESTS_IN_FLIGHT }, (_, index) => fetcher(`https://cdn.test/${index}`));
		await vi.waitFor(() => expect(calls).toHaveBeenCalledTimes(MAX_CDN_REQUESTS_IN_FLIGHT));
		while (!budget.isSpent) {
			budget.admit(MAX_WORKER_MODEL_CHARS);
		}
		await expect(fetcher('https://cdn.test/late')).resolves.toHaveProperty('status', 503);
	});

	it('frees the slot of a request that never answers', async () => {
		const stalled = vi.fn((_input: RequestInfo | URL, init?: RequestInit) =>
			new Promise<Response>((_resolve, reject) =>
				init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
			)
		);
		const fetcher = createBudgetedFetcher(new ExtraLibBudget(), stalled as unknown as typeof fetch, 20);
		const responses = await Promise.all(
			Array.from({ length: MAX_CDN_REQUESTS_IN_FLIGHT + 1 }, (_, index) => fetcher(`https://cdn.test/${index}`)),
		);
		expect(responses.every((response) => !response.ok)).toBe(true);
		expect(stalled).toHaveBeenCalledTimes(MAX_CDN_REQUESTS_IN_FLIGHT + 1);
	});

	it('still honours an abort from the caller', async () => {
		const stalled = vi.fn((_input: RequestInfo | URL, init?: RequestInit) =>
			new Promise<Response>((_resolve, reject) =>
				init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
			)
		);
		const fetcher = createBudgetedFetcher(new ExtraLibBudget(), stalled as unknown as typeof fetch);
		const caller = new AbortController();
		const response = fetcher('https://cdn.test/cancelled', { signal: caller.signal });
		await vi.waitFor(() => expect(stalled).toHaveBeenCalled());
		caller.abort();
		await expect(response).resolves.toHaveProperty('ok', false);
	});

	it('drops a body that finishes arriving after the budget is spent', async () => {
		const budget = new ExtraLibBudget();
		let deliver: (() => void) | undefined;
		const fetchImpl = () =>
			Promise.resolve(
				new Response(
					new ReadableStream({
						start(controller) {
							deliver = () => {
								controller.enqueue(new TextEncoder().encode('export {};'));
								controller.close();
							};
						},
					}),
				),
			);
		const response = createBudgetedFetcher(budget, fetchImpl)('https://cdn.test/slow');
		await vi.waitFor(() => expect(deliver).toBeDefined());
		while (!budget.isSpent) {
			budget.admit(MAX_WORKER_MODEL_CHARS);
		}
		deliver?.();
		await expect(response).resolves.toHaveProperty('status', 503);
	});

	it('turns a failed request into a non-OK response, and warns once', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const fetcher = createBudgetedFetcher(new ExtraLibBudget(), () => Promise.reject(new TypeError('Failed to fetch')));
		await expect(fetcher('https://cdn.test/offline')).resolves.toHaveProperty('ok', false);
		await expect(fetcher('https://cdn.test/offline-again')).resolves.toHaveProperty('ok', false);
		expect(warn).toHaveBeenCalledTimes(1);
		warn.mockRestore();
	});
});

describe('acquireApplicationTypes', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.resetModules();
	});

	it('stops requesting declarations from the CDN once the budget is spent', async () => {
		const fileCount = 200;
		const declaration = `export declare const x: ${'0'.repeat(MAX_WORKER_MODEL_CHARS - 64)};\n`;
		const filesToSpendBudget = Math.ceil(MAX_EXTRA_LIB_CHARS_TOTAL / declaration.length);
		let inFlight = 0;
		let peakInFlight = 0;
		const declarationRequests: string[] = [];
		// Like real `fetch`: headers resolve at once, and the request stays on the network
		// until its body has arrived.
		const streamed = (body: string) => {
			let arrival: ReturnType<typeof setTimeout>;
			return new Response(
				new ReadableStream({
					start(controller) {
						arrival = setTimeout(() => {
							controller.enqueue(new TextEncoder().encode(body));
							controller.close();
							inFlight--;
						}, 2);
					},
					cancel() {
						clearTimeout(arrival);
						inFlight--;
					},
				}),
			);
		};
		vi.stubGlobal('fetch', async (input: string) => {
			inFlight++;
			peakInFlight = Math.max(peakInFlight, inFlight);
			if (input.endsWith('.d.ts')) {
				declarationRequests.push(input);
				return streamed(declaration);
			}
			await new Promise((resolve) => setTimeout(resolve));
			inFlight--;
			if (input.endsWith('/resolve/npm/huge-types@latest')) {
				return Response.json({ version: '1.0.0' });
			}
			if (input.endsWith('/npm/huge-types@1.0.0/flat')) {
				return Response.json({ files: Array.from({ length: fileCount }, (_, index) => ({ name: `/d${index}.d.ts` })) });
			}
			if (input.endsWith('/package.json')) {
				return new Response('{}');
			}
			return new Response(null, { status: 404 });
		});

		const { acquireApplicationTypes, isTypeAcquisitionBudgetSpent } = await import('./typeAcquisition');
		await acquireApplicationTypes([`import { x } from 'huge-types';`]);

		expect(isTypeAcquisitionBudgetSpent()).toBe(true);
		expect(peakInFlight).toBeLessThanOrEqual(MAX_CDN_REQUESTS_IN_FLIGHT);
		expect(declarationRequests.length).toBeLessThanOrEqual(filesToSpendBudget + MAX_CDN_REQUESTS_IN_FLIGHT);
	}, 30_000);

	it('stops at the file budget, adding files in batches, for a package of thousands of tiny declarations', async () => {
		const fileCount = MAX_EXTRA_LIB_FILES_TOTAL * 3;
		const declarationRequests: string[] = [];
		vi.stubGlobal('fetch', async (input: string) => {
			// 250 waves of 8 at 5 ms outlast several 250 ms flush intervals.
			await new Promise((resolve) => setTimeout(resolve, input.endsWith('.d.ts') ? 5 : 0));
			if (input.endsWith('.d.ts')) {
				declarationRequests.push(input);
				return new Response('export declare const icon: unknown;\n');
			}
			if (input.endsWith('/resolve/npm/icon-types@latest')) {
				return Response.json({ version: '1.0.0' });
			}
			if (input.endsWith('/npm/icon-types@1.0.0/flat')) {
				return Response.json({ files: Array.from({ length: fileCount }, (_, index) => ({ name: `/i${index}.d.ts` })) });
			}
			if (input.endsWith('/package.json')) {
				return new Response('{}');
			}
			return new Response(null, { status: 404 });
		});
		const { typescript } = await import('@/lib/monaco/languageServices');
		const addExtraLib = vi.mocked(typescript.typescriptDefaults.addExtraLib);
		addExtraLib.mockClear();
		let batches = 0;
		let batchOpen = false;
		addExtraLib.mockImplementation(() => {
			if (!batchOpen) {
				batchOpen = true;
				batches++;
				queueMicrotask(() => (batchOpen = false));
			}
			return { dispose() {} };
		});

		const { acquireApplicationTypes, isTypeAcquisitionBudgetSpent } = await import('./typeAcquisition');
		await acquireApplicationTypes([`import { icon } from 'icon-types';`]);

		expect(isTypeAcquisitionBudgetSpent()).toBe(true);
		expect(addExtraLib).toHaveBeenCalledTimes(MAX_EXTRA_LIB_FILES_TOTAL);
		expect(batches).toBeGreaterThan(1);
		expect(batches).toBeLessThan(MAX_EXTRA_LIB_FILES_TOTAL / 20);
		expect(declarationRequests.length).toBeLessThanOrEqual(MAX_EXTRA_LIB_FILES_TOTAL + 1 + MAX_CDN_REQUESTS_IN_FLIGHT);
	}, 30_000);

	it('keeps adding the rest of a batch when one library fails to add', async () => {
		vi.stubGlobal('fetch', async (input: string) => {
			if (input.endsWith('.d.ts')) {
				return new Response('export declare const x: unknown;\n');
			}
			if (input.endsWith('/resolve/npm/few-types@latest')) {
				return Response.json({ version: '1.0.0' });
			}
			if (input.endsWith('/npm/few-types@1.0.0/flat')) {
				return Response.json({ files: [{ name: '/a.d.ts' }, { name: '/b.d.ts' }, { name: '/c.d.ts' }] });
			}
			if (input.endsWith('/package.json')) {
				return new Response('{}');
			}
			return new Response(null, { status: 404 });
		});
		vi.spyOn(console, 'debug').mockImplementation(() => {});
		const { typescript } = await import('@/lib/monaco/languageServices');
		const addExtraLib = vi.mocked(typescript.typescriptDefaults.addExtraLib);
		addExtraLib.mockClear();
		addExtraLib.mockImplementationOnce(() => {
			throw new Error('rejected');
		});

		const { acquireApplicationTypes } = await import('./typeAcquisition');
		await expect(acquireApplicationTypes([`import { x } from 'few-types';`])).resolves.toBeUndefined();

		const declarations = addExtraLib.mock.calls.map(([, uri]) => uri).filter((uri) => uri?.endsWith('.d.ts'));
		expect(declarations).toHaveLength(3);
	});

	it('resolves a package once however many of its subpaths a project imports', async () => {
		const resolveRequests: string[] = [];
		vi.stubGlobal('fetch', async (input: string) => {
			if (input.includes('/resolve/npm/')) {
				resolveRequests.push(input);
			}
			return new Response(null, { status: 404 });
		});

		const { acquireApplicationTypes } = await import('./typeAcquisition');
		await acquireApplicationTypes([
			`import { Button } from '@acme/ui/button';\nimport { Card } from '@acme/ui/card';`,
			`import { Dialog } from '@acme/ui/dialog';\nimport get from 'lodash/get';\nimport set from 'lodash/set';`,
			`import merge from 'lodash/merge'; // types: next\nimport pick from 'lodash/pick'; // types: next`,
		]);

		expect([...resolveRequests].sort()).toEqual([
			'https://data.jsdelivr.com/v1/package/resolve/npm/@acme/ui@latest',
			'https://data.jsdelivr.com/v1/package/resolve/npm/lodash@latest',
			'https://data.jsdelivr.com/v1/package/resolve/npm/lodash@next',
		]);
	});
});
