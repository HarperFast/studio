import { ContactUs } from '@/components/ContactUs';
import { ErrorComponent } from '@/components/ErrorComponent';
import { Loading } from '@/components/Loading';
import { SubNavMenu } from '@/components/SubNavMenu';
import { SubNavSimpleLayout } from '@/components/SubNavSimpleLayout';
import { deletedClusterStatuses } from '@/config/clusterStatuses';
import { hobbyistPlanId, regionFrozenPlanIds, scheduledScalingEnabled } from '@/config/constants';
import { getOrganizationRegionsQueryOptions } from '@/features/admin/organizationRegions/queries/getOrganizationRegions';
import { ClusterPageLayout } from '@/features/cluster/components/ClusterPageLayout';
import { getClusterInfoQueryOptions } from '@/features/cluster/queries/getClusterInfoQuery';
import { getPlanTypesOptions } from '@/features/cluster/queries/getPlanTypesQuery';
import { useScheduleSizeLock } from '@/features/cluster/scheduledScaling/ScheduledScaleUpNotices';
import { maxUpdateBatchSize } from '@/features/cluster/updateBatchSize';
import { describeGrantExpiry, HOBBYIST_UPGRADE, KEEP_PLAN_UPGRADE } from '@/features/clusters/lib/grantExpiry';
import { getHarperVersionsOptions, HarperVersionsResponse } from '@/features/clusters/queries/getHarperVersionsQuery';
import { getRegionLocationsOptions } from '@/features/clusters/queries/getRegionLocationsQuery';
import { useStaffPermission } from '@/hooks/useAuth';
import { useLocalStorage } from '@/hooks/useLocalStorage';
import { useOrganizationClusterPermissions } from '@/hooks/usePermissions';
import { SchemaPlan } from '@/integrations/api/api.gen';
import { Cluster, Organization } from '@/integrations/api/api.patch';
import { sortByField } from '@/lib/arrays/sort/byField';
import { byInstanceFqdnThenPort } from '@/lib/arrays/sort/byInstanceFqdnThenPort';
import { groupThenKeyBy } from '@/lib/groupThenKeyBy';
import { LocalStorageKeys } from '@/lib/storage/localStorageKeys';
import { useQuery } from '@tanstack/react-query';
import { useParams, useRouteContext, useSearch } from '@tanstack/react-router';
import { ReactNode, useCallback, useEffect, useMemo } from 'react';
import { toast } from 'sonner';
import { z } from 'zod';
import { ClusterForm } from './ClusterForm';
import { draftClusterIdOf } from './draftClusterIdOf';
import { isUpsertClusterSchema } from './isUpsertClusterSchema';
import { buildUpgradeVersionOptions } from './lib/buildUpgradeVersionOptions';
import {
	calculateDefaultDeploymentPerformanceAndRegionPlans,
} from './lib/calculateDefaultDeploymentPerformanceAndRegionPlans';
import { clusterDeployment, deploymentTypeOf, selectablePlansOfType } from './lib/clusterDeployment';
import { regionCohortsOfPlans } from './lib/describeRegionSwap';
import { detectPartialUpgrade } from './lib/detectPartialUpgrade';
import { organizationUsesFreePlan } from './lib/organizationUsesFreePlan';
import { buildRegionLookup, isOrganizationRegionId } from './lib/regionLookup';
import { buildRegionPlanDefaults, migrateDraftRegionPlans } from './lib/regionPlanDefaults';
import { RegionPlanEntry, UpsertClusterSchema, UpsertClusterSchemaType } from './upsertClusterSchema';

// Editing an existing cluster gets the cluster sub-nav rail (so Scaling/Version editing keep it);
// creating a new cluster has no cluster context yet, so it uses the plain breadcrumb layout.
function UpsertClusterLayout({ isEdit, className, children }: {
	isEdit: boolean;
	className?: string;
	children: ReactNode;
}) {
	if (isEdit) {
		return (
			<>
				<SubNavMenu />
				<ClusterPageLayout>
					<div className={className}>{children}</div>
				</ClusterPageLayout>
			</>
		);
	}
	return <SubNavSimpleLayout className={className}>{children}</SubNavSimpleLayout>;
}

