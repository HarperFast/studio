import { InstanceClientIdConfig, InstanceTypeConfig } from '@/config/instanceClientConfig';
import { queryOptions } from '@tanstack/react-query';
import type { AxiosInstance, AxiosRequestConfig } from 'axios';
import { readAnsweringNodeName } from './getAnsweringNodeName';

interface SystemInformationResponse {
	system: {
		platform: 'darwin' | 'linux' | string;
		distro: 'macOS' | 'Debian GNU/Linux' | string;
		release: string;
		codename: string;
		kernel: string;
		arch: 'arm64' | 'x64' | string;
		hostname: string;
		fqdn: string;
		node_version: string;
		npm_version: string;
	};
	cpu: {
		manufacturer: 'Apple' | 'AMD' | string;
		brand: 'M4' | string;
		vendor: 'Apple' | 'AMD' | string;
		speed: number;
		speedMin: number;
		speedMax: number;
		cores: number;
		physicalCores: number;
		performanceCores: number;
		efficiencyCores: number;
		processors: number;
		flags: string;
		virtualization: boolean;
		cpu_speed: {
			min: number;
			max: number;
			avg: number;
			cores: number[];
		};
		current_load: {
			avgLoad: number;
			currentLoad: number;
			currentLoadUser: number;
			currentLoadSystem: number;
			currentLoadNice: number;
			currentLoadIdle: number;
			currentLoadIrq: number;
			currentLoadSteal: number;
			currentLoadGuest: number;
			rawCurrentLoad: number;
			rawCurrentLoadUser: number;
			rawCurrentLoadSystem: number;
			rawCurrentLoadNice: number;
			rawCurrentLoadIdle: number;
			rawCurrentLoadIrq: number;
			rawCurrentLoadSteal: number;
			rawCurrentLoadGuest: number;
			cpus: Array<{
				load: number;
				loadUser: number;
				loadSystem: number;
				loadNice: number;
				loadIdle: number;
				loadIrq: number;
				loadSteal: number;
				loadGuest: number;
				rawLoadSteal: number;
				rawLoadGuest: number;
			}>;
		};
	};
	memory: {
		total: number;
		free: number;
		used: number;
		active: number;
		available: number;
		reclaimable: number;
		swaptotal: number;
		swapused: number;
		swapfree: number;
		writeback: unknown;
		dirty: unknown;
		rss: number;
		heapTotal: number;
		heapUsed: number;
		external: number;
		arrayBuffers: number;
	};
	disk: Record<string, unknown>;
	network: {
		default_interface: unknown;
		latency: Record<string, unknown>;
		interfaces: Array<Record<string, unknown>>;
		stats: Array<Record<string, unknown>>;
		connections: Array<Record<string, unknown>>;
	};

	[key: string]: unknown;
}

/** Harper gathers and answers only the attributes listed (harper v5.4.6 `utility/environment/systemInformation.ts:718`). */
async function readSystemInformation<Attribute extends 'network' | 'disk' | 'cpu' | 'memory' | 'system'>(
	instanceClient: AxiosInstance,
	attributes: Attribute[],
	config?: AxiosRequestConfig,
) {
	const { data } = await instanceClient.post<Pick<SystemInformationResponse, Attribute>>('/', {
		operation: 'system_information',
		attributes,
	}, config);
	return data;
}

export function getSystemInformationQueryOptions({ entityId, instanceClient }: InstanceClientIdConfig) {
	return queryOptions({
		queryKey: ['system_information', entityId] as const,
		queryFn: () => readSystemInformation(instanceClient, ['network', 'disk', 'cpu', 'memory', 'system']),
	});
}

interface NodeVersionReading {
	nodeVersion: string;
	/** `null` on an instance's page, which is about one node, and when a cluster's node can't be told. */
	nodeName: string | null;
}

/**
 * The Node.js version an instance runs on, or `null` when Harper couldn't tell. For a super user only: Harper refuses
 * `system_information` to anyone else (harper v5.4.6 `utility/operation_authorization.ts:264`).
 *
 * - It is what `node -v` prints on Harper's PATH (`utility/environment/systemInformation.ts:424`). A Fabric image has
 *   one Node.js, so that is Harper's own; a self-managed server can have several.
 * - The answer also describes the host, so only the version is kept.
 * - Cached for the session, per Harper version: an upgrade can bring another Node.js, and no event tells Studio of one.
 *   It is read again after `invalidateEntityQueries`, such as a restart, and a failed read when Overview opens again.
 */
export function getNodeVersionQueryOptions(
	{ entityId, entityType, instanceClient }: InstanceClientIdConfig & InstanceTypeConfig,
	harperVersion: string | undefined,
) {
	return queryOptions({
		queryKey: ['system_information', entityId, 'node_version', harperVersion] as const,
		staleTime: Infinity,
		gcTime: Infinity,
		retry: false,
		refetchOnWindowFocus: false,
		refetchOnReconnect: false,
		meta: { quietErrors: true },
		queryFn: async (): Promise<NodeVersionReading | null> => {
			const [{ system }, nodeName] = await Promise.all([
				readSystemInformation(instanceClient, ['system'], { skipGatewayRetry: true }),
				// The row waits for its label, so a slow or failing one gives up early.
				entityType === 'cluster'
					? readAnsweringNodeName(instanceClient, { skipGatewayRetry: true, timeout: 5_000 })
					: null,
			]);
			const nodeVersion: unknown = system?.node_version;
			return typeof nodeVersion === 'string' && nodeVersion ? { nodeVersion, nodeName } : null;
		},
	});
}
