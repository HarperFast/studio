import { describe, expect, it } from 'vitest';
import { overBudgetMessage } from './firstDownloadBudget';

type Bundle = Parameters<typeof overBudgetMessage>[0];

function chunk(
	fileName: string,
	bytes: number,
	{ isEntry = false, imports = [], modules = {} }: {
		isEntry?: boolean;
		imports?: string[];
		modules?: Record<string, number>;
	} = {},
) {
	return {
		type: 'chunk',
		fileName,
		code: 'x'.repeat(bytes),
		isEntry,
		imports,
		modules: Object.fromEntries(Object.entries(modules).map(([id, renderedLength]) => [id, { renderedLength }])),
	} as Bundle[string];
}

const bundle: Bundle = {
	'index.js': chunk('index.js', 4_000, {
		isEntry: true,
		imports: ['vendor.js'],
		modules: { '/repo/src/features/auth/SignIn.tsx': 1_000, '/repo/src/features/auth/SignUp.tsx': 2_000 },
	}),
	'vendor.js': chunk('vendor.js', 2_000, {
		imports: ['runtime.js', 'index.js'],
		modules: { '/repo/node_modules/.pnpm/zod@4.0.0/node_modules/zod/v4/index.js': 5_000 },
	}),
	'runtime.js': chunk('runtime.js', 1_000, {
		modules: { '/repo/node_modules/.pnpm/x/node_modules/@radix-ui/react-menu/dist/index.mjs': 500 },
	}),
	// Reached only through import(), so nobody downloads it to draw the first screen.
	'page.js': chunk('page.js', 90_000, {
		imports: ['vendor.js'],
		modules: { '/repo/src/features/status/index.tsx': 1 },
	}),
	'index.css': { type: 'asset' },
};

describe('overBudgetMessage', () => {
	it('accepts a first download that is exactly on budget, whatever the lazy chunks weigh', () => {
		expect(overBudgetMessage(bundle, 7_000)).toBeUndefined();
	});

	it('names the size, the budget and what to do when static imports take it over', () => {
		const message = overBudgetMessage(bundle, 6_999);

		expect(message).toContain('downloads 7,000 bytes of JavaScript');
		expect(message).toContain('budget of 6,999 (FIRST_DOWNLOAD_BUDGET in vite.config.ts)');
		expect(message).toContain('lazyPage');
	});

	it('lists what fills the first download, largest first, without the lazy chunks', () => {
		const listed = overBudgetMessage(bundle, 1)!.split('\n').filter((line) => /^\s+\d+ kB {2}/.test(line));

		expect(listed.map((line) => line.trim())).toEqual([
			'5 kB  zod',
			'3 kB  src/features/auth',
			'1 kB  @radix-ui/react-menu',
		]);
	});
});
