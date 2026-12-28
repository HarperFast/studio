import { Breadcrumbs } from '@/components/Breadcrumbs';
import { Button } from '@/components/ui/button';
import { Form } from '@/components/ui/form/Form';
import { FormControl } from '@/components/ui/form/FormControl';
import { FormField } from '@/components/ui/form/FormField';
import { FormItem } from '@/components/ui/form/FormItem';
import { FormLabel } from '@/components/ui/form/FormLabel';
import { FormMessage } from '@/components/ui/form/FormMessage';
import { Input } from '@/components/ui/input';
import { activeClusterStatuses, isDeletedCluster } from '@/config/clusterStatuses';
import { isLocalStudio } from '@/config/constants';
import { calculateCreateClusterDeepLink } from '@/config/deepLinks';
import { useInstanceClientIdParams } from '@/config/useInstanceClient';
import { useClusterInstanceSignIn } from '@/features/auth/hooks/useClusterInstanceSignIn';
import { authStore } from '@/features/auth/store/authStore';
import { allClusterInstancesRunning } from '@/features/cluster/allInstancesRunning';
import { ClusterTerminated } from '@/features/cluster/components/ClusterTerminated';
import { InstanceNotInCluster } from '@/features/cluster/components/InstanceNotInCluster';
import { instanceMembership } from '@/features/cluster/instanceMembership';
import { getClusterInfoQueryOptions } from '@/features/cluster/queries/getClusterInfoQuery';
import { useStaffPermission } from '@/hooks/useAuth';
import { useContainerOpsPermission, useOrganizationClusterInstancePermissions } from '@/hooks/usePermissions';
import { Cluster } from '@/integrations/api/api.patch';
import { clusterIsSelfManaged } from '@/integrations/api/clusterIsSelfManaged';
import { UsernameSignInSchema } from '@/integrations/api/instance/auth/signInSchema';
import { getInstanceHealthQueryOptions } from '@/integrations/api/instance/status/getInstanceHealth';
import { buildAbsoluteLinkToPage } from '@/lib/urls/buildAbsoluteLinkToPage';
import { CrossLocalhostIssueType, detectCrossLocalhostUrls } from '@/lib/urls/detectCrossLocalhostUrls';
import { getOperationsUrlForCluster } from '@/lib/urls/getOperationsUrlForCluster';
import { getOperationsUrlForInstance } from '@/lib/urls/getOperationsUrlForInstance';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery } from '@tanstack/react-query';
import { Link, Navigate, useParams } from '@tanstack/react-router';
import { cx } from 'class-variance-authority';
import { useEffect, useMemo } from 'react';
import { useForm } from 'react-hook-form';

