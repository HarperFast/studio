import { InstanceClientIdConfig } from '@/config/instanceClientConfig';
import { pollUnlessForbidden, retryUnlessRejected } from '@/react-query/pollUnlessForbidden';
import { repeatReadTimeout } from '@/react-query/repeatReadTimeout';
import { queryOptions } from '@tanstack/react-query';
import type { AxiosRequestConfig } from 'axios';

interface GetSSHKeyFormData extends InstanceClientIdConfig {
	name: string;
}

interface SSHKey {
	name: string;
	key: unknown;
	host?: string;
	hostname?: string;
}

async function getSSHKey({ name, instanceClient }: GetSSHKeyFormData, config?: AxiosRequestConfig) {
	const { data } = await instanceClient.post<SSHKey>('/', {
		operation: 'get_ssh_key',
		name,
	}, config);
	return data;
}

export function getSSHKeyQueryOptions(params: GetSSHKeyFormData) {
	return queryOptions({
		queryKey: [params.entityId, 'get_ssh_key', params.name] as const,
		queryFn: (context) => getSSHKey(params, repeatReadTimeout(context)),
		refetchInterval: pollUnlessForbidden(10_000),
		retry: retryUnlessRejected(),
	});
}
