/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authStore, OverallAppSignIn } from './authStore';
import { signInClusterKey, signInMarkerKey } from './signInMarkers';
import { seedSignInMarkers, storedSignInMarkers } from './signInMarkersTestHelpers';

const { getInstanceUserInfo } = vi.hoisted(() => ({ getInstanceUserInfo: vi.fn() }));
vi.mock('@/integrations/api/instance/status/getInstanceUserInfo', () => ({ getInstanceUserInfo }));

type SetArgs = Parameters<typeof authStore.setUserForIdAndKey>;
const ENTITIES = ['clu-1', 'ins-1', 'ins-2', 'ins-3', OverallAppSignIn];
const url = (id: string) => `https://${id}.example.com:9925/`;
const newer = 'https://ins-1-2.example.com:9925/';

function signIn(id: string, clusterId?: string, store = authStore) {
	store.setUserForIdAndKey(id as SetArgs[0], url(id) as SetArgs[1], { username: 'admin' } as SetArgs[2], {
		clusterId,
	});
}

function storedCluster(id: string) {
	return localStorage.getItem(signInClusterKey(id));
}

// What another tab writes: on this release a marker and its cluster, on an earlier one the marker alone.
function signInInAnotherTab(id: string, clusterId?: string) {
	seedSignInMarkers({ [id]: url(id) });
	if (clusterId) {
		localStorage.setItem(signInClusterKey(id), clusterId);
	}
}

function refuseWritesTo(refused: string) {
	const setItem = Storage.prototype.setItem;
	return vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function(this: Storage, key, value) {
		if (key === refused) {
			throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
		}
		setItem.call(this, key, value);
	});
}

beforeEach(() => {
	localStorage.clear();
	vi.spyOn(console, 'debug').mockImplementation(() => undefined);
});

afterEach(() => {
	vi.resetAllMocks();
	vi.restoreAllMocks();
	ENTITIES.forEach((id) => authStore.signOutLocally(id));
	localStorage.clear();
});

