import type { StudioLink } from '@/features/instance/extensions/manifest';
import type { LogSearch } from '@/features/instance/log/logView';
import {
	checkAnyOperationAllowed,
	checkInstanceManageAllowed,
	checkInstanceOperationAllowed,
} from '@/hooks/checkOperationPermission';
import { checkSchemaTablePermission } from '@/hooks/checkSchemaTablePermission';
import type { LocalRolePermission } from '@/integrations/api/api.patch';
import { getDatabasePermissionRecord, structureUserDdlScope } from '@/integrations/api/localRolePermission';

/** What a `<Link>` takes: a route, never an address, with each name from the manifest as its own param. */
export interface StudioLinkTarget {
	to: string;
	params: Record<string, string | undefined>;
	search?: LogSearch;
}

export type ResolvedStudioLink =
	| { target: StudioLinkTarget; blocked?: undefined }
	/** Why the viewer can't open it, as the sentence beside a disabled button. */
	| { target?: undefined; blocked: string };

export interface StudioLinkContext {
	organizationId?: string;
	clusterId?: string;
	instanceId?: string;
	application: string;
	permission: LocalRolePermission | undefined;
	/** As `checkInstanceOperationAllowed` takes it. */
	version: string | null | undefined;
}

type ReadableStudioLink = Exclude<StudioLink, { page: 'unsupported' }>;

/**
 * Where a manifest's link leads, or why it leads nowhere for this viewer. Each page judges the role as the
 * page itself does, since a link must not lead where Studio would turn the viewer away. A tab that
 * `studio.navigation` hides still opens: hiding focuses the nav, and a link is how a hidden tab is reached.
 */
export function resolveStudioLink(link: StudioLink, context: StudioLinkContext): ResolvedStudioLink {
	if (link.page === 'unsupported') {
		return { blocked: link.reason };
	}
	const blocked = whyBlocked(link, context);
	return blocked === undefined ? { target: linkTarget(link, context) } : { blocked };
}

function whyBlocked(link: ReadableStudioLink, { permission, version }: StudioLinkContext): string | undefined {
	switch (link.page) {
		case 'databases':
			return whyDatabasesBlocked(link, permission);
		case 'logs': {
			const allowed = checkInstanceOperationAllowed(permission, 'read_log', version);
			return allowed ? undefined : allowed === false
				? "Your role can't open Logs."
				: 'Studio is still checking whether your role can open Logs.';
		}
		// Secrets also needs Harper 5.2, which every Harper that serves component pages is past.
		case 'roles':
			return checkInstanceManageAllowed(permission) ? undefined : 'Only super users can open Roles.';
		case 'secrets':
			return checkInstanceManageAllowed(permission) ? undefined : 'Only super users can open Secrets.';
	}
}

function whyDatabasesBlocked(
	{ database, table }: Extract<StudioLink, { page: 'databases' }>,
	permission: LocalRolePermission | undefined,
): string | undefined {
	// The page lists its databases with `describe_all`, but a table's own view needs only one of the two.
	const describes = table === undefined ? ['describe_all'] : ['describe_all', 'describe_table'];
	if (!permission || (permission.super_user !== true && !checkAnyOperationAllowed(permission, describes))) {
		return "Your role can't open Databases.";
	}
	if (database === undefined) {
		return undefined;
	}
	if (table !== undefined) {
		return checkSchemaTablePermission(permission, database, table, 'read')
			? undefined
			: `Your role can't read ${database}.${table}.`;
	}
	return seesDatabase(permission, database) ? undefined : `Your role can't see any table in ${database}.`;
}

/**
 * Whether `describe_all` gives this role the database, which is all its overview needs: a structure user's, or one
 * where any table grants anything (harper v5.4.6 `security/permissionsTranslator.ts`).
 */
function seesDatabase(permission: LocalRolePermission, database: string): boolean {
	const structureScope = structureUserDdlScope(permission);
	return permission.super_user === true || structureScope === true
		|| (structureScope !== false && structureScope.includes(database))
		|| Object.values(getDatabasePermissionRecord(permission, database, false)?.tables ?? {})
			.some((grant) =>
				grant?.read === true || grant?.insert === true || grant?.update === true || grant?.delete === true
			);
}

function linkTarget(
	link: ReadableStudioLink,
	{ organizationId, clusterId, instanceId, application }: StudioLinkContext,
): StudioLinkTarget {
	// Local Studio has neither, so its pages sit at the root.
	const base = instanceId
		? '/$organizationId/$clusterId/instance/$instanceId'
		: clusterId
		? '/$organizationId/$clusterId'
		: '';
	const params = { organizationId, clusterId, instanceId };
	switch (link.page) {
		case 'databases':
			return {
				to: `${base}/databases/{-$databaseName}/{-$tableName}`,
				params: { ...params, databaseName: link.database, tableName: link.table },
			};
		case 'logs':
			return { to: `${base}/logs`, params, search: { application } };
		case 'roles':
			return { to: `${base}/config/roles`, params };
		case 'secrets':
			return { to: `${base}/config/secrets`, params };
	}
}
