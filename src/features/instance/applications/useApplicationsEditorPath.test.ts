/** @vitest-environment jsdom */
import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
	params: { organizationId: 'org', clusterId: 'clu' } as Record<string, string>,
	canBrowse: true as boolean | undefined,
	isPending: false,
	navigation: {} as Record<string, string>,
}));

vi.mock('@tanstack/react-router', () => ({ useParams: () => state.params }));
vi.mock('@/hooks/useInstanceOperationPermission', () => ({
	useInstanceOperationAccess: (operation: string) => operation === 'get_components' ? state.canBrowse : false,
}));
vi.mock('@/features/instance/extensions/useStudioExtensions', () => ({
	useStudioConfiguration: () => ({
		configuration: { navigation: state.navigation, pages: [] },
		isPending: state.isPending,
	}),
}));

const { useApplicationsEditorPath } = await import('./useApplicationsEditorPath');
const editorPath = () => renderHook(() => useApplicationsEditorPath()).result.current;

afterEach(() => {
	state.params = { organizationId: 'org', clusterId: 'clu' };
	state.canBrowse = true;
	state.isPending = false;
	state.navigation = {};
});

describe('useApplicationsEditorPath', () => {
	it("is the cluster's Applications page, tucked away or not", () => {
		expect(editorPath()).toBe('/org/clu/apps');
		state.navigation = { applications: 'tucked' };
		expect(editorPath()).toBe('/org/clu/apps');
	});

	it("is an instance's index, where Applications lives there", () => {
		state.params = { organizationId: 'org', clusterId: 'clu', instanceId: 'ins' };
		expect(editorPath()).toBe('/org/clu/instance/ins');
	});

	it.each([false, undefined])('is nothing for a role whose get_components access is %s', (canBrowse) => {
		state.canBrowse = canBrowse;
		expect(editorPath()).toBeUndefined();
	});

	it('is nothing on a cluster that hides Applications, or before its configuration says whether it does', () => {
		state.navigation = { applications: 'hidden' };
		expect(editorPath()).toBeUndefined();
		state.navigation = {};
		state.isPending = true;
		expect(editorPath()).toBeUndefined();
	});
});
