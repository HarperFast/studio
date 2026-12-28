import { defaultInstanceRoute, defaultInstanceRouteUpOne, isLocalStudio } from '@/config/constants';
import { InstanceClientIdConfig, InstanceTypeConfig } from '@/config/instanceClientConfig';
import { authStore, OverallAppSignIn } from '@/features/auth/store/authStore';
import { instanceMembership } from '@/features/cluster/instanceMembership';
import { Cluster, Instance } from '@/integrations/api/api.patch';
import { UsernameSignInSchema } from '@/integrations/api/instance/auth/signInSchema';
import { useInstanceLoginMutation } from '@/integrations/api/instance/auth/useInstanceLoginMutation';
import { appRedirectTarget } from '@/lib/urls/postSignInRedirect';
import { useNavigate, useRouter, useSearch } from '@tanstack/react-router';
import { useCallback } from 'react';
import { toast } from 'sonner';
import { z } from 'zod';

export function useClusterInstanceSignIn({
	cluster,
	instance,
	instanceParams,
}: {
	cluster: Cluster | undefined;
	instance: Instance | undefined;
	instanceParams: InstanceClientIdConfig & InstanceTypeConfig;
}) {
	const navigate = useNavigate();
	const router = useRouter();
	const { redirect } = useSearch({ strict: false });

	const { mutate: submitInstanceLogin, isPending } = useInstanceLoginMutation();

	const submitForm = useCallback(async (formData: z.infer<typeof UsernameSignInSchema>) => {
		const entity = isLocalStudio ? OverallAppSignIn : instanceParams.entityType === 'instance' ? instance : cluster;
		// The login stores credentials under the route's id, whether or not the cluster lists it.
		if (!entity) {
			return;
		}
		// Recorded with an instance's sign-in, so the cluster's sign-out reaches it when it can't list the instances. Only
		// for an instance the cluster lists: the route's instance id can name any.
		const signIn = {
			clusterId: cluster?.instances?.some((candidate) => candidate.id === instance?.id) ? cluster.id : undefined,
		};
		submitInstanceLogin(
			{
				...formData,
				...instanceParams,
				...signIn,
			},
			{
				onSuccess: async ({ message, user }) => {
					toast.success(message);
					// If we sign in to the cluster, we've authenticated against all of its instances too.
					if (cluster?.instances?.length && !instance) {
						for (const clusterInstance of cluster.instances) {
							if (instanceMembership(cluster, clusterInstance.id) === 'member') {
								authStore.setUserForEntity(clusterInstance, user, { clusterId: cluster.id });
							}
						}
					}
					authStore.setUserForEntity(entity, user, signIn);
					void router.invalidate();
					const target = appRedirectTarget(redirect);
					await (target
						? navigate({ href: target })
						: navigate({ to: isLocalStudio ? defaultInstanceRoute : defaultInstanceRouteUpOne }));
				},
			},
		);
	}, [cluster, instance, instanceParams, navigate, redirect, router, submitInstanceLogin]);

	return {
		isPending,
		submitForm,
	};
}
