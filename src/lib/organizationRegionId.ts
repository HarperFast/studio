const ORGANIZATION_REGION_ID_PREFIX = 'oreg-';

export function isOrganizationRegionId(regionId: string | undefined | null): boolean {
	return typeof regionId === 'string' && regionId.startsWith(ORGANIZATION_REGION_ID_PREFIX);
}
