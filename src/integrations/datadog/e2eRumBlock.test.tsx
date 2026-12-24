/**
 * @vitest-environment jsdom
 */
import { stubDeployBuild } from '@/test/stubDeployBuild';
import { renderHook } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

const { init } = vi.hoisted(() => ({ init: vi.fn() }));
vi.mock('@datadog/browser-rum', () => ({ datadogRum: { init } }));

afterEach(() => {
	vi.unstubAllEnvs();
});

it('sends RUM only to the intake host the e2e suite blocks', async () => {
	vi.resetModules();
	stubDeployBuild({ mode: 'prod', envName: 'prod', telemetryEnabled: 'true' });
	const { useDatadog } = await import('./datadog');
	renderHook(() => useDatadog());

	const { site, proxy } = init.mock.calls[0][0];
	expect(proxy).toBeUndefined();
	// How the SDK builds the host: `buildEndpointUrl` in @datadog/js-core's endpointBuilder.
	const [extension, ...rest] = site.split('.').reverse();
	const intakeHost = `browser-intake-${rest.reverse().join('-')}.${extension}`;
	const readE2e = (file: string) => readFileSync(path.join(import.meta.dirname, '../../../e2e', file), 'utf8');
	const config = readE2e('playwright.config.ts');
	expect(config).toContain(`'${intakeHost}'`);
	expect(config).toContain(`'*.${intakeHost}'`);
	const spec = readE2e('tests/rum-blocked.anon.spec.ts');
	expect(spec).toContain(`'${intakeHost}'`);
	expect(spec).toContain(`'quota.${intakeHost}'`);
});
