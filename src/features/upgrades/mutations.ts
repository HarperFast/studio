import { apiClient } from '@/config/apiClient';

export async function moveCycleDate(cycleId: string, field: 'stageAt' | 'productionAt', to: string): Promise<void> {
	await apiClient.patch(`/UpgradeCycle/${encodeURIComponent(cycleId)}` as '/UpgradeCycle/{id}', { [field]: to });
}

export async function setConservativeHold(organizationId: string, hold: boolean): Promise<void> {
	await apiClient.patch(
		`/UpgradeSchedule/${encodeURIComponent(organizationId)}` as '/UpgradeSchedule/{organizationId}',
		{ hold },
	);
}

/**
 * Points this cluster at the production cluster it upgrades before, or clears the link with null. Central manager
 * takes `upgradeBeforeClusterId` only on its own, and answers with part of the cluster, so the caller refetches.
 */
export async function setStageLink(clusterId: string, productionClusterId: string | null): Promise<void> {
	await apiClient.put(`/Cluster/${encodeURIComponent(clusterId)}` as '/Cluster/{id}', {
		upgradeBeforeClusterId: productionClusterId,
	});
}
