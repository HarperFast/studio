import { ErrorComponent } from '@/components/ErrorComponent';
import { Loading } from '@/components/Loading';
import { Button } from '@/components/ui/button';
import { useEntityRestURL } from '@/config/useEntityRestURL';
import { useInstanceClientIdParams } from '@/config/useInstanceClient';
import { getClusterInfoQueryOptions } from '@/features/cluster/queries/getClusterInfoQuery';
import { ApiExplorer } from '@/features/instance/apis/explorer/ApiExplorer';
import { OpenApiSpec } from '@/features/instance/apis/explorer/types';
import { describeCorsRefusal, enableCorsOn, HeldConfiguration } from '@/features/instance/apis/studioCors';
import { oldestVersion, runningVersion } from '@/features/instance/config/overview/studioAccessWarning';
import { clusterRestartTargets } from '@/hooks/getClusterRestartTargets';
import { useRollingConfigUpdate } from '@/hooks/useRollingConfigUpdate';
import {
	createInstanceAuthenticationTokens,
	mintOperationTokenWithCredentials,
} from '@/integrations/api/instance/auth/createInstanceAuthenticationTokens';
import { getConfigurationQueryOptions, readConfiguration } from '@/integrations/api/instance/status/getConfiguration';
import { getOpenAPIQueryOptions } from '@/integrations/api/instance/status/getOpenAPI';
import { getRegistrationInfoQueryOptions } from '@/integrations/api/instance/status/getRegistrationInfo';
import { wasAReleasedBeforeB } from '@/lib/string/wasAReleasedBeforeB';
import { isDirectOperationsUrl } from '@/lib/urls/isDirectOperationsUrl';
import { type Query, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { Plus } from 'lucide-react';
import { useCallback, useMemo } from 'react';

export function APIDocs() {
	const { instanceId, clusterId }: { instanceId?: string; clusterId?: string } = useParams({ strict: false });
	const operationsParams = useInstanceClientIdParams();
	const queryClient = useQueryClient();
	const {
		data: configurationInfo,
		isLoading: isLoadingConfiguration,
	} = useQuery(getConfigurationQueryOptions(operationsParams));
	const { data: registrationInfo, isLoading: isLoadingRegistration } = useQuery(
		getRegistrationInfoQueryOptions(operationsParams),
	);
	const clusterQuery = getClusterInfoQueryOptions(!instanceId && clusterId);
	const { data: cluster } = useQuery(clusterQuery);
	const members = useMemo(() => clusterRestartTargets(cluster).map(({ instance }) => instance), [cluster]);
	const memberConfigurations = useQueries({
		queries: members.map(instance => ({
			// Under the cluster's id, so that its save refreshes it and its sign-out drops it.
			queryKey: ['get_configuration', clusterId, instance.id],
			queryFn: async ({ signal }: { signal: AbortSignal }) => {
				// A client keeps the password it was made with, and another tab may have signed out since.
				const [{ instanceClient }] = clusterRestartTargets(cluster && { ...cluster, instances: [instance] });
				const { http, operationsApi } = await readConfiguration({ instanceClient, signal, skipGatewayRetry: true });
				// Not the rest, which can hold provider keys.
				return { http, operationsApi };
			},
			// Signing in with a cluster's own password gives no access to its members one by one.
			retry: false,
			meta: { quietErrors: true },
		})),
	});
	const baseURL = useEntityRestURL();
	const {
		data: spec,
		isLoading: isLoadingDocs,
		error,
	} = useQuery(getOpenAPIQueryOptions(operationsParams));

	// The credential (username/password) log-in mints directly against the operations client's own
	// base URL — the address Studio already talks to this instance on. When that address is the Fabric
	// Connect proxy path, it fails the direct check and the credential fallback is withheld so typed
	// credentials never reach central manager; session mint (below) still works there.
	const operationsBaseURL = operationsParams.instanceClient.defaults.baseURL;
	const onSessionMint = useCallback(
		async () =>
			(await createInstanceAuthenticationTokens({ instanceClient: operationsParams.instanceClient })).operationToken,
		[operationsParams.instanceClient],
	);
	const onCredentialMint = useMemo(
		() =>
			isDirectOperationsUrl(operationsBaseURL)
				? (credentials: { username: string; password: string }) =>
					mintOperationTokenWithCredentials({ operationsUrl: operationsBaseURL, ...credentials })
				: null,
		[operationsBaseURL],
	);
	// The explorer builds its own server list from `baseURL` (Studio's computed REST URL) plus the
	// spec's declared servers, and lets the user pick — so we no longer mutate the spec's servers as
	// the previous Swagger integration did.
	const { origin } = window.location;
	const version = oldestVersion(registrationInfo?.version, cluster?.instances);
	const answers: HeldConfiguration[] = members.flatMap((instance, i) => {
		// A failed read keeps the last answer as its data.
		const { data: configuration, isSuccess } = memberConfigurations[i];
		return isSuccess ? [{ configuration, version: runningVersion(instance) }] : [];
	});
	// One of its members gave the cluster's own answer, which one isn't known, so it stands in for any that can't be read.
	// `isError` would be off while a member that has never answered is asked again.
	const someUnread = memberConfigurations.some(({ isFetched, isSuccess }) => isFetched && !isSuccess);
	if (configurationInfo && (members.length === 0 || someUnread)) {
		answers.push({ configuration: configurationInfo, version });
	}
	const corsRefusal = describeCorsRefusal(answers, clusterId && !instanceId ? 'cluster' : 'instance', origin, version);

	const { onConfigUpdate, isPending: isSettingConfiguration } = useRollingConfigUpdate();
	const enableCORS = async () => {
		await onConfigUpdate((configuration, instance) =>
			enableCorsOn(
				{ configuration, version: instance ? runningVersion(instance) : version },
				origin,
				corsRefusal?.limits ?? [],
			)
		);
		// The save's own refresh waits for a first read still on its way, which can hold what was there before the save.
		const neverAnswered = {
			queryKey: ['get_configuration', operationsParams.entityId],
			predicate: ({ state }: Query) => state.data === undefined,
		};
		await queryClient.cancelQueries(neverAnswered);
		void queryClient.invalidateQueries(neverAnswered);
		// The save looks the cluster up again, so it can reach a member that has started since the page did.
		void queryClient.invalidateQueries({ queryKey: clusterQuery.queryKey, exact: true });
	};

	if (isLoadingConfiguration || isLoadingRegistration || isLoadingDocs) {
		return <Loading centered={true} text="Looking up your instance configuration, one moment." />;
	}

	if (error) {
		let message: string;
		if (registrationInfo?.version && !wasAReleasedBeforeB('4.7.0-beta.7', registrationInfo?.version)) {
			message =
				`API Docs are only available starting in version '4.7.0-beta.7' of Harper, please update your version ${registrationInfo.version}!`;
		} else {
			message =
				`We weren't able to look up your docs. Please check the Network tab of your developer tools to see why the docs were not accessible to Studio.`;
		}

		return (
			<ErrorComponent
				title="API Docs Unavailable"
				error={{ message }}
				showReturnToHome={false}
			/>
		);
	}

	return (
		// On lg, a fixed-height app-shell: the container fills from below the layout chrome
		// (`--spacing(32)` = the layout's `mt-32`) to the viewport bottom, so the explorer's sidebar
		// and detail scroll internally and the sidebar reaches the bottom exactly. On smaller screens
		// it's a normal block that the page scrolls.
		<div className="flex flex-col px-4 pt-6 pb-12 md:px-8 lg:h-[calc(100vh-(--spacing(32))-var(--notification-banner-height))] lg:pb-0">
			{corsRefusal && (
				<ErrorComponent
					title={corsRefusal.title}
					className="mt-0 mb-6 shrink-0 border-yellow text-amber-800 dark:text-yellow"
					error={{ message: corsRefusal.message }}
					showReturnToHome={false}
				>
					<Button
						type="button"
						disabled={isSettingConfiguration}
						variant="warning"
						onClick={enableCORS}
					>
						<Plus />
						{isSettingConfiguration ? 'Enabling CORS...' : `Enable CORS for ${origin}`}
					</Button>
				</ErrorComponent>
			)}
			{
				/* Key by entity so switching instances remounts the explorer — no draft request body or
			    response from one instance can carry over to (or be sent against) another. */
			}
			<ApiExplorer
				key={operationsParams.entityId}
				spec={spec as OpenApiSpec | undefined}
				baseURL={baseURL}
				entityId={operationsParams.entityId}
				onSessionMint={onSessionMint}
				onCredentialMint={onCredentialMint}
			/>
		</div>
	);
}