export function ClusterInstanceSignIn() {
	const { clusterId, instanceId }: { instanceId?: string; clusterId?: string } = useParams({ strict: false });
	const { data: cluster } = useQuery(
		getClusterInfoQueryOptions(clusterId, true),
	);

	const membership = instanceId ? instanceMembership(cluster, instanceId) : undefined;
	const instance = membership === 'member' ? cluster?.instances?.find(i => i.id === instanceId) : undefined;
	// Never the cluster in place of an instance it doesn't list: this page signs its entity out.
	const entity = instanceId ? instance : cluster;
	const isActive = useMemo(() => cluster?.status && activeClusterStatuses.includes(cluster.status), [cluster?.status]);
	const isTerminated = isDeletedCluster(cluster);

	const properNoun = isLocalStudio ? 'Local' : instanceId ? 'Instance' : 'Cluster';
	const commonNoun = isLocalStudio ? 'instance' : instanceId ? 'instance' : 'cluster';

	const operationsUrl = useMemo(() => {
		if (!entity) {
			return null;
		}
		const url = instance ? getOperationsUrlForInstance(instance) : getOperationsUrlForCluster(cluster);
		// Clear the Fabric Connect flag synchronously here (before the instance client is built below)
		// so the sign-in / health requests go directly to the instance rather than through the proxy.
		// This is idempotent, so it's safe to re-run on every render (e.g. the 10s cluster poll). Without
		// a URL there is no direct request to make, so the flag is left alone.
		if (url) {
			authStore.flagForFabricConnect(entity.id, false);
		}
		return url;
	}, [cluster, entity, instance]);

	// Drop any existing connected user ONCE on entering the sign-in form (keyed on the stable entity id,
	// not the poll-refreshed cluster object) so an abandoned sign-in isn't mislabeled as "Direct Connect"
	// (HarperFast/studio#1333) — without wiping a user that a successful sign-in sets on a later poll tick.
	const signInEntityId = entity?.id;
	useEffect(() => {
		if (entity) {
			authStore.setUserForEntity(entity, null);
		}
		// Intentionally keyed on the stable id, not the entity object (which changes on every poll).
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [signInEntityId]);

	const instanceParams = useInstanceClientIdParams({ operationsUrl });
	const warnAboutLocalDeviceAccess = useMemo(
		() => operationsUrl?.includes('localhost') || operationsUrl?.includes('127.0.0.1'),
		[operationsUrl],
	);
	const warnAboutLoginCookieIssues = useMemo(
		() => detectCrossLocalhostUrls(navigator.userAgent, location.hostname, operationsUrl),
		[operationsUrl],
	);
	const hasNoAddress = !!entity && !operationsUrl;
	// Without its own URL the client would fall back to a stored sign-in URL or this page's origin. Local Studio has no
	// cluster, and its fallback is the instance.
	const knowsWhereToSignIn = isLocalStudio || !!operationsUrl;
	const { data: healthy } = useQuery({
		...getInstanceHealthQueryOptions(instanceParams),
		enabled: !isTerminated && knowsWhereToSignIn,
	});

	const methods = useForm({
		resolver: zodResolver(UsernameSignInSchema),
		defaultValues: {
			username: '',
			password: '',
		},
	});
	const { control, handleSubmit } = methods;

	const { submitForm, isPending } = useClusterInstanceSignIn({
		cluster,
		instance,
		instanceParams,
	});

	if (cluster && isTerminated) {
		return (
			<div className="flex flex-col items-center mt-24">
				<ClusterTerminated cluster={cluster} />
			</div>
		);
	}

	// Setup is only ready once the cluster is active AND every instance is running — on an initial
	// deploy the cluster can report RUNNING while instances are still cloning (FinishSetup enforces
	// the same gate).
	if (cluster?.resetPassword) {
		const readyForSetup = isActive && allClusterInstancesRunning(cluster);
		return (
			<Navigate
				to={`/${cluster.organizationId}/${cluster.id}/${readyForSetup ? 'finish-setup' : 'starting-up'}`}
				replace={true}
			/>
		);
	}

	if (cluster && (hasNoAddress || membership === 'unknown')) {
		return (
			<Navigate
				to={buildAbsoluteLinkToPage({ organizationId: cluster.organizationId, clusterId: cluster.id }, 'instances')}
				replace={true}
			/>
		);
	}

	if (cluster && instanceId && membership === 'gone') {
		return (
			<div className="flex flex-col items-center mt-24">
				<InstanceNotInCluster cluster={cluster} instanceId={instanceId} />
			</div>
		);
	}

	return (
		<>
			{!isLocalStudio && (
				<nav
					aria-label="Breadcrumb"
					className="studio-subnav fixed top-20 w-full h-12 z-39 px-4 md:px-12 bg-violet-50 border-b border-violet-100 dark:bg-grey-700 dark:border-none flex items-center"
				>
					<Breadcrumbs />
				</nav>
			)}
			<div
				className={cx(
					isLocalStudio
						? 'min-h-screen'
						: 'mt-32 min-h-[calc(100vh-(--spacing(32))-var(--notification-banner-height))]',
					'items-center justify-center flex',
				)}
			>
				<div className="text-foreground w-xs py-8">
					<h1 className="text-2xl font-light">
						Sign in to Harper {properNoun}
					</h1>
					<Form {...methods}>
						<form
							id={`auth-${commonNoun}-signin-form`}
							name={`auth-${commonNoun}-signin-form`}
							onSubmit={handleSubmit(submitForm)}
							className="my-4"
						>
							<FormField
								control={control}
								name="username"
								render={({ field }) => (
									<FormItem className="my-4">
										<FormLabel>Username</FormLabel>
										<FormControl>
											<Input
												autoComplete="username"
												autoFocus={true}
												type="text"
												{...field}
											/>
										</FormControl>
										<FormMessage />
									</FormItem>
								)}
							/>
							<FormField
								control={control}
								name="password"
								render={({ field }) => (
									<FormItem className="my-4">
										<FormLabel>Password</FormLabel>
										<FormControl>
											<Input
												type="password"
												{...field}
											/>
										</FormControl>
										<FormMessage />
									</FormItem>
								)}
							/>
							<Button
								disabled={isPending || !knowsWhereToSignIn}
								type="submit"
								variant="submit"
								className="w-full my-2"
							>
								Sign In
							</Button>
							{healthy === false && (
								<div
									className="p-4 mt-4 text-sm text-yellow-800 rounded-lg bg-yellow-50 dark:bg-gray-800 dark:text-yellow-300"
									role="alert"
								>
									<span className="font-medium">Warning!</span> This {commonNoun} is not responding to GET{' '}
									<a href={`${operationsUrl}health`} className="underline" target="_blank">{operationsUrl}health</a>
									{' '}
									checks.
									<ol className="list-decimal ml-8 mt-2">
										<li>Is the server running?</li>
										{cluster && !isLocalStudio && !clusterIsSelfManaged(cluster) && (
											<SafeModeLogsHint cluster={cluster} />
										)}
										<li>
											Have you{' '}
											<a
												href="https://docs.harper.fast/reference/v5/http/configuration#cors"
												target="_blank"
												rel="noreferrer"
												className="underline"
											>
												enabled CORS
											</a>{' '}
											for the operations API?
										</li>
										{warnAboutLocalDeviceAccess && (
											<li>
												Have you allowed{' '}
												<a
													href="https://www.google.com/search?q=How+do+I+enable+local+network+access+in+my+browser%3F"
													className="underline"
													target="_blank"
													rel="noreferrer"
												>
													local network access
												</a>{' '}
												in your browser?
											</li>
										)}
									</ol>
								</div>
							)}
							{warnAboutLoginCookieIssues === CrossLocalhostIssueType.MixedLoopback && (
								<div
									className="p-4 mt-4 text-sm text-yellow-800 rounded-lg bg-yellow-50 dark:bg-gray-800 dark:text-yellow-300"
									role="alert"
								>
									<span className="font-medium">Warning!</span>{' '}
									Your login might not work because you're mixing 127.0.0.1 and localhost. Pick one or the other.
								</div>
							)}
							{warnAboutLoginCookieIssues === CrossLocalhostIssueType.InsecureCookieOutsideChromeAndFirefox && (
								<div
									className="p-4 mt-4 text-sm text-yellow-800 rounded-lg bg-yellow-50 dark:bg-gray-800 dark:text-yellow-300"
									role="alert"
								>
									<span className="font-medium">Warning!</span>{' '}
									Your login might not work because your browser doesn't consider localhost to be secure, so it doesn't
									pass the cookies along. Firefox or Chromium based browsers should pass the cookies properly.
								</div>
							)}

							{isLocalStudio && (
								<div className="p-4 mt-4 text-sm rounded-lg bg-purple-950" role="alert">
									<span className="font-medium">Did you know?</span>{' '}
									You can add this instance to your Harper account to manage it remotely.
									<div className="text-center pt-2">
										<Link to={calculateCreateClusterDeepLink()} target="_blank">
											<Button type="button" variant="positive">
												Connect to Harper Fabric
											</Button>
										</Link>
									</div>
								</div>
							)}
						</form>
					</Form>
				</div>
			</div>
		</>
	);
}

function SafeModeLogsHint({ cluster }: { readonly cluster: Cluster }) {
	const canRunContainerOps = useContainerOpsPermission(cluster.organizationId);
	const { update } = useOrganizationClusterInstancePermissions(cluster.organizationId, cluster.id);
	const canFabricConnect = useStaffPermission('cluster:connectReadOnly') || update;
	if (!canFabricConnect) {
		return null;
	}
	const instancesPage = (
		<Link
			to={buildAbsoluteLinkToPage({ organizationId: cluster.organizationId, clusterId: cluster.id }, 'instances')}
			className="underline"
		>
			Instances page
		</Link>
	);
	return (
		<li>
			Is an application keeping Harper from starting? {canRunContainerOps
				? <>Start or restart it in safe mode from the {instancesPage}, then Fabric Connect to read the logs.</>
				: (
					<>
						Ask an organization admin to start or restart it in safe mode, then Fabric Connect from the {instancesPage}
						{' '}
						to read the logs.
					</>
				)}
		</li>
	);
}
