import { getStaffUserQueryOptions } from '@/features/admin/apiToken/queries/staffUsers';
import { organizationNamesQueryOptions } from '@/features/admin/upgrades/entityNames';
import { useStaffPermission } from '@/hooks/useAuth';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ReactNode } from 'react';

const linkClass = 'text-primary hover:underline dark:text-white';

export function IdLine({ id }: { id: string }) {
	return <span className="block font-mono text-xs whitespace-nowrap text-muted-foreground">{id}</span>;
}

function Unavailable({ label, id }: { label: string; id: string }) {
	return (
		<span className="block">
			<span className="block text-muted-foreground italic">{label}</span>
			<IdLine id={id} />
		</span>
	);
}

/** Names only while the account may read organizations: one that loses org:read falls back to ids. */
function useOrganizationNames(organizationId: string | null | undefined) {
	const canRead = useStaffPermission('org:read');
	const { data } = useQuery({
		...organizationNamesQueryOptions(organizationId ?? ''),
		enabled: canRead && !!organizationId,
	});
	return canRead && organizationId ? data : undefined;
}

export function OrganizationRef({ organizationId }: { organizationId: string }) {
	const organization = useOrganizationNames(organizationId);
	if (organization === undefined) { return <span className="font-mono text-xs whitespace-nowrap">{organizationId}
		</span>; }
	if (organization === null || organization.deleted) {
		return (
			<Unavailable
				label={organization?.name ? `${organization.name} (deleted)` : 'Organization unavailable'}
				id={organizationId}
			/>
		);
	}
	return (
		<span className="block">
			<Link to="/admin/organizations/$organizationId" params={{ organizationId }} className={linkClass}>
				{organization.name ?? organizationId}
			</Link>
			<IdLine id={organizationId} />
		</span>
	);
}

/**
 * A cluster by name, read through its organization. Rows of a free-tier round can lack the organization; their id
 * stands alone.
 */
export function ClusterRef({ organizationId, clusterId }: { organizationId?: string | null; clusterId: string }) {
	const organization = useOrganizationNames(organizationId);
	const canOpen = useStaffPermission('cluster:read');
	const cluster = organization?.clusters?.get(clusterId);
	if (organization && organization.clusters && !cluster) {
		return <Unavailable label="Cluster removed" id={clusterId} />;
	}
	if (!organizationId || !cluster) { return <span className="font-mono text-xs whitespace-nowrap">{clusterId}</span>; }
	const name = cluster.name ?? clusterId;
	return (
		<span className="block">
			{canOpen && !organization?.deleted
				? (
					<Link to="/$organizationId/$clusterId" params={{ organizationId, clusterId }} className={linkClass}>
						{name}
					</Link>
				)
				: <span>{name}</span>}
			<IdLine id={clusterId} />
		</span>
	);
}

/** The name of the cluster `clusterId`, or `undefined` until it is known. */
export function useClusterName(organizationId: string | null | undefined, clusterId: string) {
	return useOrganizationNames(organizationId)?.clusters?.get(clusterId)?.name ?? undefined;
}

export function useNamedOrganization(organizationId: string | null | undefined) {
	return useOrganizationNames(organizationId);
}

/** Who did something, by name or address. Central manager records the user id, or `system` for automatic assignment. */
export function StaffRef({ userId }: { userId: string }) {
	const automatic = userId === 'system';
	const { data } = useQuery({ ...getStaffUserQueryOptions(userId), enabled: !automatic });
	if (automatic) { return <span>Automatic assignment</span>; }
	if (data === 'removed') { return <span className="italic" title={userId}>Removed account</span>; }
	if (!data) { return <span className="font-mono text-xs" title={userId}>{userId}</span>; }
	const name = [data.firstname, data.lastname].filter(Boolean).join(' ');
	return <span title={`${data.email} · ${userId}`}>{name || data.email}</span>;
}

export function ExceptionRef({ exceptionId, children }: { exceptionId: string; children?: ReactNode }) {
	return (
		<Link
			to="/admin/upgrades/exceptions"
			search={{ exception: exceptionId }}
			className={`${linkClass} font-mono text-xs whitespace-nowrap`}
		>
			{children ?? exceptionId}
		</Link>
	);
}

const EXCEPTION_ID = /\buex-[A-Za-z0-9]+/g;

/** A skip reason with each exception id in it linked: central manager names the exception only in the prose. */
export function ReasonWithExceptions({ reason }: { reason: string }) {
	const parts: ReactNode[] = [];
	let last = 0;
	for (const match of reason.matchAll(EXCEPTION_ID)) {
		parts.push(reason.slice(last, match.index));
		parts.push(<ExceptionRef key={match.index} exceptionId={match[0]} />);
		last = match.index + match[0].length;
	}
	parts.push(reason.slice(last));
	return <>{parts}</>;
}
