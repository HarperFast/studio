import { InstanceClientConfig, InstanceClientIdConfig } from '@/config/instanceClientConfig';
import { queryOptions } from '@tanstack/react-query';
import type { AxiosRequestConfig } from 'axios';

export interface ConfigurationInfoResponse {
	license_expiration_date: string;
	ram_allocation: number;
	registered: boolean;
	version: string;
	http: {
		port: number | null;
		securePort: number | null;
		cors?: boolean;
		/**
		 * `[null]` in Harper's default config. A plain string is one Harper won't start with, but this operation returns
		 * the config file as it stands, so an edited file can hold one.
		 */
		corsAccessList?: string | (string | null)[];
	};
	operationsApi?: unknown;
	/** harper-pro only. The mode and threshold the firewall falls back to until `set_waf_mode` stores its own. */
	waf?: { enabled?: unknown; mode?: unknown; scoreThreshold?: unknown };
}

/** One instance's whole configuration, read fresh: a save must merge into what the instance holds now. */
export async function readConfiguration({ instanceClient, ...config }: InstanceClientConfig & AxiosRequestConfig) {
	const { data } = await instanceClient.post('/', { operation: 'get_configuration' }, config);
	return data as ConfigurationInfoResponse;
}

export function getConfigurationQueryOptions({ entityId, instanceClient }: InstanceClientIdConfig) {
	return queryOptions({
		queryKey: ['get_configuration', entityId] as const,
		queryFn: () => readConfiguration({ instanceClient }),
	});
}
