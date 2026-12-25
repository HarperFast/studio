import { InstanceClientIdConfig } from '@/config/instanceClientConfig';
import { REPEAT_READ_TIMEOUT_MS } from '@/react-query/repeatReadTimeout';
import { queryOptions } from '@tanstack/react-query';

export function getInstanceHealthQueryOptions({
	entityId,
	instanceClient,
}: InstanceClientIdConfig) {
	return queryOptions({
		queryKey: ['health', entityId] as const,
		queryFn: async () => {
			try {
				// The first check too: the sign-in form doesn't wait for it, and only gains a hint when it fails.
				await instanceClient.get('/health', { timeout: REPEAT_READ_TIMEOUT_MS });
				return true;
			} catch {
				return false;
			}
		},
		retry: 2,
		refetchInterval: 5000,
	});
}
