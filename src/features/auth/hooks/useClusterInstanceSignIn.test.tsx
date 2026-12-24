/** @vitest-environment jsdom */
import { authStore } from '@/features/auth/store/authStore';
import { readSignInCluster } from '@/features/auth/store/signInMarkers';
import { storedSignInMarkers } from '@/features/auth/store/signInMarkersTestHelpers';
import type { Cluster, Instance, LocalUser } from '@/integrations/api/api.patch';
import { renderHook } from '@testing-library/react';
import type { AxiosInstance } from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { mutate } = vi.hoisted(() => ({ mutate: vi.fn() }));
vi.mock('@/integrations/api/instance/auth/useInstanceLoginMutation', () => ({
	useInstanceLoginMutation: () => ({ mutate, isPending: false }),
}));
vi.mock('@tanstack/react-router', () => {
	const router = { invalidate: vi.fn() };
	const navigate = vi.fn();
	return { useNavigate: () => navigate, useRouter: () => router, useSearch: () => ({}) };
});
vi.mock('sonner', () => ({ toast: { success: vi.fn() } }));

import { useClusterInstanceSignIn } from './useClusterInstanceSignIn';

const user = { username: 'admin' } as LocalUser;
const member = (id: string) =>
	({ id, instanceFqdn: `${id}.example.test`, operationsApiPort: 9925, operationsApiSecure: true }) as Instance;
const cluster = {
	id: 'clu-1',
	organizationId: 'org-1',
	fqdn: 'clu-1.example.test',
	instances: [member('ins-1'), member('ins-2')],
} as Cluster;

afterEach(() => {
	for (const id of ['clu-1', 'ins-1', 'ins-2', 'ins-9']) {
		authStore.signOutLocally(id);
	}
	localStorage.clear();
	vi.clearAllMocks();
});

async function signIn(instance: Instance | undefined, entityId = instance?.id ?? cluster.id, of = cluster) {
	mutate.mockImplementation((_, { onSuccess }) => onSuccess({ message: 'Login successful', user }));
	const instanceParams = {
		entityId,
		entityType: entityId === cluster.id ? 'cluster' : 'instance',
		instanceClient: {} as AxiosInstance,
	} as const;
	const { result } = renderHook(() => useClusterInstanceSignIn({ cluster: of, instance, instanceParams }));
	await result.current.submitForm({ username: 'admin', password: 'pw' });
}

describe(useClusterInstanceSignIn, () => {
	it("records the cluster with an instance's sign-in, and hands it to the login for a Fabric Connect fallback", async () => {
		await signIn(member('ins-1'));

		expect(storedSignInMarkers()).toEqual({ 'ins-1': 'https://ins-1.example.test:9925/' });
		expect(readSignInCluster('ins-1')).toBe('clu-1');
		expect(mutate).toHaveBeenCalledWith(
			expect.objectContaining({ entityId: 'ins-1', clusterId: 'clu-1' }),
			expect.anything(),
		);
	});

	it("records the cluster with each of its instances' sign-ins, and none with its own", async () => {
		await signIn(undefined);

		expect(Object.keys(storedSignInMarkers()).sort()).toEqual(['clu-1', 'ins-1', 'ins-2']);
		expect(readSignInCluster('ins-1')).toBe('clu-1');
		expect(readSignInCluster('ins-2')).toBe('clu-1');
		expect(readSignInCluster('clu-1')).toBeNull();
	});

	it.each(['TERMINATING', 'TERMINATED', 'REMOVED'])(
		"leaves alone the sign-in of an instance central manager keeps as %s when the cluster's is made",
		async (status) => {
			await signIn(undefined, cluster.id, { ...cluster, instances: [member('ins-1'), { ...member('ins-9'), status }] });

			expect(Object.keys(storedSignInMarkers()).sort()).toEqual(['clu-1', 'ins-1']);
		},
	);

	it("sends no login for an instance the route names that the cluster doesn't list", async () => {
		await signIn(undefined, 'ins-elsewhere');

		expect(mutate).not.toHaveBeenCalled();
		expect(storedSignInMarkers()).toEqual({});
	});

	it("records no cluster with the sign-in of an instance the cluster doesn't list", async () => {
		await signIn(member('ins-9'));

		expect(storedSignInMarkers()).toEqual({ 'ins-9': 'https://ins-9.example.test:9925/' });
		expect(readSignInCluster('ins-9')).toBeNull();
		expect(mutate).toHaveBeenCalledWith(expect.objectContaining({ clusterId: undefined }), expect.anything());
	});
});
