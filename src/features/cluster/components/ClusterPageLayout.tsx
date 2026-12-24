import { SectionRail } from '@/components/SectionRail';
import type { SubNavItem } from '@/components/SubNavRail';
import { isDeletedCluster } from '@/config/clusterStatuses';
import { ClusterExpiryBanner } from '@/features/cluster/components/ClusterExpiryBanner';
import { ClusterWorkflowNotice } from '@/features/cluster/components/ClusterWorkflowNotice';
import { getClusterInfoQueryOptions } from '@/features/cluster/queries/getClusterInfoQuery';
import { RestartingNotice } from '@/features/restart/RestartingNotice';
import { useUpgradesAvailable } from '@/features/upgrades/hooks';
import { useOrganizationClusterPermissions } from '@/hooks/usePermissions';
import { clusterIsSelfManaged } from '@/integrations/api/clusterIsSelfManaged';
import { useQuery } from '@tanstack/react-query';
import { useLocation, useParams } from '@tanstack/react-router';
import {
	ChartColumnIncreasing,
	GaugeIcon,
	GlobeIcon,
	HistoryIcon,
	LayoutDashboardIcon,
	Link2Icon,
	LockIcon,
	ServerIcon,
	TagIcon,
} from 'lucide-react';
import { ReactNode } from 'react';

/**
 * Shared shell for the cluster-scoped pages (overview/home, instances, scaling, domains, record locks). Renders the
 * same responsive sub-nav rail as the org page so those sections persist across them. The in-cluster
 * studio (apps, databases, …) keeps its own top nav — this rail is the cluster-settings level. Items
 * are gated by cluster permissions (scaling/domains/record locks require manage; domains and record locks also hide
 * for self-managed).
 * A terminated cluster keeps only Overview and, when managed, Usage (see DESIGN.md).
 */
export function ClusterPageLayout({ children }: { children: ReactNode }) {
	const { organizationId, clusterId } = useParams({ strict: false }) as {
		organizationId?: string;
		clusterId?: string;
	};
	const { view, update } = useOrganizationClusterPermissions(organizationId, clusterId);
	const { data: cluster } = useQuery(getClusterInfoQueryOptions(clusterId, false));
	const selfManaged = cluster ? clusterIsSelfManaged(cluster) : false;
	const live = !isDeletedCluster(cluster);
	// Central manager upgrades only the clusters it hosts, so these follow Version: live and not self-hosted.
	const upgradesOn = useUpgradesAvailable(organizationId) && live && !selfManaged;
	const base = `/${organizationId}/${clusterId}`;
	// Exact: /edit is the plan page the banner's button opens; /edit/version is not.
	const onPlanPage = useLocation({ select: (location) => location.pathname === `${base}/edit` });

	const items = [
		{ to: base, label: 'Overview', icon: LayoutDashboardIcon, exact: true },
		// Usage is a read-only monitoring view (like Overview), so it sits with it at the top. Managed
		// clusters only — self-hosted clusters run under their own license, not a Fabric plan.
		view && !selfManaged && { to: `${base}/usage`, label: 'Usage', icon: ChartColumnIncreasing },
		// Scaling and Version open the cluster editor (matching the card's "Edit Scaling" / "Edit
		// Version"), not the /scaling update-progress screen. Both are exact so /edit/version doesn't
		// also light up Scaling (/edit). Self-hosted clusters don't scale from here — their editor
		// only holds registration details, so the item reads "Configuration" instead.
		update && live && {
			to: `${base}/edit`,
			label: selfManaged ? 'Configuration' : 'Scaling',
			icon: GaugeIcon,
			exact: true,
		},
		update && live && !selfManaged && { to: `${base}/edit/version`, label: 'Version', icon: TagIcon, exact: true },
		view && upgradesOn && { to: `${base}/upgrades`, label: 'Upgrade History', icon: HistoryIcon },
		update && live && !selfManaged && { to: `${base}/domains`, label: 'Domains', icon: GlobeIcon },
		update && live && !selfManaged && { to: `${base}/record-locks`, label: 'Record Locks', icon: LockIcon },
		update && upgradesOn && { to: `${base}/stage-link`, label: 'Stage Link', icon: Link2Icon },
		view && live && { to: `${base}/instances`, label: 'Instances', icon: ServerIcon },
	].filter(Boolean) as SubNavItem[];

	return (
		<div className="relative mt-32 px-4 pt-4 md:px-12 min-h-[calc(100vh-(--spacing(32))-var(--notification-banner-height))]">
			<ClusterExpiryBanner cluster={cluster} canUpdate={!!update} onPlanPage={onPlanPage} />
			<div className="md:grid gap-6 md:grid-cols-12">
				<aside className="section-rail-aside md:col-span-3 lg:col-span-2 mb-4 md:mb-0">
					<SectionRail items={items} ariaLabel="Cluster sections" />
				</aside>
				<section className="md:col-span-9 lg:col-span-10 min-w-0">
					<RestartingNotice entityId={clusterId} clusterId={clusterId} noun="cluster" className="mb-4" />
					{cluster && live && (
						<ClusterWorkflowNotice clusterId={clusterId} workflowId={cluster.workflowId} className="mb-4" />
					)}
					{children}
				</section>
			</div>
		</div>
	);
}
