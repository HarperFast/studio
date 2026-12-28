import { Badge } from '@/components/ui/badge';
import { UtcTime } from '@/components/UtcTime';
import {
	describeUpgradeStatus,
	describeVersions,
	describeWhen,
	UPGRADE_STATUS_VARIANT,
} from '@/features/upgrades/format';
import type { ClusterUpgrade } from '@/features/upgrades/types';

/** The cells a cluster's upgrade row shares between the Upgrades page and Upgrade History. */
export function VersionCell({ upgrade }: { upgrade: Pick<ClusterUpgrade, 'status' | 'fromVersion' | 'toVersion'> }) {
	const { main, detail } = describeVersions(upgrade);
	return (
		<>
			<span>{main}</span>
			{detail && <span className="block text-xs text-muted-foreground">{detail}</span>}
		</>
	);
}

/** The outcome as a badge, with central manager's reason for a row that failed, waits or was left out. */
export function StatusCell({ upgrade }: { upgrade: Pick<ClusterUpgrade, 'status' | 'reason'> }) {
	return (
		<>
			<Badge variant={UPGRADE_STATUS_VARIANT[upgrade.status] ?? 'outline'}>
				{describeUpgradeStatus(upgrade.status)}
			</Badge>
			{upgrade.reason && <p className="mt-1 text-xs text-muted-foreground">{upgrade.reason}</p>}
		</>
	);
}

export function WhenCell(
	{ upgrade }: { upgrade: Pick<ClusterUpgrade, 'status' | 'scheduledAt' | 'startedAt' | 'finishedAt'> },
) {
	const { label, at } = describeWhen(upgrade);
	return (
		<>
			<span className="block text-xs text-muted-foreground">{label}</span>
			<UtcTime value={at} compact />
		</>
	);
}
