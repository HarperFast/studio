// @ts-expect-error Not sure why node:path is complaining about esModuleInterop here
import path from 'node:path';
import { defineConfig } from 'vitest/config';

// These cannot take turns in a shared worker, where each file runs in a VM context.
const OWN_WORKER_FILES = [
	// Replace `location`, which fails there with "Cannot redefine property: location".
	'src/features/auth/CheckOAuth.test.tsx',
	'src/features/auth/VerifyEmail.test.tsx',
	'src/features/auth/hooks/useCloudSignIn.test.tsx',
	'src/router/__tests__/signedInSignInRedirect.test.ts',
	// Loads Tailwind, which calls the `registerHooks` that Vitest blocks there.
	'vite.config.test.ts',
	// Look up globals millions of times, which is slow enough there to run into the test timeout.
	'src/features/instance/databases/modals/recordLiteral.test.ts',
	'src/features/instance/extensions/content/markdownParse.test.ts',
];

export default defineConfig({
	// Tests never read a developer's gitignored .env.local, which points VITE_CENTRAL_MANAGER_API_URL at
	// live stage (#1689); only VITE_* exported in the shell reaches them, and CI exports none.
	envDir: false,
	test: {
		environment: 'node',
		// Files take turns in long-lived workers, so jsdom loads once per worker instead of once per file. Each
		// file still gets its own globals and modules, which vi.mock relies on.
		// Keep `include` out of the root config: projects add to it, so `own-worker` would run every file.
		projects: [
			{ extends: true, test: { name: 'vm', pool: 'vmForks', exclude: OWN_WORKER_FILES } },
			{ extends: true, test: { name: 'own-worker', pool: 'threads', include: OWN_WORKER_FILES } },
		],
		// A worker whose heap passes this is replaced: happy-dom files never give their memory back, and with
		// coverage on, every file costs more the longer its worker has lived. This works only here, not in a project.
		// A run peaks at about 0.5 GB per worker; `--maxWorkers` lowers their number.
		vmMemoryLimit: '400MB',
		exclude: [
			'**/node_modules/**',
			'**/dist/**',
			// Nested git worktrees live under .claude/worktrees/; without this
			// their test files get swept into runs from the main checkout.
			'**/.claude/worktrees/**',
			// The standalone Playwright integration harness under e2e/ has its own
			// runner; its *.spec.ts import '@playwright/test' and crash vitest's
			// collector ("test.describe() ... not expected here").
			'**/e2e/**',
		],
		setupFiles: [
			'./src/testSetup/vmContextGlobals.ts',
			'./src/testSetup/jsdomPolyfills.ts',
			'./src/testSetup/failOnRenderPhaseUpdate.ts',
			'./src/testSetup/failOnRealWebSocket.ts',
			'./src/features/instance/status/analytics/__tests__/setup.ts',
			'./src/lib/monaco/__tests__/setup.ts',
		],
		globals: true,
		coverage: {
			provider: 'v8',
			// json-summary + json feed the PR coverage comment in CI
			// (vitest-coverage-report-action); lcov stays for Sonar.
			reporter: ['text', 'lcov', 'json-summary', 'json'],
			// Still write coverage output when tests fail, so CI can post
			// the coverage report alongside the failure.
			reportOnFailure: true,
		},
	},
	resolve: {
		alias: {
			'@': path.resolve(__dirname, './src'),
		},
	},
});