export function UpsertCluster() {
	const { organizationId, clusterId, mode }: { organizationId: string; clusterId?: string; mode?: 'version' } =
		useParams({ strict: false });
	// The expiry banner's CTA lands here asking for the conversion target rather than the plan the
	// cluster runs today. Anything else in `upgrade` is ignored.
	const { upgrade }: { upgrade?: string } = useSearch({ strict: false });
	const upgradingToHobbyist = upgrade === HOBBYIST_UPGRADE;
	const { create, update } = useOrganizationClusterPermissions(organizationId);
	const { organization, cluster }: {
		organization: Organization;
		cluster?: Cluster;
	} = useRouteContext({ strict: false });
	// central-manager freezes the region set while a trial or level-0 plan is on the cluster, so a
	// plan change and a region change cannot go in one request. Keyed on what the cluster runs NOW,
	// not on what is being selected — the freeze lifts as soon as the paid plan lands.
	const regionSetFrozen = !!cluster?.plans?.some(plan => regionFrozenPlanIds.includes(plan.planId));

	// The route's cluster is a snapshot from navigation; the cached record follows the cluster notice's polling.
	const { data: liveCluster } = useQuery({
		...getClusterInfoQueryOptions(clusterId),
		enabled: !!clusterId && !!cluster,
	});
	// Hold state and instance versions come from one record, so a finished upgrade can't pair with stale versions.
	const currentCluster = liveCluster ?? cluster;
	const heldByWorkflow = !!currentCluster?.workflowId;
	// Only the capacity editor of an existing cluster: the version page changes no size.
	const sizeLockCluster = scheduledScalingEnabled && clusterId && mode !== 'version' ? currentCluster : undefined;
	const sizeLocked = useScheduleSizeLock(sizeLockCluster);
	const [storedClusterState, setStoredClusterState] = useLocalStorage<
		| null
		| ({
			clusterId?: string;
		} & (UpsertClusterSchemaType | Cluster))
	>(LocalStorageKeys.SavedClusterState, null);
	// A draft belongs to the form it was saved from: only that form reads it, and only that form may
	// clear it. The clear checks the draft stored at that moment, because the billing step saves one
	// and clears it again across an await, from a render that never saw it.
	const savedClusterState = draftClusterIdOf(storedClusterState) === clusterId ? storedClusterState : null;
	const setSavedClusterState = useCallback(
		(value: null | ({ clusterId?: string } & UpsertClusterSchemaType)) =>
			setStoredClusterState((stored) => value === null && draftClusterIdOf(stored) !== clusterId ? stored : value),
		[clusterId, setStoredClusterState],
	);

	const { data: planTypes } = useQuery(getPlanTypesOptions(organizationId));
	// central-manager refuses a lower planLevel in any region the cluster already runs (self-hosted
	// updates skip that check), so the picker greys out what would be refused.
	const currentPlans = cluster?.plans?.map(clusterPlan => planTypes?.find(p => p.id === clusterPlan.planId));
	const planLevelFloor = !currentPlans?.length || currentPlans.some(p => !p || p.deploymentType === 'self-hosted')
		? undefined
		: Math.max(...currentPlans.map(p => p!.planLevel));
	const { data: regionLocationsColocated } = useQuery(getRegionLocationsOptions({
		availableHosts: true,
		organizationId,
	}));
	const { data: regionLocationsDedicated } = useQuery(getRegionLocationsOptions({ organizationId }));
	const { data: organizationRegionsData, isError: organizationRegionsFailed } = useQuery(
		getOrganizationRegionsQueryOptions(organizationId),
	);
	// A failed fetch, or a central-manager without custom regions (null), must not strand a
	// catalog-only form on "Loading…"; an edit that needs one of the missing rows is refused below.
	const organizationRegionsUnavailable = organizationRegionsFailed || organizationRegionsData === null;
	const organizationRegions = organizationRegionsUnavailable ? organizationRegionsData ?? [] : organizationRegionsData;
	// Mirrors central-manager's gate on placing custom regions.
	const canUseCustomRegions = useStaffPermission(clusterId ? 'cluster:update' : 'cluster:create');
	const canWriteRegions = useStaffPermission('region:write');
	const canDefineCustomRegions = canUseCustomRegions && canWriteRegions && !organizationRegionsUnavailable;
	const cloudProvider = organization?.channel === 'Akamai' ? 'linode' : undefined;
	const lockedOrganizationRegionIds = useMemo(
		() => (cluster?.plans ?? []).map(plan => plan.regionId).filter((id): id is string => isOrganizationRegionId(id)),
		[cluster],
	);

	const { data: newHarperVersions } = useQuery(getHarperVersionsOptions(organizationId));
	const harperVersions = useMemo(() => {
		if (currentCluster?.instances && newHarperVersions) {
			return {
				...newHarperVersions,
				value: buildUpgradeVersionOptions(newHarperVersions.value ?? [], currentCluster.instances),
			} satisfies HarperVersionsResponse;
		}
		return newHarperVersions;
	}, [newHarperVersions, currentCluster]);

	// Detect a partially-upgraded cluster, where at least one instance failed to reach the version the
	// rest of the cluster is on. In that state the version picker pre-selects the latest version as
	// "current" and offers nothing newer, so the form can never become dirty — leaving no way to
	// re-run the upgrade for the lagging instances. We surface this so the form can allow re-submitting
	// the current target as a recovery path — unless a pinned (scoped) version is among the lagging
	// ones, in which case the target is ambiguous and the user picks it. While a workflow holds the cluster the
	// lagging instances are the ones its upgrade hasn't reached yet, not a failure to recover from.
	const partialUpgrade = useMemo(
		() =>
			heldByWorkflow
				? null
				: detectPartialUpgrade(
					currentCluster?.instances ?? [],
					(newHarperVersions?.value ?? []).filter(v => v.scoped).map(v => v.version),
				),
		[currentCluster, heldByWorkflow, newHarperVersions],
	);

	const alreadyUsingFree = useMemo(
		() => organizationUsesFreePlan(organization?.clusters, planTypes, cluster?.id),
		[cluster?.id, organization?.clusters, planTypes],
	);

	const currentRegions = useMemo(
		() =>
			clusterId
				? regionCohortsOfPlans(
					cluster?.plans ?? [],
					buildRegionLookup(
						[...(regionLocationsColocated ?? []), ...(regionLocationsDedicated ?? [])],
						organizationRegions,
						cloudProvider,
					),
				)
				: [],
		[cloudProvider, cluster, clusterId, organizationRegions, regionLocationsColocated, regionLocationsDedicated],
	);

	const deploymentToPerformanceToPlan = useMemo<Record<string, Record<string, SchemaPlan>>>(
		() =>
			groupThenKeyBy(planTypes?.sort(sortByField('priceUsd')) || [], 'deploymentDescription', 'performanceDescription'),
		[planTypes],
	);

	const defaultsResult = useMemo<
		null | {
			values: UpsertClusterSchemaType;
			unresolvedRegionIds: string[];
			draftDiscarded: boolean;
			regionDefaultedByForm?: boolean;
		}
	>(() => {
		if (
			!planTypes || !harperVersions || !regionLocationsColocated || !regionLocationsDedicated || !organizationRegions
			|| (clusterId && !cluster)
		) {
			return null;
		}

		const lookupFor = (source: Pick<Cluster, 'plans' | 'deploymentType'> | undefined) => {
			const plan = planTypes.find(planType => planType.id === source?.plans?.[0]?.planId);
			const catalog = clusterDeployment(source, deploymentToPerformanceToPlan)?.deploymentType !== 'dedicated'
				? regionLocationsColocated
				: regionLocationsDedicated;
			return { plan, regionLookup: buildRegionLookup(catalog, organizationRegions, cloudProvider) };
		};

		let clusterToLoad = cluster;
		let draftDiscarded = false;
		if (savedClusterState) {
			if (isUpsertClusterSchema(savedClusterState)) {
				const draftLookup = buildRegionLookup(
					deploymentTypeOf(savedClusterState.deploymentDescription, deploymentToPerformanceToPlan) !== 'dedicated'
						? regionLocationsColocated
						: regionLocationsDedicated,
					organizationRegions,
					cloudProvider,
				);
				const draftRegionPlans = migrateDraftRegionPlans(savedClusterState.regionPlans, draftLookup);
				if (draftRegionPlans) {
					return {
						values: {
							...savedClusterState,
							clusterName: savedClusterState.clusterName || '',
							abbreviatedName: savedClusterState.abbreviatedName || '',
							version: savedClusterState.version,
							deploymentDescription: savedClusterState.deploymentDescription || '',
							performanceDescription: savedClusterState.performanceDescription || '',
							fqdn: savedClusterState.fqdn || '',
							regionPlans: draftRegionPlans,
							instances: savedClusterState.instances || [],
						},
						// The draft may have lost a region the live cluster still deploys; the refusal below
						// keys on the server's plans, not the draft.
						unresolvedRegionIds: buildRegionPlanDefaults(cluster?.plans, lookupFor(cluster).regionLookup)
							.unresolvedRegionIds,
						draftDiscarded,
					};
				}
				draftDiscarded = true;
			} else {
				clusterToLoad = savedClusterState;
			}
		}

		const { plan: loadedPlan, regionLookup } = lookupFor(clusterToLoad);
		const hobbyistPlan = planTypes.find(planType => planType.id === hobbyistPlanId);
		const runsDeployment = clusterDeployment(clusterId ? cluster : clusterToLoad, deploymentToPerformanceToPlan);
		const offersHobbyist = upgradingToHobbyist
			&& (!runsDeployment || runsDeployment.deploymentType === hobbyistPlan?.deploymentType);
		const selectedPlan = (offersHobbyist && hobbyistPlan) || loadedPlan
			|| (runsDeployment
				? selectablePlansOfType(runsDeployment.deploymentType, deploymentToPerformanceToPlan)[0]
				: undefined);
		const regionLocations = selectedPlan?.deploymentType !== 'dedicated'
			? regionLocationsColocated
			: regionLocationsDedicated;

		const regionPlans: RegionPlanEntry[] = [];
		let unresolvedRegionIds: string[] = [];
		const instances: z.infer<typeof UpsertClusterSchema.shape.instances> = [];
		const defaults = calculateDefaultDeploymentPerformanceAndRegionPlans(planTypes, regionLocations, alreadyUsingFree);

		let isSelfManaged = false;
		if (clusterToLoad) {
			if (clusterToLoad.plans) {
				const resolved = buildRegionPlanDefaults(clusterToLoad.plans, regionLookup);
				regionPlans.push(...resolved.regionPlans);
				unresolvedRegionIds = resolved.unresolvedRegionIds;
			}
			if (!regionPlans.length && clusterToLoad.instances) {
				instances.push(...instanceRows(clusterToLoad.instances));
				isSelfManaged = instances.length > 0;
			}
		} else if (defaults) {
			regionPlans.push(...defaults.regionPlans);
		}
		// A version edit never submits regions, so it must not carry a placeholder the schema rejects.
		if (!isSelfManaged && !regionPlans.length && mode !== 'version') {
			regionPlans.push({ regionId: '' });
		}

		// On an ambiguous partial upgrade the version picker pre-selects nothing: either choice then
		// dirties the form, so the user states the target instead of the form assuming the highest
		// version. Other modes show the field disabled, where the running version is the right display.
		const version = partialUpgrade?.ambiguous && mode === 'version'
			? undefined
			: harperVersions.value?.find(v => v.name === 'current')?.version
				?? harperVersions.value?.find(v => v.name === 'stable')?.version;

		return {
			values: {
				sourceClusterId: clusterToLoad?.id,
				clusterName: clusterToLoad?.name ?? '',
				abbreviatedName: clusterToLoad?.abbreviatedName ?? '',
				version,
				deploymentDescription: selectedPlan?.deploymentDescription
					?? runsDeployment?.deploymentDescription
					?? defaults?.deploymentDescription
					?? '',
				performanceDescription: selectedPlan?.performanceDescription ?? defaults?.performanceDescription ?? '',
				fqdn: isSelfManaged ? clusterToLoad?.fqdn ?? '' : '',
				instances,
				regionPlans,
				// Soonest-ending first is the server's order, so the default is the one about to lapse.
				grantId: clusterId ? undefined : organization?.unboundGrants?.[0]?.id,
				// Try Again on a failed cluster keeps its explicit record-lock choice; a fresh create leaves it
				// unset so ClusterForm derives the default from the chosen version. An edit never sends it.
				recordLocks: typeof clusterToLoad?.recordLocks === 'boolean' ? clusterToLoad.recordLocks : undefined,
			},
			unresolvedRegionIds,
			draftDiscarded,
			regionDefaultedByForm: !clusterToLoad && !!defaults,
		};
	}, [
		alreadyUsingFree,
		cloudProvider,
		cluster,
		clusterId,
		deploymentToPerformanceToPlan,
		upgradingToHobbyist,
		mode,
		organizationRegions,
		partialUpgrade,
		planTypes,
		harperVersions,
		regionLocationsColocated,
		regionLocationsDedicated,
		savedClusterState,
		organization,
	]);
	const defaultValues = defaultsResult?.values ?? null;
	const draftDiscarded = defaultsResult?.draftDiscarded ?? false;
	useEffect(() => {
		if (draftDiscarded) {
			toast.warning('Your saved cluster changes could not be restored. Please make them again.');
		}
	}, [draftDiscarded]);

	const isLoading = !defaultValues || !organization || !planTypes || !regionLocationsColocated
		|| !regionLocationsDedicated || !organizationRegions;
	if (isLoading) {
		return (
			<UpsertClusterLayout isEdit={!!clusterId}>
				<Loading centered={true} text="Loading..." />
			</UpsertClusterLayout>
		);
	}

	if (planTypes.length === 0) {
		return (
			<UpsertClusterLayout isEdit={!!clusterId}>
				<ErrorComponent
					title={`Cluster ${clusterId ? 'Modification' : 'Creation'} Not Currently Allowed`}
					error={{
						message: (
							<>
								There are no available deployment types right now! Please try again later, or <ContactUs />.
							</>
						),
					}}
				/>
			</UpsertClusterLayout>
		);
	}

	const currentDeployment = clusterId ? clusterDeployment(cluster, deploymentToPerformanceToPlan) : null;
	// The form can't open on a guessed deployment, nor on a retired plan's free trial default when its deployment
	// offers no tier an existing cluster may pick.
	const currentPlanListed = planTypes.some(planType => planType.id === cluster?.plans?.[0]?.planId);
	const planUnavailable = !currentDeployment
		|| (!currentPlanListed
			&& !selectablePlansOfType(currentDeployment.deploymentType, deploymentToPerformanceToPlan).length);
	if (clusterId && mode !== 'version' && cluster?.plans?.length && planUnavailable) {
		return (
			<UpsertClusterLayout isEdit={!!clusterId}>
				<ErrorComponent
					title="Plan Unavailable"
					error={{
						message: (
							<>
								This cluster's plan is no longer offered, so it cannot be edited here. Please <ContactUs />.
							</>
						),
					}}
				/>
			</UpsertClusterLayout>
		);
	}

	// Editing with a region the form cannot resolve would save without it, which central-manager
	// treats as removing that region — so the form refuses to open instead. A create (retrying a failed
	// cluster) removes nothing and a version-only edit sends no region plans, so both open without it.
	if (clusterId && mode !== 'version' && defaultsResult?.unresolvedRegionIds.length) {
		return (
			<UpsertClusterLayout isEdit={!!clusterId}>
				<ErrorComponent
					title={organizationRegionsFailed ? 'Custom Regions Unavailable' : 'Region Unavailable'}
					error={{
						message: organizationRegionsFailed
							? (
								<>
									This organization's custom regions could not be loaded, so this cluster cannot be edited right now.
									Please try again, or <ContactUs />.
								</>
							)
							: (
								<>
									This cluster deploys a region that is no longer available ({defaultsResult.unresolvedRegionIds.join(
										', ',
									)}), so it cannot be edited here. Please <ContactUs />.
								</>
							),
					}}
				/>
			</UpsertClusterLayout>
		);
	}

	if (cluster?.id ? !update : !create) {
		return (
			<UpsertClusterLayout isEdit={!!clusterId}>
				<ErrorComponent
					title={`Not Allowed`}
					error={{
						message: (
							<>
								You do not have permission to {cluster?.id ? 'update' : 'create'} clusters in this org.
							</>
						),
					}}
				/>
			</UpsertClusterLayout>
		);
	}

	const expiry = cluster ? describeGrantExpiry(cluster) : null;
	// Grace, or a failed conversion, can leave a running cluster with no live grant: buying its plan keeps it.
	const planEnded = !!expiry?.needsUpgrade || (!!expiry?.offerUpgrade && !cluster?.grant?.isActive);

	return (
		<UpsertClusterLayout isEdit={!!clusterId} className="w-full max-w-6xl mx-auto">
			<ClusterForm
				alreadyUsingFree={alreadyUsingFree}
				clusterId={clusterId}
				currentRegions={currentRegions}
				defaultValues={defaultValues}
				deploymentToPerformanceToPlan={deploymentToPerformanceToPlan}
				harperVersions={harperVersions}
				mode={mode}
				organization={organization}
				organizationId={organizationId}
				organizationRegions={organizationRegions}
				canUseCustomRegions={canUseCustomRegions}
				canDefineCustomRegions={canDefineCustomRegions}
				lockedOrganizationRegionIds={lockedOrganizationRegionIds}
				partialUpgrade={partialUpgrade}
				maxBatchSize={currentCluster ? maxUpdateBatchSize(currentCluster) : 1}
				planTypes={planTypes}
				recordLocksOn={currentCluster?.recordLocks === true}
				regionLocationsColocated={regionLocationsColocated}
				regionLocationsDedicated={regionLocationsDedicated}
				regionSetFrozen={regionSetFrozen}
				regionDefaultedByForm={defaultsResult?.regionDefaultedByForm}
				currentPlanId={cluster?.plans?.[0]?.planId}
				planLevelFloor={planLevelFloor}
				currentGrant={currentCluster?.grant?.isActive ? currentCluster.grant : null}
				planEnded={planEnded}
				currentDeployment={currentDeployment}
				setSavedClusterState={setSavedClusterState}
				startOffOnBilling={!draftDiscarded && isUpsertClusterSchema(savedClusterState)
					&& savedClusterState.skipToBilling === true}
				currentInstances={instanceRows(cluster?.instances)}
				grantOffer={currentCluster?.grantOffer ?? null}
				keepPlanRequested={upgrade === KEEP_PLAN_UPGRADE
					|| (!draftDiscarded && isUpsertClusterSchema(savedClusterState) && savedClusterState.keepPlan === true)}
				sizeLock={sizeLockCluster
					? { locked: sizeLocked, currentPlans: sizeLockCluster.plans ?? [] }
					: undefined}
			/>
		</UpsertClusterLayout>
	);
}

function instanceRows(instances: Cluster['instances']): UpsertClusterSchemaType['instances'] {
	return (instances ?? [])
		.filter(instance => instance.status && !deletedClusterStatuses.includes(instance.status))
		.sort(byInstanceFqdnThenPort)
		.map(instance => ({
			fqdn: instance.instanceFqdn ?? '',
			port: instance.operationsApiPort,
			secure: instance.operationsApiSecure ? 'true' : 'false',
		}));
}
