import { HostnamePreview } from '@/components/HostnamePreview';
import { useId } from 'react';

export function ClusterHostName({ creating, hostName }: { creating: boolean; hostName: string | undefined }) {
	const labelId = useId();
	if (!creating && !hostName) {
		return null;
	}
	return (
		<div className="col-span-3 grid min-w-0 gap-2 md:col-span-6">
			<p id={labelId} className="pb-1 text-sm leading-none font-medium">Host Name</p>
			{hostName
				? (
					<HostnamePreview
						className="h-9 gap-2 rounded-md border-input bg-muted/50 px-3 py-0 shadow-none"
						hostname={hostName}
						testId="cluster-hostname"
						labelledBy={labelId}
					/>
				)
				: <p className="text-sm text-muted-foreground">Assigned when the cluster is created.</p>}
		</div>
	);
}
