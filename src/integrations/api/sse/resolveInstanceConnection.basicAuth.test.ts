/** @vitest-environment jsdom */
import { authStore } from '@/features/auth/store/authStore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveInstanceConnection } from './resolveInstanceConnection';

const ID = 'ins-sse';
const AT = 'https://host.example.com:9925/';
const credential = { username: 'admin', password: 'pw' };
const BASIC = `Basic ${btoa('admin:pw')}`;

beforeEach(() => {
	vi.spyOn(authStore, 'getOperationsUrl').mockReturnValue(AT);
	vi.spyOn(authStore, 'checkForFabricConnect').mockReturnValue(false);
	vi.spyOn(authStore, 'getOperationToken').mockReturnValue(undefined);
});

afterEach(() => {
	vi.restoreAllMocks();
	localStorage.clear();
});

describe('an SSE stream with a stored Basic Auth credential', () => {
	it.each([
		['as the stream is', AT],
		['without its trailing slash', 'https://host.example.com:9925'],
		['in capitals', 'HTTPS://HOST.EXAMPLE.COM:9925/'],
	])('sends it to the URL it was entered for, spelled %s', (_, enteredFor) => {
		authStore.flagForBasicAuth(ID, { ...credential, url: enteredFor });

		const { headers, credentials } = resolveInstanceConnection({ id: ID });

		expect(headers.Authorization).toBe(BASIC);
		expect(credentials).toBe('same-origin');
	});

	it.each([
		['another host', 'https://old-host.example.com:9925/'],
		['another path on its host', 'https://host.example.com:9925/other/'],
	])("sends that host's cookies instead to a URL on %s", (_, enteredFor) => {
		authStore.flagForBasicAuth(ID, { ...credential, url: enteredFor });

		const { headers, credentials } = resolveInstanceConnection({ id: ID });

		expect(headers.Authorization).toBeUndefined();
		expect(credentials).toBe('include');
	});

	it.each(['pässword', 'пароль-€-🔑'])('sends the password %s as UTF-8, as axios does', (password) => {
		authStore.flagForBasicAuth(ID, { username: 'admin', password, url: AT });

		const sent = resolveInstanceConnection({ id: ID }).headers.Authorization.replace('Basic ', '');

		expect(new TextDecoder().decode(Uint8Array.from(atob(sent), (char) => char.charCodeAt(0)))).toBe(
			`admin:${password}`,
		);
	});

	it('sends an accented username as is, as axios does, since Harper refuses it as UTF-8', () => {
		authStore.flagForBasicAuth(ID, { username: 'josé', password: 'secret', url: AT });

		expect(resolveInstanceConnection({ id: ID }).headers.Authorization).toBe(`Basic ${btoa('josé:secret')}`);
	});

	it('sends one stored before its URL was recorded to any URL', () => {
		authStore.flagForBasicAuth(ID, credential);

		const { headers } = resolveInstanceConnection({ id: ID, operationsUrl: 'https://elsewhere.example.com:9925/' });

		expect(headers.Authorization).toBe(BASIC);
	});
});

describe('a Basic Auth password outside ASCII', () => {
	it('is sent as UTF-8, as the instance client sends it', () => {
		authStore.flagForBasicAuth(ID, { username: 'admin', password: 'café', url: AT });

		const { headers } = resolveInstanceConnection({ id: ID });

		expect(headers.Authorization).toBe(`Basic ${btoa('admin:caf\u00c3\u00a9')}`);
	});
});
