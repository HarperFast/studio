/**
 * @vitest-environment jsdom
 */
import { stubDeployBuild } from '@/test/stubDeployBuild';
import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { blockedDomains } from '../../e2e/blockedDomains';

const { init } = vi.hoisted(() => ({ init: vi.fn() }));
vi.mock('@datadog/browser-rum', () => ({ datadogRum: { init } }));

beforeEach(() => {
	vi.resetModules();
	stubDeployBuild({ mode: 'prod', envName: 'prod', telemetryEnabled: 'true' });
	// Google's snippet inserts itself before an existing script.
	document.head.replaceChildren(document.createElement('script'));
});

afterEach(() => {
	document.head.replaceChildren();
	vi.unstubAllEnvs();
});

function isBlocked(host: string) {
	return blockedDomains.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

function injectedScriptHosts() {
	return [...document.querySelectorAll<HTMLScriptElement>('script[src]')].map((script) => new URL(script.src).host);
}

it('sends RUM only to an intake host the e2e suite blocks', async () => {
	const { useDatadog } = await import('./datadog/datadog');
	renderHook(() => useDatadog());

	const { site, proxy } = init.mock.calls[0][0];
	expect(proxy).toBeUndefined();
	// How the SDK builds the host: `buildEndpointUrl` in @datadog/js-core's endpointBuilder.
	const [extension, ...rest] = site.split('.').reverse();
	expect(isBlocked(`browser-intake-${rest.reverse().join('-')}.${extension}`)).toBe(true);
});

it('loads Google Tag Manager only from a host the e2e suite blocks', async () => {
	const { useGTM } = await import('./google/gtm');
	renderHook(() => useGTM());

	expect(injectedScriptHosts().map(isBlocked)).toEqual([true]);
});

it('loads Reo only from a host the e2e suite blocks', async () => {
	vi.stubEnv('VITE_REO_DEV_CLIENT_ID', 'client');
	const { useReo } = await import('./reo/reo');
	renderHook(() => useReo());

	await waitFor(() => expect(injectedScriptHosts().map(isBlocked)).toEqual([true]));
});
