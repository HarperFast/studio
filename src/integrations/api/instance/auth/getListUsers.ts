import { InstanceClientConfig, InstanceClientIdConfig } from '@/config/instanceClientConfig';
import { LocalUser } from '@/integrations/api/api.patch';
import { pollUnlessForbidden, retryUnlessRejected } from '@/react-query/pollUnlessForbidden';
import { repeatReadTimeout } from '@/react-query/repeatReadTimeout';
import { queryOptions } from '@tanstack/react-query';
import type { AxiosRequestConfig } from 'axios';

export function getListUsersQueryOptions({ entityId, instanceClient }: InstanceClientIdConfig) {
	return queryOptions({
		queryKey: [entityId, 'list_users'] as const,
		queryFn: (context) => getListUsers({ instanceClient }, repeatReadTimeout(context)),
		// `list_users` is a superuser-only operation, so a read-only member sitting on
		// the Users tab 403s on every tick — stop rather than poll it forever.
		refetchInterval: pollUnlessForbidden(10_000),
		retry: retryUnlessRejected(),
	});
}

export async function getListUsers({ instanceClient }: InstanceClientConfig, config?: AxiosRequestConfig) {
	const { data } = await instanceClient.post('/', {
		operation: 'list_users',
	}, config);
	return data as LocalUser[];
}
