import { isDeletedCluster } from '@/config/clusterStatuses';
import { getStaffUserQueryOptions } from '@/features/admin/apiToken/queries/staffUsers';
import { organizationNamesQueryOptions } from '@/features/admin/upgrades/entityNames';
import { useStaffPermission } from '@/hooks/useAuth';
import { errorStatus } from '@/lib/errorStatus';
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

/**
 * Names only while the account may read organizations: one that loses org:read, or is refused a refresh, falls back to
 * ids. `fresh` reads again when it mounts, for a confirmation that lists what a write would change.
 */
function useOrganizationNamesQuery(organizationId: string | null | undefined, { fresh = false } = {}) {
	const canRead = useStaffPermission('org:read');
	const { data, error, fetchStatus, isError } = useQuery({
		...organizationNamesQueryOptions(organizationId ?? ''),
		enabled: canRead && !!organizationId,
		...(fresh ? { refetchOnMount: 'always' as const } : {}),
	});
	const organization = canRead && organizationId && errorStatus(error) !== 403 ? data : undefined;
	// A read paused offline has not answered yet either.
	return { organization, isFetching: fetchStatus !== 'idle', isError };
}

const useOrganizationNames = (organizationId: string | null | undefined) =>
	useOrganizationNamesQuery(organizationId).organization;

/** `showId: false` where the row already shows an id containing this one. */
export function OrganizationRef({ organizationId, showId = true }: { organizationId: string; showId?: boolean }) {
	const organization = useOrganizationNames(organizationId);
	if (organization === undefined) {
		return <span className="font-mono text-xs whitespace-nowrap">{organizationId}</span>;
	}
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
			{showId && <IdLine id={organizationId} />}
		</span>
	);
}

/**
 * A cluster by name, read through its organization. Rows of a free-tier round can lack the organization; their id
 * stands alone. `inline` names it within a sentence, its id as a tooltip.
 */
export function ClusterRef({ organizationId, clusterId, inline = false }: {
	organizationId?: string | null;
	clusterId: string;
	inline?: boolean;
}) {
	const organization = useOrganizationNames(organizationId);
	const canOpen = useStaffPermission('cluster:read');
	const cluster = organization?.clusters?.get(clusterId);
	const gone = (label: string) =>
		inline
			? <span className="text-muted-foreground italic" title={clusterId}>{label}</span>
			: <Unavailable label={label} id={clusterId} />;
	if (organization && organization.clusters && !cluster) { return gone('Cluster removed'); }
	if (!organizationId || !cluster) { return <span className="font-mono text-xs whitespace-nowrap">{clusterId}</span>; }
	const name = cluster.name ?? clusterId;
	// Its page sends a visitor away once it is gone or going.
	if (isDeletedCluster({ status: cluster.status ?? undefined, terminatedAt: cluster.terminatedAt ?? undefined })) {
		return gone(`${name} (${cluster.status === 'TERMINATING' ? 'terminating' : 'terminated'})`);
	}
	const label = canOpen && !organization?.deleted
		? (
			<Link
				to="/$organizationId/$clusterId"
				params={{ organizationId, clusterId }}
				className={linkClass}
				title={inline ? clusterId : undefined}
			>
				{name}
			</Link>
		)
		: <span title={inline ? clusterId : undefined}>{name}</span>;
	if (inline) { return label; }
	return (
		<span className="block">
			{label}
			<IdLine id={clusterId} />
		</span>
	);
}

export function useNamedOrganization(organizationId: string | null | undefined) {
	return useOrganizationNames(organizationId);
}

export const useFreshOrganizationNames = (organizationId: string) =>
	useOrganizationNamesQuery(organizationId, { fresh: true });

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
export function ReasonWithExceptions({ reason }: { reason: unknown }) {
	if (typeof reason !== 'string') { return <>{reason == null ? '—' : JSON.stringify(reason)}</>; }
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
