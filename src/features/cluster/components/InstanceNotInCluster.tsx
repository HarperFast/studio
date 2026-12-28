import { Button } from '@/components/ui/button';
import { Cluster } from '@/integrations/api/api.patch';
import { buildAbsoluteLinkToPage } from '@/lib/urls/buildAbsoluteLinkToPage';
import { Link } from '@tanstack/react-router';
import { ServerOff } from 'lucide-react';

export function InstanceNotInCluster({ cluster, instanceId }: { cluster: Cluster; instanceId: string }) {
	const removed = cluster.instances?.find((instance) => instance.id === instanceId);
	const clusterName = <span className="font-semibold">{cluster.name}</span>;
	return (
		<div className="text-center py-12">
			<ServerOff className="size-12 text-muted-foreground mx-auto mb-4" />
			<h1 className="text-xl font-medium mb-2 text-foreground">
				{removed ? 'Instance Removed' : 'Instance Not Found'}
			</h1>
			<p className="text-sm text-muted-foreground max-w-md mx-auto mb-6">
				{removed
					? (
						<>
							<span className="font-semibold">{removed.name || removed.id}</span> is no longer part of {clusterName}.
						</>
					)
					: <>{clusterName} has no instance with this ID. It may have been removed, or the link may be wrong.</>}
			</p>
			<Button asChild variant="outline">
				<Link
					to={buildAbsoluteLinkToPage({ organizationId: cluster.organizationId, clusterId: cluster.id }, 'instances')}
				>
					View Instances
				</Link>
			</Button>
		</div>
	);
}