describe("an instance sign-in's cluster", () => {
	it('is stored beside its marker, which still holds only the URL an earlier release reads', () => {
		signIn('ins-1', 'clu-1');

		expect(storedCluster('ins-1')).toBe('clu-1');
		expect(localStorage.getItem(signInMarkerKey('ins-1'))).toBe(url('ins-1'));
		expect(storedSignInMarkers()).toEqual({ 'ins-1': url('ins-1') });
	});

	it('is not stored for a sign-in made without one', () => {
		signIn('ins-1');

		expect(storedCluster('ins-1')).toBeNull();
	});

	it.each([['the cluster itself', 'clu-1'], ['the app sign-in', OverallAppSignIn]])('is not stored for %s', (_, id) => {
		signIn(id, 'clu-1');

		expect(storedCluster(id)).toBeNull();
		expect(storedSignInMarkers()).toHaveProperty(id);
	});

	it('is stored after the marker, and removed before it at a sign-out', () => {
		const setItem = vi.spyOn(Storage.prototype, 'setItem');
		const removeItem = vi.spyOn(Storage.prototype, 'removeItem');

		signIn('ins-1', 'clu-1');
		authStore.signOutLocally('ins-1');

		const keys = [signInMarkerKey('ins-1'), signInClusterKey('ins-1')];
		const order = (spy: typeof setItem | typeof removeItem) =>
			spy.mock.calls.map(([key]) => key).filter((key) => keys.includes(key));
		expect(order(setItem)).toEqual([signInMarkerKey('ins-1'), signInClusterKey('ins-1')]);
		expect(order(removeItem)).toEqual([signInClusterKey('ins-1'), signInMarkerKey('ins-1')]);
		expect(storedCluster('ins-1')).toBeNull();
	});

	it('goes, with its marker, when a failed check removes the marker', async () => {
		signIn('ins-1', 'clu-1');
		getInstanceUserInfo.mockRejectedValue(new Error('Network Error'));
		vi.spyOn(console, 'error').mockImplementation(() => undefined);

		await authStore.reloadUser('ins-1');

		expect(storedSignInMarkers()).toEqual({});
		expect(storedCluster('ins-1')).toBeNull();
	});

	it("stays with another tab's newer marker that a failed check leaves", async () => {
		signIn('ins-1', 'clu-1');
		seedSignInMarkers({ 'ins-1': newer });
		getInstanceUserInfo.mockRejectedValue(new Error('Network Error'));
		vi.spyOn(console, 'error').mockImplementation(() => undefined);

		await authStore.reloadUser('ins-1');

		expect(storedSignInMarkers()).toEqual({ 'ins-1': newer });
		expect(storedCluster('ins-1')).toBe('clu-1');
	});

	it('is not stored while storage refuses the marker, and is with it at the check that records it', async () => {
		const refused = refuseWritesTo(signInMarkerKey('ins-1'));
		signIn('ins-1', 'clu-1');
		expect(storedCluster('ins-1')).toBeNull();
		refused.mockRestore();
		getInstanceUserInfo.mockResolvedValue({ username: 'admin' });

		await authStore.reloadUser('ins-1');

		expect(storedSignInMarkers()).toEqual({ 'ins-1': url('ins-1') });
		expect(storedCluster('ins-1')).toBe('clu-1');
	});

	it('still signs in, untagged in storage but known to this tab, when storage refuses it', () => {
		refuseWritesTo(signInClusterKey('ins-1'));

		expect(() => signIn('ins-1', 'clu-1')).not.toThrow();

		expect(storedSignInMarkers()).toEqual({ 'ins-1': url('ins-1') });
		expect(storedCluster('ins-1')).toBeNull();
		expect(authStore.signInsOfCluster('clu-1')).toEqual(['ins-1']);
	});

	it.each([
		['a sign-out here', () => authStore.signOutLocally('ins-1')],
		['an app sign-out elsewhere', () => {
			localStorage.clear();
			authStore.forgetAppSignInEndedElsewhere();
		}],
	])('is not carried from a sign-in that %s ended into the next one', (_, endSignIn) => {
		signIn('ins-1', 'clu-1');
		endSignIn();

		signIn('ins-1');

		expect(storedCluster('ins-1')).toBeNull();
		expect(authStore.signInsOfCluster('clu-1')).toEqual([]);
	});

	it('stays stored through a later sign-in that names none, such as a reload whose cluster did not load', () => {
		signIn('ins-1', 'clu-1');

		signIn('ins-1');

		expect(storedCluster('ins-1')).toBe('clu-1');
	});

	it('is not written back by a later sign-in that names none once another tab removed it', () => {
		signIn('ins-1', 'clu-1');
		localStorage.removeItem(signInClusterKey('ins-1'));

		signIn('ins-1');

		expect(storedCluster('ins-1')).toBeNull();
		expect(authStore.signInsOfCluster('clu-1')).toEqual([]);
	});

	it('is held from storage by a sign-in that names none, past another tab removing its marker and cluster', () => {
		signInInAnotherTab('ins-1', 'clu-1');
		signIn('ins-1');

		localStorage.removeItem(signInClusterKey('ins-1'));
		localStorage.removeItem(signInMarkerKey('ins-1'));

		expect(authStore.signInsOfCluster('clu-1')).toEqual(['ins-1']);
	});
});

describe('a sign-out that finds no marker', () => {
	it("leaves the cluster of another tab's sign-in that lands before it finishes", async () => {
		vi.resetModules();
		const { authStore: otherTab } = await import('./authStore');
		const getItem = Storage.prototype.getItem;
		let interleaved = false;
		vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function(this: Storage, key) {
			const value = getItem.call(this, key);
			if (key === signInMarkerKey('ins-1') && !interleaved) {
				interleaved = true;
				signIn('ins-1', 'clu-1', otherTab);
			}
			return value;
		});

		authStore.signOutLocally('ins-1');

		expect(interleaved).toBe(true);
		expect(storedSignInMarkers()).toEqual({ 'ins-1': url('ins-1') });
		expect(storedCluster('ins-1')).toBe('clu-1');
	});
});

