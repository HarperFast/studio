import { InstanceClientIdConfig } from '@/config/instanceClientConfig';
import { queryOptions } from '@tanstack/react-query';

interface ConfigurationInfoResponse {
	license_expiration_date: string;
	ram_allocation: number;
	registered: boolean;
	version: string;
	http: {
		port: number | null;
		securePort: number | null;
		cors: boolean;
		corsAccessList: string[];
	};
	/** harper-pro only. The mode and threshold the firewall falls back to until `set_waf_mode` stores its own. */
	waf?: { enabled?: unknown; mode?: unknown; scoreThreshold?: unknown };
	analytics?: { aggregatePeriod?: unknown } | null;
}

/**
 * What `analytics.aggregatePeriod` holds while it keeps Harper from recording analytics, or `undefined` when this
 * configuration records them or doesn't say. Harper records only for a period above 0: below 0 or unset it takes no
 * measurements (harper v5.4.6 `resources/analytics/write.ts:52`), and at 0 it never stores them (`:1448`). A
 * configuration without the `analytics` section gets one at the next start, set to 60 (`config/configUtils.ts:1075`).
 */
export function readAnalyticsOff(
	{ analytics }: Pick<ConfigurationInfoResponse, 'analytics'>,
): { aggregatePeriod: number | undefined } | undefined {
	if (typeof analytics !== 'object' || analytics === null) {
		return undefined;
	}
	if (analytics.aggregatePeriod === undefined || analytics.aggregatePeriod === null) {
		return { aggregatePeriod: undefined };
	}
	// Harper does arithmetic on the value, so a quoted "-1" works like the number.
	const period = Number(analytics.aggregatePeriod);
	return period <= 0 ? { aggregatePeriod: period } : undefined;
}

export function getConfigurationQueryOptions({ entityId, instanceClient }: InstanceClientIdConfig) {
	return queryOptions({
		queryKey: ['get_configuration', entityId] as const,
		queryFn: async () => {
			const { data } = await instanceClient.post('/', {
				operation: 'get_configuration',
			});
			return data as ConfigurationInfoResponse;
		},
	});
}
