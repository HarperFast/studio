import {
	allowlistGatesEveryPath,
	expandEffectiveOperations,
	summarizeOperations,
} from '@/features/instance/config/roles/operations/operationsCatalog';
import { OperationsValueNotice } from '@/features/instance/config/roles/operations/OperationsValueNotice';
import { useAllowlistVersion } from '@/features/instance/config/roles/operations/useOperationsAllowlistSupported';
import { LocalRole } from '@/integrations/api/api.patch';
import {
	classifyOperationsValue,
	getOperationsAllowlist,
	rolePreventsOperationsAllowlist,
	structureUserDdlScope,
} from '@/integrations/api/localRolePermission';
import { pluralize } from '@/lib/pluralize';

/** A record under `operations` means a database of that name is the other half of the problem. */
function isRecordShaped(permission: LocalRole['permission']): boolean {
	const operations = permission.operations;
	return operations !== null && typeof operations === 'object' && !Array.isArray(operations);
}

/**
 * One-line effective-operations summary for a role carrying an `operations` allowlist, shown
 * where a role is assigned to a user so the restriction isn't a surprise (HarperFast/studio#1627).
 * Renders nothing for unrestricted roles.
 */
export function RoleOperationsSummary({ role }: { role: LocalRole | undefined }) {
	const allowlistVersion = useAllowlistVersion();
	const permission = role?.permission;
	// While the version is unresolved the verdict is unknowable, so say nothing rather than
	// briefly describe a restricted role as unrestricted.
	if (permission === undefined || allowlistVersion === undefined) {
		return null;
	}
	const kind = classifyOperationsValue(permission, allowlistVersion.supported);
	// Below the floor the key is either a real database grant or inert; neither is a restriction.
	if (kind === 'absent' || kind === 'database' || kind === 'inert') {
		return null;
	}
	// Assignment is what makes the fatal kind fatal, so this surface says so; the notice keeps the
	// two severities apart rather than borrowing the scarier wording for both.
	if (kind === 'breaks-auth' || kind === 'malformed') {
		return <OperationsValueNotice kind={kind} assigning databaseCollision={isRecordShaped(permission)} />;
	}
	if (rolePreventsOperationsAllowlist(permission)) {
		return (
			<p className="text-xs text-destructive">
				This role sets super_user or cluster_user, which Harper does not allow alongside an operations allowlist — the
				role cannot be saved until one of them is removed.
			</p>
		);
	}
	const gatesEveryPath = allowlistGatesEveryPath(allowlistVersion.band);
	// Phrased to follow either "…cannot run any operation" or "…restricted to N operations", so the
	// absolute wording is never left standing on a role that still reaches DDL.
	const ddlScope = structureUserDdlScope(permission);
	const ddlNote = !ddlScope
		? ''
		: gatesEveryPath
		? ` (its structure-user DDL${ddlScope === true ? '' : ` on ${ddlScope.join(', ')}`} needs listing too)`
		: ddlScope === true
		? ', except that it is a structure user: table and attribute DDL — and create/drop database — apply on any'
			+ ' database regardless of the list.'
		: `, except that it is a structure user: table and attribute DDL applies on ${ddlScope.join(', ')}`
			+ ' regardless of the list, and listing those operations cannot reach another database.';
	const effective = expandEffectiveOperations(
		getOperationsAllowlist(permission) ?? [],
		allowlistVersion.band,
		allowlistVersion.version,
	);
	if (effective.length === 0) {
		return (
			<p className="text-xs text-destructive">
				{(getOperationsAllowlist(permission) ?? []).length
					? "Every entry in this role's operations allowlist is inert"
					: "This role's operations allowlist is empty"} — users with it cannot run any Operations API call
				{gatesEveryPath
					? `, not even SQL${ddlScope ? ' or its structure-user DDL' : ''}.`
					: (
						<>
							{' '}(SQL is authorized by table permissions instead, so it is unaffected)
							{ddlScope ? '' : '.'}
							{ddlNote}
						</>
					)}
			</p>
		);
	}
	const summary = summarizeOperations(effective);
	return (
		<p className="text-xs text-muted-foreground" title={summary}>
			This role is restricted to {pluralize(effective.length, 'operation', 'operations')}
			: <span className="font-mono">{effective.slice(0, 5).join(', ')}</span>
			{effective.length > 5 ? ', …' : ''}
			{ddlNote}
			{/* title is hover-only, so the truncated names need a path to assistive tech. */}
			{effective.length > 5 && <span className="sr-only">Full list: {summary}</span>}
		</p>
	);
}