describe('a cluster storage refused to record', () => {
	function signInRefused() {
		const refused = refuseWritesTo(signInClusterKey('ins-1'));
		signIn('ins-1', 'clu-1');
		refused.mockRestore();
		expect(storedCluster('ins-1')).toBeNull();
	}

	it.each([
		['sign-in', () => signIn('ins-2')],
		['sign-out', () => authStore.signOutLocally('ins-2')],
		['check', async () => {
			getInstanceUserInfo.mockResolvedValue({ username: 'admin' });
			await authStore.reloadUser('ins-1');
		}],
	])("is written at this tab's next %s", async (_, next) => {
		signInRefused();

		await next();

		expect(storedCluster('ins-1')).toBe('clu-1');
	});

	it.each([
		['replaced', () => seedSignInMarkers({ 'ins-1': newer })],
		['removed', () => localStorage.removeItem(signInMarkerKey('ins-1'))],
	])('is not written onto a marker another tab %s', (_, change) => {
		signInRefused();
		change();

		signIn('ins-2');

		expect(storedCluster('ins-1')).toBeNull();
	});

	it.each([
		['a sign-out', () => {
			authStore.signOutLocally('ins-1');
			signInInAnotherTab('ins-1');
		}],
		['a sign-in that names none', () => signIn('ins-1')],
	])('is not written once %s replaced its sign-in', (_, replace) => {
		signInRefused();
		replace();

		signIn('ins-2');

		expect(storedCluster('ins-1')).toBeNull();
	});
});

describe('authStore.signInsOfCluster', () => {
	it('lists the sign-ins made under exactly that cluster, here and in other tabs, and not the cluster itself', () => {
		signIn('clu-1');
		signIn('ins-1', 'clu-1');
		signInInAnotherTab('ins-2', 'clu-1');
		signInInAnotherTab('ins-3', 'clu-2');

		expect(authStore.signInsOfCluster('clu-1')).toEqual(['ins-1', 'ins-2']);
		expect(authStore.signInsOfCluster('clu-2')).toEqual(['ins-3']);
	});

	it('leaves out a marker recorded without a cluster, as every earlier release recorded them', () => {
		signInInAnotherTab('ins-1');
		signIn('ins-2');

		expect(authStore.signInsOfCluster('clu-1')).toEqual([]);
	});

	it('leaves out a cluster left behind with no sign-in', () => {
		localStorage.setItem(signInClusterKey('ins-1'), 'clu-1');

		expect(authStore.signInsOfCluster('clu-1')).toEqual([]);
	});

	it('leaves out a sign-in once it is signed out', () => {
		signIn('ins-1', 'clu-1');

		authStore.signOutLocally('ins-1');

		expect(authStore.signInsOfCluster('clu-1')).toEqual([]);
	});

	it("keeps this tab's sign-in after another tab removed its marker and cluster", () => {
		signIn('ins-1', 'clu-1');
		localStorage.removeItem(signInClusterKey('ins-1'));
		localStorage.removeItem(signInMarkerKey('ins-1'));

		expect(authStore.signInsOfCluster('clu-1')).toEqual(['ins-1']);
	});

	it('keeps a sign-in loaded at startup after another tab removed its marker and cluster', async () => {
		signInInAnotherTab('ins-1', 'clu-1');
		vi.resetModules();
		const { authStore: loaded } = await import('./authStore');

		localStorage.removeItem(signInClusterKey('ins-1'));
		localStorage.removeItem(signInMarkerKey('ins-1'));

		expect(loaded.signInsOfCluster('clu-1')).toEqual(['ins-1']);
	});
});
