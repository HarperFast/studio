import { getOperationInfo, isOperationGroupName } from '@/features/instance/config/roles/operations/operationsCatalog';
import {
	checkAnyOperationAllowed,
	checkImportDataOperationsAllowed,
	checkImportMethodAllowed,
	checkImportSourceAllowed,
	checkInstanceOperationAllowed,
	checkSuperUserOperationAllowed,
	checkTableActionAllowed,
	IMPORT_METHODS,
	TABLE_ACTION_OPERATIONS,
} from '@/hooks/checkOperationPermission';
import { LocalRolePermission } from '@/integrations/api/api.patch';
import { describe, expect, it } from 'vitest';

function perm(value: Record<string, unknown>): LocalRolePermission {
	return value as unknown as LocalRolePermission;
}

describe('checkAnyOperationAllowed', () => {
	it('restricts nothing when the role has no allowlist', () => {
		expect(checkAnyOperationAllowed(undefined, ['insert'])).toBe(true);
		expect(checkAnyOperationAllowed(perm({ structure_user: true }), ['insert'])).toBe(true);
	});

	it('restricts nothing when the allowlist is malformed', () => {
		expect(checkAnyOperationAllowed(perm({ operations: 'read_only' }), ['insert'])).toBe(true);
		expect(checkAnyOperationAllowed(perm({ operations: ['sql', 42] }), ['insert'])).toBe(true);
	});

	// What a pre-5.0 instance puts under this key is a database record, and permissionsTranslator
	// writes one there for any upgraded v4 role owning a database of that name. Only an array of
	// strings is an allowlist, so shape alone keeps those roles ungated -- no version lookup needed.
	it('reads a database record under `operations` as no allowlist at all', () => {
		const upgradedV4Role = perm({
			operations: { tables: { dog: { read: true, insert: true, update: true, delete: true } } },
		});
		expect(checkAnyOperationAllowed(upgradedV4Role, ['insert'])).toBe(true);
		expect(checkAnyOperationAllowed(upgradedV4Role, ['deploy_component'])).toBe(true);
	});

	it('denies everything on an empty allowlist, as the server does', () => {
		expect(checkAnyOperationAllowed(perm({ operations: [] }), ['insert'])).toBe(false);
	});

	it('allows a directly listed operation and denies unlisted ones', () => {
		const permission = perm({ operations: ['insert', 'update'] });
		expect(checkAnyOperationAllowed(permission, ['insert'])).toBe(true);
		expect(checkAnyOperationAllowed(permission, ['delete'])).toBe(false);
		expect(checkAnyOperationAllowed(permission, ['delete', 'update'])).toBe(true);
	});

	it('expands group names to their members', () => {
		const permission = perm({ operations: ['standard_user'] });
		expect(checkAnyOperationAllowed(permission, ['insert'])).toBe(true);
		expect(checkAnyOperationAllowed(permission, ['create_table'])).toBe(false);
	});

	it('lets a canonical entry cover operations checked under a legacy alias', () => {
		expect(checkAnyOperationAllowed(perm({ operations: ['search_by_hash'] }), ['search_by_id'])).toBe(true);
		expect(checkAnyOperationAllowed(perm({ operations: ['create_database'] }), ['create_schema'])).toBe(
			true,
		);
	});

	// The server stores allowlist entries verbatim but resolves the incoming operation to its
	// canonical api_name, so granting an alias grants nothing.
	it('treats a legacy alias inside the allowlist as a dead entry', () => {
		expect(checkAnyOperationAllowed(perm({ operations: ['search_by_id'] }), ['search_by_hash'])).toBe(
			false,
		);
		expect(checkAnyOperationAllowed(perm({ operations: ['create_schema'] }), ['create_database'])).toBe(
			false,
		);
	});

	it('matches unknown (component-registered) names verbatim', () => {
		const permission = perm({ operations: ['my_component_op'] });
		expect(checkAnyOperationAllowed(permission, ['my_component_op'])).toBe(true);
		expect(checkAnyOperationAllowed(permission, ['insert'])).toBe(false);
	});

	it('reuses the expansion for a repeated allowlist instance', () => {
		const operations = ['read_only'];
		expect(checkAnyOperationAllowed(perm({ operations }), ['sql'])).toBe(true);
		expect(checkAnyOperationAllowed(perm({ operations }), ['sql'])).toBe(true);
		expect(checkAnyOperationAllowed(perm({ operations }), ['insert'])).toBe(false);
	});
});

describe('operation mappings', () => {
	// Verbatim matching only works against canonical catalog entries; an alias or group name here
	// would silently never match.
	it('name only canonical, non-group catalog operations', () => {
		for (const name of [...Object.values(TABLE_ACTION_OPERATIONS).flat(), 'csv_data_load', 'csv_url_load', 'get_job']) {
			const info = getOperationInfo(name);
			expect(info, name).toBeDefined();
			expect(info?.aliasOf, name).toBeUndefined();
			expect(isOperationGroupName(name), name).toBe(false);
		}
	});

	it('maps each table action to the operation it issues', () => {
		expect(TABLE_ACTION_OPERATIONS.insert).toEqual(['insert']);
		expect(TABLE_ACTION_OPERATIONS.update).toEqual(['update']);
		expect(TABLE_ACTION_OPERATIONS.delete).toEqual(['delete']);
	});
});

