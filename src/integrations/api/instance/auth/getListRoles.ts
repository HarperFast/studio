import { InstanceClientConfig, InstanceClientIdConfig } from '@/config/instanceClientConfig';
import { LocalRole } from '@/integrations/api/api.patch';
import { pollUnlessForbidden, retryUnlessRejected } from '@/react-query/pollUnlessForbidden';
import { repeatReadTimeout } from '@/react-query/repeatReadTimeout';
import { queryOptions } from '@tanstack/react-query';
import type { AxiosRequestConfig } from 'axios';

export function getListRolesQueryOptions({ entityId, instanceClient }: InstanceClientIdConfig) {
	return queryOptions({
		queryKey: [entityId, 'list_roles'] as const,
		queryFn: (context) => getListRoles({ instanceClient }, repeatReadTimeout(context)),
		// Superuser-only like `list_users` above — the same 403-forever shape.
		refetchInterval: pollUnlessForbidden(10_000),
		retry: retryUnlessRejected(),
	});
}

async function getListRoles({ instanceClient }: InstanceClientConfig, config?: AxiosRequestConfig) {
	const { data } = await instanceClient.post('/', {
		operation: 'list_roles',
	}, config);
	return data as LocalRole[];
}
