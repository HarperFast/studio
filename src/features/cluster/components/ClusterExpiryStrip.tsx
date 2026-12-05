import { describeGrantExpiry, isExpiryWarning, upgradeSearch } from '@/features/clusters/lib/grantExpiry';
import { useOrganizationClusterPermissions } from '@/hooks/usePermissions';
import { Cluster } from '@/integrations/api/api.patch';
import { cn } from '@/lib/cn';
import { Link, useParams, useRouteContext } from '@tanstack/react-router';
import { useMemo } from 'react';

/**
 * The expiry warning, for the surface a customer actually works on.
 *
 * The cluster-settings banner is where the full story lives; a developer building against their
 * cluster may never open those pages before it stops. So this repeats the warning where they are,
 * from the first stage on — as a single line rather than a block, because everything here sits
 * above something they came to do.
 *
 * Renders nothing for a cluster with no grant, which is every self-hosted one.
 */
export function ClusterExpiryStrip() {
	const { organizationId, clusterId } = useParams({ strict: false }) as {
		organizationId?: string;
		clusterId?: string;
	};
	const { cluster } = useRouteContext({ strict: false }) as { cluster?: Cluster };
	// Same gate as the banner: without it a read-only viewer follows this link into "You do not have
	// permission to update clusters in this org."
	const { update } = useOrganizationClusterPermissions(organizationId, clusterId);
	const expiry = useMemo(() => (cluster ? describeGrantExpiry(cluster) : null), [cluster]);

	if (!isExpiryWarning(expiry) || !expiry || !cluster || !organizationId || !clusterId) { return null; }

	return (
		<div
			role="status"
			className={cn(
				'flex flex-wrap items-center justify-center gap-x-2 gap-y-1 border-b border-current/15 px-4 py-2 text-center text-sm md:px-12',
				expiry.severity === 'critical'
					? 'bg-red-50 text-destructive dark:bg-red-950/30'
					: 'bg-amber-50 text-amber-800 dark:bg-amber-950/30 dark:text-amber-400',
			)}
		>
			<span className="font-medium">{expiry.title}</span>
			{expiry.offerUpgrade && update && (
				<Link
					to={`/${organizationId}/${clusterId}/edit`}
					search={upgradeSearch(cluster)}
					className="rounded-sm font-medium underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
				>
					{expiry.upgradeLabel ?? 'Choose a plan'}
				</Link>
			)}
		</div>
	);
}