describe('checkTableActionAllowed', () => {
	// Before 5.3 verifyPerms clears a super_user ahead of the allowlist, and from 5.3 Harper refuses to
	// store a list on one, so gating one would hide UI that works.
	it('ignores the allowlist for a super_user', () => {
		expect(checkTableActionAllowed(perm({ super_user: true, operations: [] }), 'insert')).toBe(true);
		expect(checkTableActionAllowed(perm({ super_user: true, operations: ['read_only'] }), 'delete')).toBe(
			true,
		);
	});

	// Elevated, but not past the list for DML on any version.
	it('still applies the allowlist to structure_user and cluster_user', () => {
		expect(checkTableActionAllowed(perm({ structure_user: true, operations: ['read_only'] }), 'insert'))
			.toBe(false);
		expect(checkTableActionAllowed(perm({ cluster_user: true, operations: ['read_only'] }), 'insert'))
			.toBe(false);
	});

	it('applies the allowlist per action', () => {
		const readOnly = perm({ operations: ['read_only'] });
		expect(checkTableActionAllowed(readOnly, 'read')).toBe(true);
		expect(checkTableActionAllowed(readOnly, 'insert')).toBe(false);
		expect(checkTableActionAllowed(readOnly, 'update')).toBe(false);
		expect(checkTableActionAllowed(readOnly, 'delete')).toBe(false);

		const standard = perm({ operations: ['standard_user'] });
		expect(checkTableActionAllowed(standard, 'insert')).toBe(true);
		expect(checkTableActionAllowed(standard, 'delete')).toBe(true);
	});

	// A bulk load is Import Data's operation, not Add Records'.
	it('does not accept a bulk load as an insert', () => {
		expect(checkTableActionAllowed(perm({ operations: ['csv_url_load'] }), 'insert')).toBe(false);
	});

	it('leaves roles without an allowlist untouched', () => {
		expect(checkTableActionAllowed(undefined, 'insert')).toBe(true);
		expect(checkTableActionAllowed(perm({ structure_user: true }), 'delete')).toBe(true);
	});
});

describe('checkImportDataOperationsAllowed', () => {
	it('accepts an insert grant, which the JSON-records source uses directly', () => {
		expect(checkImportDataOperationsAllowed(perm({ operations: ['insert'] }))).toBe(true);
	});

	// A CSV load returns a job id that the client then polls, so the load alone is a trap: the write
	// commits, the poll 403s, and the reported failure invites a duplicating retry.
	it('requires get_job alongside a CSV load', () => {
		expect(checkImportDataOperationsAllowed(perm({ operations: ['csv_url_load'] }))).toBe(false);
		expect(checkImportDataOperationsAllowed(perm({ operations: ['csv_url_load', 'get_job'] }))).toBe(true);
		expect(checkImportDataOperationsAllowed(perm({ operations: ['csv_data_load', 'get_job'] }))).toBe(true);
		// standard_user carries the loads and get_job (via read_only).
		expect(checkImportDataOperationsAllowed(perm({ operations: ['standard_user'] }))).toBe(true);
	});

	it('denies a read-only or empty allowlist, and ignores both for a super_user', () => {
		expect(checkImportDataOperationsAllowed(perm({ operations: ['read_only'] }))).toBe(false);
		expect(checkImportDataOperationsAllowed(perm({ structure_user: true, operations: [] }))).toBe(false);
		expect(checkImportDataOperationsAllowed(perm({ super_user: true, operations: [] }))).toBe(true);
	});

	it('restricts nothing without an allowlist', () => {
		expect(checkImportDataOperationsAllowed(undefined)).toBe(true);
		expect(checkImportDataOperationsAllowed(perm({ structure_user: true }))).toBe(true);
	});
});

describe('per-method and per-source import capability', () => {
	// The launcher being open does not mean every method inside it is: an insert-only role can post
	// records but cannot run either CSV load, and a URL-load role is the mirror image.
	it('offers only the methods a role can run', () => {
		const insertOnly = perm({ operations: ['insert'] });
		expect(checkImportMethodAllowed(insertOnly, 'sample')).toBe(true);
		expect(checkImportMethodAllowed(insertOnly, 'file')).toBe(true);
		expect(checkImportMethodAllowed(insertOnly, 'url')).toBe(false);

		const urlOnly = perm({ operations: ['csv_url_load', 'get_job'] });
		expect(checkImportMethodAllowed(urlOnly, 'url')).toBe(true);
		expect(checkImportMethodAllowed(urlOnly, 'sample')).toBe(false);
		expect(checkImportMethodAllowed(urlOnly, 'file')).toBe(false);
	});

	// `sample` and `file` each cover two operations, so the method staying open does not settle the
	// choice the user makes inside it.
	it('resolves the ambiguous methods per source', () => {
		const insertOnly = perm({ operations: ['insert'] });
		expect(checkImportSourceAllowed(insertOnly, 'json-records')).toBe(true);
		expect(checkImportSourceAllowed(insertOnly, 'csv-data')).toBe(false);
		expect(checkImportSourceAllowed(insertOnly, 'csv-url')).toBe(false);

		const csvOnly = perm({ operations: ['csv_data_load', 'get_job'] });
		expect(checkImportSourceAllowed(csvOnly, 'csv-data')).toBe(true);
		expect(checkImportSourceAllowed(csvOnly, 'json-records')).toBe(false);
	});

	it('keeps a super_user and an unrestricted role fully capable', () => {
		expect(checkImportMethodAllowed(perm({ super_user: true, operations: [] }), 'url')).toBe(true);
		expect(checkImportSourceAllowed(perm({ super_user: true, operations: [] }), 'csv-data')).toBe(true);
		expect(checkImportSourceAllowed(undefined, 'csv-url')).toBe(true);
	});

	it('agrees with the launcher gate', () => {
		const denied = perm({ operations: ['read_only'] });
		expect(IMPORT_METHODS.every((method) => !checkImportMethodAllowed(denied, method))).toBe(true);
		expect(checkImportDataOperationsAllowed(denied)).toBe(false);
	});
});

