/** @vitest-environment jsdom */
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({
	permission: undefined as Record<string, unknown> | undefined,
	version: undefined as string | undefined,
	versionFailed: false,
}));

vi.mock('@/config/useInstanceClient', () => ({ useInstanceClientIdParams: () => ({ entityId: 'ins-1' }) }));
vi.mock('@/hooks/useAuth', () => ({ useInstanceAuth: () => ({ user: { role: { permission: session.permission } } }) }));
vi.mock('@tanstack/react-query', async (importOriginal) => ({
	...(await importOriginal<typeof import('@tanstack/react-query')>()),
	useQuery: () => ({
		data: session.version ? { version: session.version } : undefined,
		isError: session.versionFailed,
	}),
}));

const { useInstanceOperationAccess, useInstanceOperationPermission, useInstanceOperationsPermission } = await import(
	'./useInstanceOperationPermission'
);

const can = (operation: string) => renderHook(() => useInstanceOperationAccess(operation)).result.current;
const readOnly = { super_user: false, operations: ['read_log'] };

describe('useInstanceOperationAccess', () => {
	beforeEach(() => {
		session.permission = readOnly;
		session.version = undefined;
		session.versionFailed = false;
	});

	it('reads the instance user and version for the current route', () => {
		session.version = '5.3.0';

		expect(can('read_log')).toBe(true);
		expect(can('get_component_file')).toBe(false);
	});

	it('lets a super user run anything, before the version is known', () => {
		session.permission = { super_user: true };

		expect(can('deploy_component')).toBe(true);
	});

	it("has no answer while the user or an allowlisted role's version is loading", () => {
		expect(can('read_log')).toBeUndefined();
		session.permission = undefined;
		session.version = '5.3.0';
		expect(can('read_log')).toBeUndefined();
	});

	it('answers, rather than waiting forever, when the version cannot be read', () => {
		session.versionFailed = true;
		session.permission = { super_user: false, operations: ['read_log', 'get_status'] };

		expect(can('read_log')).toBe(true);
		expect(can('get_status')).toBe(false);
	});
});

describe('useInstanceOperationPermission', () => {
	it('reads an unknown answer as no, so it can gate a query directly', () => {
		session.permission = readOnly;
		session.version = undefined;
		session.versionFailed = false;

		expect(renderHook(() => useInstanceOperationPermission('read_log')).result.current).toBe(false);
	});
});

describe('useInstanceOperationsPermission', () => {
	const canAll = (operations: [string, ...string[]]) =>
		renderHook(() => useInstanceOperationsPermission(operations)).result.current;

	beforeEach(() => {
		session.permission = { super_user: false, operations: ['list_roles', 'alter_user'] };
		session.version = '5.3.0';
		session.versionFailed = false;
	});

	it('is true only when every operation is allowed', () => {
		expect(canAll(['list_roles', 'alter_user'])).toBe(true);
		expect(canAll(['list_roles', 'drop_user'])).toBe(false);
		expect(canAll(['drop_user', 'list_roles'])).toBe(false);
	});

	it('reads an unknown answer as no', () => {
		session.version = undefined;

		expect(canAll(['list_roles', 'alter_user'])).toBe(false);
	});
});