describe('checkSuperUserOperationAllowed', () => {
	it('grants a super user', () => {
		expect(checkSuperUserOperationAllowed(perm({ super_user: true }), 'get_configuration')).toBe(true);
	});

	it('grants a role whose allowlist names the operation, or a group holding it', () => {
		expect(checkSuperUserOperationAllowed(perm({ operations: ['get_configuration'] }), 'get_configuration')).toBe(true);
		expect(checkSuperUserOperationAllowed(perm({ operations: ['admin_read'] }), 'get_configuration')).toBe(true);
	});

	it('refuses a role without an allowlist, since only one admits a super-user operation', () => {
		expect(checkSuperUserOperationAllowed(undefined, 'get_configuration')).toBe(false);
		expect(checkSuperUserOperationAllowed(perm({ structure_user: true }), 'get_configuration')).toBe(false);
		expect(checkSuperUserOperationAllowed(perm({ operations: 'admin_read' }), 'get_configuration')).toBe(false);
	});

	it('refuses an allowlist that leaves the operation out', () => {
		expect(checkSuperUserOperationAllowed(perm({ operations: ['deploy_component'] }), 'get_configuration')).toBe(false);
		expect(checkSuperUserOperationAllowed(perm({ operations: [] }), 'get_configuration')).toBe(false);
	});
});

describe('checkInstanceOperationAllowed', () => {
	const readOnly = perm({
		super_user: false,
		cluster_user: false,
		operations: ['read_log', 'get_components', 'get_status'],
	});

	it('lets a super user run anything', () => {
		expect(checkInstanceOperationAllowed(perm({ super_user: true }), 'read_log', '5.3.0')).toBe(true);
	});

	it('grants a role only what its allowlist lists', () => {
		expect(checkInstanceOperationAllowed(readOnly, 'read_log', '5.3.0')).toBe(true);
		expect(checkInstanceOperationAllowed(readOnly, 'get_component_file', '5.3.0')).toBe(false);
	});

	it('grants nothing to a role without an allowlist, unlike checkAnyOperationAllowed', () => {
		expect(checkInstanceOperationAllowed(perm({ structure_user: true }), 'read_log', undefined)).toBe(false);
	});

	it("has no answer while the user, or an allowlisted role's version, is loading", () => {
		expect(checkInstanceOperationAllowed(undefined, 'read_log', '5.3.0')).toBeUndefined();
		expect(checkInstanceOperationAllowed(readOnly, 'read_log', undefined)).toBeUndefined();
		expect(checkInstanceOperationAllowed(perm({ super_user: true }), 'read_log', undefined)).toBe(true);
	});

	it('grants on a version it could not read only what every version grants', () => {
		expect(checkInstanceOperationAllowed(readOnly, 'read_log', null)).toBe(true);
		expect(checkInstanceOperationAllowed(readOnly, 'get_status', null)).toBe(false);
		expect(checkInstanceOperationAllowed(readOnly, 'get_component_file', null)).toBe(false);
	});

	it("does not credit a group with a member the instance's version predates", () => {
		const standardUser = perm({ operations: ['standard_user'] });
		// Same allowlist and band at both versions, so a cache keyed by band alone answers the second from the first.
		expect(checkInstanceOperationAllowed(standardUser, 'invalidate', '5.4.2')).toBe(false);
		expect(checkInstanceOperationAllowed(standardUser, 'invalidate', '5.5.0')).toBe(true);
		expect(checkInstanceOperationAllowed(standardUser, 'invalidate', null)).toBe(false);
	});

	it('follows the gate on versions where a listing does not match', () => {
		// get_status is unnamed before 5.3, so listing it grants nothing there.
		expect(checkInstanceOperationAllowed(readOnly, 'get_status', '5.2.15')).toBe(false);
		// An alias resolves to its canonical entry, so listing the alias grants nothing.
		expect(checkInstanceOperationAllowed(perm({ operations: ['describe_database'] }), 'describe_database', '5.3.0'))
			.toBe(false);
	});
});
