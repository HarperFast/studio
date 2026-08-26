import { EstimatedProgressBar } from '@/components/EstimatedProgressBar';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Form } from '@/components/ui/form/Form';
import { isFailed } from '@/components/ui/utils/badgeStatus';
import { defaultOperationsApiPort } from '@/config/constants';
import {
	defaultsRecordLocksOn,
	RECORD_LOCKS_MIN_VERSION,
	supportsRecordLocks,
} from '@/features/cluster/recordLocks/recordLocksState';
import { useCreateNewClusterMutation } from '@/features/clusters/hooks/useCreateNewCluster';
import { useEditClusterMutation } from '@/features/clusters/hooks/useUpdateCluster';
import { terminateCluster } from '@/features/clusters/mutations/terminateCluster';
import { harperSupportsPresets } from '@/features/clusters/presets/clusterPresets';
import { rememberPendingPresetSetup } from '@/features/clusters/presets/pendingPresetSetup';
import { HarperVersionsResponse } from '@/features/clusters/queries/getHarperVersionsQuery';
import { getRegionLocationsOptions } from '@/features/clusters/queries/getRegionLocationsQuery';
import { getOrganization } from '@/features/organization/queries/getOrganizationQuery';
import { SchemaPlan, SchemaRegion } from '@/integrations/api/api.gen';
import { ClusterUpsertRegionPlan, Organization, OrganizationRegion } from '@/integrations/api/api.patch';
import { ENTERPRISE } from '@/integrations/api/orgType';
import { sortByField } from '@/lib/arrays/sort/byField';
import { groupThenKeyBy } from '@/lib/groupThenKeyBy';
import { pluralize } from '@/lib/pluralize';
import { collapseKebabsToMaxLength } from '@/lib/string/collapseKebabsToMaxLength';
import { stringsShareAPrefix } from '@/lib/string/stringsShareAPrefix';
import { toKebabCase } from '@/lib/string/to-kebab-case';
import { isPositive } from '@/lib/types/isPositive';
import { invalidateEntityQueries } from '@/react-query/invalidateEntityQueries';
import { describeError } from '@/react-query/queryClient';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useRouter } from '@tanstack/react-router';
import { CreditCard, Server } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { ClusterBilling } from './ClusterBilling';
import { ClusterDetails } from './ClusterDetails';
import { calculateInstanceFQDN } from './lib/calculateInstanceFQDN';
import { describeRegionSwap, RegionCohort } from './lib/describeRegionSwap';
import { PartialUpgrade } from './lib/detectPartialUpgrade';
import { pickDefaultDeploymentPerformanceAndRegionPlans } from './lib/pickDefaultDeploymentPerformanceAndRegionPlans';
import { buildRegionLookup, isOrganizationRegionId, MIN_CLUSTER_INSTANCES, regionCohortKey } from './lib/regionLookup';
import { PriceDisplay } from './PriceDisplay';
import { specifiedAbbreviatedName, UpsertClusterSchema, UpsertClusterSchemaType } from './upsertClusterSchema';

/** The catalog regions central-manager reports room in for one more cluster on a colocated plan; absent while unknown. */
interface PlanRoom {
	planId: string;
	regionIds: ReadonlySet<string>;
}

interface ClusterFormProps {
	alreadyUsingFree: boolean;
	clusterId?: string;
	/** The regions the cluster being edited runs in now, as central manager matches them; empty when creating. */
	currentRegions: readonly RegionCohort[];
	defaultValues: UpsertClusterSchemaType;
	deploymentToPerformanceToPlan: Record<string, Record<string, SchemaPlan>>;
	harperVersions: HarperVersionsResponse | undefined;
	mode: 'version' | undefined;
	organization: Organization;
	organizationId: string;
	organizationRegions: OrganizationRegion[];
	/** Staff may place the organization's custom regions and set their quantity. */
	canUseCustomRegions: boolean;
	canDefineCustomRegions: boolean;
	/** Custom regions the server already has on this cluster; a member keeps these but adds none. */
	lockedOrganizationRegionIds: string[];
	partialUpgrade: PartialUpgrade | null;
	planTypes: SchemaPlan[];
	recordLocksOn?: boolean;
	regionLocationsColocated: SchemaRegion[];
	regionLocationsDedicated: SchemaRegion[];
	/** The cluster's current plan freezes its region set (see central-manager's plan.js). */
	regionSetFrozen?: boolean;
	/** What the cluster runs today — kept selectable even when its tier is otherwise not offered. */
	currentPlanId?: string;
	setSavedClusterState: (value: null | ({ clusterId?: string } & UpsertClusterSchemaType)) => void;
	startOffOnBilling: boolean;
}

export function ClusterForm({
	alreadyUsingFree,
	clusterId,
	currentRegions,
	defaultValues,
	deploymentToPerformanceToPlan,
	harperVersions,
	mode,
	organization,
	organizationId,
	organizationRegions,
	canUseCustomRegions,
	canDefineCustomRegions,
	lockedOrganizationRegionIds,
	partialUpgrade,
	planTypes,
	recordLocksOn = false,
	regionLocationsColocated,
	regionLocationsDedicated,
	regionSetFrozen,
	currentPlanId,
	setSavedClusterState,
	startOffOnBilling,
}: ClusterFormProps) {
	const navigate = useNavigate();
	const router = useRouter();
	const isEnterprise = organization?.type === ENTERPRISE;
	const cloudProvider = organization?.channel === 'Akamai' ? 'linode' : undefined;

	const queryClient = useQueryClient();
	const { mutate: submitNewClusterData, isPending: isCreatePending } = useCreateNewClusterMutation();
	const { mutate: submitEditClusterData, isPending: isEditPending, error: editError } = useEditClusterMutation();
	const editFailure = editError ? describeError(editError).message : undefined;

	const [confirmingPaymentDetails, setConfirmingPaymentDetails] = useState(startOffOnBilling);

	const colocatedRegionNameToLatencyToRegion = useMemo<Record<string, Record<string, SchemaRegion>>>(
		() =>
			groupThenKeyBy(
				regionLocationsColocated?.sort(sortByField('latencyDescription')) || [],
				'region',
				'latencyDescription',
			),
		[regionLocationsColocated],
	);
	const dedicatedRegionNameToLatencyToRegion = useMemo<Record<string, Record<string, SchemaRegion>>>(
		() =>
			groupThenKeyBy(
				regionLocationsDedicated?.sort(sortByField('latencyDescription')) || [],
				'region',
				'latencyDescription',
			),
		[regionLocationsDedicated],
	);
	const colocatedRegionLookup = useMemo(
		() => buildRegionLookup(regionLocationsColocated, organizationRegions, cloudProvider),
		[cloudProvider, organizationRegions, regionLocationsColocated],
	);
	const dedicatedRegionLookup = useMemo(
		() => buildRegionLookup(regionLocationsDedicated, organizationRegions, cloudProvider),
		[cloudProvider, organizationRegions, regionLocationsDedicated],
	);
	const preexistingOrganizationRegionIds = useMemo(() => new Set(lockedOrganizationRegionIds), [
		lockedOrganizationRegionIds,
	]);

	// The resolver is built before the form whose plan it checks, so it reads the room from a ref.
	const planRoomRef = useRef<PlanRoom | undefined>(undefined);

	const refineZod = useCallback((data: UpsertClusterSchemaType, ctx: z.RefinementCtx) => {
		const names = new Set();
		const selectedPlan = deploymentToPerformanceToPlan?.[data.deploymentDescription]?.[data.performanceDescription];
		const isSelfManaged = data.deploymentDescription === 'Self-Hosted';
		// A version edit submits neither regions nor instances, so a stale draft cannot block it.
		if (mode === 'version') {
			// The picker disables these, but one picked before the live read showed record locks on stays picked.
			if (recordLocksOn && data.version && !supportsRecordLocks(data.version)) {
				ctx.addIssue({
					code: 'custom',
					path: ['version'],
					message: `Record locks are on, so the cluster needs Harper ${RECORD_LOCKS_MIN_VERSION} or later.`,
				});
			}
			return;
		}
		if (isSelfManaged) {
			for (let i = 0; i < data.instances.length; i++) {
				const fqdn = calculateInstanceFQDN(data.instances[i]);
				if (!names.has(fqdn)) {
					names.add(fqdn);
				} else {
					ctx.addIssue({
						code: 'custom',
						path: [`instances.${i}.fqdn`],
						message: 'Every instance url must be unique!',
					});
				}
			}
		} else {
			if (selectedPlan?.priceUsd === 0 && alreadyUsingFree) {
				ctx.addIssue({
					code: 'custom',
					path: [`performanceDescription`],
					message: 'Only one free cluster is allowed per organization.',
				});
			}
			const regionLookup = selectedPlan?.deploymentDescription !== 'Dedicated'
				? colocatedRegionLookup
				: dedicatedRegionLookup;
			let totalInstances = 0;
			let firstOrganizationRegionIndex = -1;
			const selectedRegions: RegionCohort[] = [];
			for (let i = 0; i < data.regionPlans.length; i++) {
				const regionPlan = data.regionPlans[i];
				const region = regionLookup.get(regionPlan.regionId);
				if (!region) {
					if (regionPlan.regionId) {
						ctx.addIssue({
							code: 'custom',
							path: [`regionPlans.${i}.regionId`],
							message: 'This region is no longer available.',
						});
					}
					continue;
				}
				const cohort = regionCohortKey(region);
				selectedRegions.push({ key: cohort, name: region.name });
				if (!names.has(cohort)) {
					names.add(cohort);
				} else {
					ctx.addIssue({
						code: 'custom',
						path: [`regionPlans.${i}.regionId`],
						message: 'You can only select a region once!',
					});
				}
				if (region.kind === 'organization') {
					if (firstOrganizationRegionIndex < 0) {
						firstOrganizationRegionIndex = i;
					}
					const alreadyDeployed = preexistingOrganizationRegionIds.has(region.id);
					// The picker never offers an inactive region as a new choice, but a restored draft or a retried failed
					// cluster can carry one. One the cluster already deploys may stay, as under the staff rule below, so
					// deactivating a region never locks its clusters out of an edit.
					if (!region.active && !alreadyDeployed) {
						ctx.addIssue({
							code: 'custom',
							path: [`regionPlans.${i}.regionId`],
							message: 'This custom region is inactive. Choose another region.',
						});
					}
					if (region.instanceCount === 0) {
						ctx.addIssue({
							code: 'custom',
							path: [`regionPlans.${i}.regionId`],
							message: "This custom region has no datacenters on the organization's cloud provider.",
						});
					}
					if (!canUseCustomRegions && !alreadyDeployed) {
						ctx.addIssue({
							code: 'custom',
							path: [`regionPlans.${i}.regionId`],
							message: 'Custom regions can only be placed by Harper staff.',
						});
					}
					if (!regionPlan.quantity) {
						ctx.addIssue({
							code: 'custom',
							path: [`regionPlans.${i}.quantity`],
							message: 'Please choose how many units to deploy.',
						});
					}
					totalInstances += region.instanceCount * (regionPlan.quantity ?? 1);
					// Plan region restrictions describe the catalog; central-manager decides custom regions.
					continue;
				}
				totalInstances += region.instanceCount;
				const planRoom = planRoomRef.current;
				const allowedByPlan = !selectedPlan?.allowedRegionIds?.length
					|| selectedPlan.allowedRegionIds.includes(region.id);
				if (
					allowedByPlan && planRoom && planRoom.planId === selectedPlan?.id && !planRoom.regionIds.has(region.id)
				) {
					ctx.addIssue({
						code: 'custom',
						path: [`regionPlans.${i}.regionId`],
						message: 'No host here has room for this performance tier right now. Choose another region or latency.',
					});
				}
				if (selectedPlan?.allowedRegionIds?.length) {
					if (!selectedPlan.allowedRegionIds.includes(region.id)) {
						const prefixMatches = stringsShareAPrefix(selectedPlan.allowedRegionIds, region.id);
						ctx.addIssue({
							code: 'custom',
							path: [`regionPlans.${i}.regionId`],
							message: prefixMatches
								? `This latency is not available with the selected performance tier!`
								: `This region is not available with the selected performance tier!`,
						});
					} else if (i >= 1) {
						ctx.addIssue({
							code: 'custom',
							path: [`regionPlans.${i}.regionId`],
							message: `You can only select one region with this performance tier!`,
						});
					}
				}
			}
			if (firstOrganizationRegionIndex >= 0 && totalInstances < MIN_CLUSTER_INSTANCES) {
				ctx.addIssue({
					code: 'custom',
					path: [`regionPlans.${firstOrganizationRegionIndex}.quantity`],
					message: `A cluster needs at least ${MIN_CLUSTER_INSTANCES} instances in total.`,
				});
			}
			const regionSwap = describeRegionSwap({
				currentRegions,
				selectedRegions,
				singleRegionTier: !selectedPlan?.priceUsd || !!selectedPlan.allowedRegionIds?.length,
			});
			if (regionSwap) {
				ctx.addIssue({ code: 'custom', path: ['regionPlans.0.regionId'], message: regionSwap });
			}
		}
	}, [
		alreadyUsingFree,
		canUseCustomRegions,
		colocatedRegionLookup,
		currentRegions,
		dedicatedRegionLookup,
		deploymentToPerformanceToPlan,
		mode,
		preexistingOrganizationRegionIds,
		recordLocksOn,
	]);

	const initialDefaultValues = useMemo(
		() => (!clusterId && defaultValues.recordLocks === undefined
			? { ...defaultValues, recordLocks: defaultsRecordLocksOn(defaultValues.version) }
			: defaultValues),
		[clusterId, defaultValues],
	);

	const form = useForm({
		mode: 'onChange',
		resolver: zodResolver(UpsertClusterSchema.superRefine(refineZod)),
		defaultValues: initialDefaultValues,
	});

	useEffect(function revalidateVersionWhenRecordLocksChange() {
		if (mode === 'version') {
			void form.trigger('version');
		}
	}, [form, mode, recordLocksOn]);

	// useForm keeps the defaults it mounted with. When the version the cluster runs moves under an open Version page
	// (an upgrade ending part way), an untouched picker follows it, so a re-run targets that version; a choice the user
	// made stays.
	const defaultVersion = defaultValues?.version;
	const followedVersion = useRef(defaultVersion);
	// Read during render so the form tracks the field's dirty state for the effect below.
	void form.formState.dirtyFields;
	useEffect(() => {
		if (mode !== 'version' || followedVersion.current === defaultVersion) { return; }
		followedVersion.current = defaultVersion;
		if (form.getFieldState('version').isDirty) { return; }
		// Only the version's default moves, so another field the user changed stays changed. `reset` rather than
		// `resetField`, which ignores an undefined default (an ambiguous target); `keepDirtyValues` skips an undefined
		// value, so `setValue` clears the picker.
		form.reset({ ...form.formState.defaultValues, version: defaultVersion }, { keepDirtyValues: true });
		if (defaultVersion === undefined) { form.setValue('version', defaultVersion); }
	}, [defaultVersion, form, mode]);

	const [firstTime, setFirstTime] = useState(true);
	useEffect(() => {
		if (firstTime && defaultValues) {
			setSavedClusterState(null);
			setFirstTime(false);
		}
	}, [defaultValues, firstTime, setSavedClusterState]);

	const clusterName = form.watch('clusterName');
	const abbreviatedName = form.watch('abbreviatedName');
	const selectedVersion = form.watch('version');
	const selectedDeployment = form.watch('deploymentDescription');
	const selectedPerformance = form.watch('performanceDescription');
	const selectedRegionPlans = form.watch('regionPlans');
	const selectedInstances = form.watch('instances');

	const recordLocksTouched = useRef(false);
	const previousRecordLocksDefault = useRef(defaultsRecordLocksOn(defaultValues.version));
	const onRecordLocksUserChange = useCallback(() => {
		recordLocksTouched.current = true;
	}, []);

	useEffect(function syncRecordLocksDefaultWithVersion() {
		if (clusterId) {
			return;
		}
		const nextDefault = defaultsRecordLocksOn(selectedVersion);
		if (previousRecordLocksDefault.current === nextDefault) {
			return;
		}
		previousRecordLocksDefault.current = nextDefault;
		if (!recordLocksTouched.current) {
			form.setValue('recordLocks', nextDefault);
		}
	}, [clusterId, form, selectedVersion]);

	const regionNameToLatencyToRegion = selectedDeployment !== 'Dedicated'
		? colocatedRegionNameToLatencyToRegion
		: dedicatedRegionNameToLatencyToRegion;
	const regionLocations = selectedDeployment !== 'Dedicated'
		? regionLocationsColocated
		: regionLocationsDedicated;
	const regionLookup = selectedDeployment !== 'Dedicated'
		? colocatedRegionLookup
		: dedicatedRegionLookup;

	useEffect(function syncInstancesAndRegionsWithSelfManagedSelection() {
		const values = form.getValues();
		const isSelfManaged = selectedDeployment === 'Self-Hosted';
		if (!selectedDeployment) {
			return;
		}
		if (isSelfManaged) {
			if (values.abbreviatedName) {
				form.setValue('abbreviatedName', '');
			}
			if (values.regionPlans.length) {
				form.setValue('regionPlans', []);
			}
			if (!values.instances.length) {
				form.setValue('instances', [
					{
						secure: 'true',
						fqdn: '',
						port: defaultOperationsApiPort,
					},
				]);
			}
		} else {
			if (values.fqdn) {
				form.setValue('fqdn', '');
			}
			if (values.instances.length) {
				form.setValue('instances', []);
			}
			if (!values.regionPlans.length) {
				pickDefaultDeploymentPerformanceAndRegionPlans(form, planTypes, regionLocations);
			}
		}
	}, [form, planTypes, regionLocations, selectedDeployment]);

	const calculatedNames = useMemo(() => {
		const suggestedAbbreviatedName = collapseKebabsToMaxLength(
			toKebabCase(clusterName),
			specifiedAbbreviatedName.maxLength!,
		);
		return {
			suggestedAbbreviatedName,
			fullHostName: `${abbreviatedName || suggestedAbbreviatedName}.${
				organization.subdomain || 'your-org'
			}.harperfabric.com`,
		};
	}, [clusterName, abbreviatedName, organization]);
	const selectedPlan = useMemo(() => deploymentToPerformanceToPlan?.[selectedDeployment]?.[selectedPerformance], [
		deploymentToPerformanceToPlan,
		selectedDeployment,
		selectedPerformance,
	]);

	// Create only: an edit's own instances already hold their room.
	const roomPlanId = !clusterId && selectedPlan?.deploymentType === 'colocated' ? selectedPlan.id : undefined;
	const planRoomOptions = getRegionLocationsOptions({ organizationId, availableHosts: true, planId: roomPlanId });
	const { data: planRegionLocations, isError: planRoomFailed } = useQuery({
		...planRoomOptions,
		// Its own key even while disabled, or its quietErrors would land on the required catalog's query.
		queryKey: [...planRoomOptions.queryKey, 'planRoom'],
		enabled: !!roomPlanId,
		meta: { quietErrors: true },
	});
	// A failed refresh keeps the last list, which must not go on refusing regions.
	const planRoom = useMemo<PlanRoom | undefined>(
		() =>
			roomPlanId && planRegionLocations && !planRoomFailed
				? { planId: roomPlanId, regionIds: new Set(planRegionLocations.map(region => region.id)) }
				: undefined,
		[planRegionLocations, planRoomFailed, roomPlanId],
	);
	const planRoomPending = !!roomPlanId && !planRegionLocations && !planRoomFailed;

	useEffect(function revalidateRegionsWhenPlanRoomChanges() {
		const previous = planRoomRef.current;
		planRoomRef.current = planRoom;
		if (planRoom || previous) {
			void form.trigger('regionPlans');
		}
	}, [form, planRoom]);

	useEffect(function autoSelectRegionBasedOnAllowedRegionIds() {
		const allowedRegionIds = selectedPlan?.allowedRegionIds;
		// A choice made before the first answer would never be revisited: it is already allowed by then.
		if (planRoomPending) {
			return;
		}
		if (allowedRegionIds?.length && selectedRegionPlans?.length === 1) {
			const firstRegionId = selectedRegionPlans[0].regionId;
			if (!isOrganizationRegionId(firstRegionId) && !allowedRegionIds.includes(firstRegionId)) {
				const possibleRegions = regionLocations?.filter(r => allowedRegionIds.includes(r.id)) ?? [];
				const hasRoom = (region: SchemaRegion) => !planRoom || planRoom.regionIds.has(region.id);
				const chosenRegionName = regionLookup.get(firstRegionId)?.name;
				const sameRegion = possibleRegions.filter(r => r.region === chosenRegionName);
				const regionToSelect = sameRegion.find(hasRoom) || sameRegion[0]
					|| possibleRegions.find(r => r.region === 'US' && hasRoom(r)) || possibleRegions.find(hasRoom)
					|| possibleRegions.find(r => r.region === 'US') || possibleRegions[0];
				if (regionToSelect) {
					form.setValue('regionPlans.0.regionId', regionToSelect.id);
					void form.trigger();
				}
			}
		}
	}, [selectedPlan, selectedRegionPlans, form, regionLookup, regionLocations, planRoom, planRoomPending]);

	useEffect(function syncRegionSelectionsWithPossibleRegions() {
		const isSelfManaged = selectedDeployment === 'Self-Hosted';
		if (isSelfManaged || !regionLookup.size || !selectedRegionPlans.length) {
			return;
		}
		for (let i = 0; i < selectedRegionPlans.length; i++) {
			const { regionId } = selectedRegionPlans[i];
			// A custom region is deployment-agnostic; one the lookup lacks is pending a refetch (or gone),
			// which validation reports without discarding the selection.
			if (!regionId || regionLookup.has(regionId) || isOrganizationRegionId(regionId)) {
				continue;
			}
			// Switching deployment swaps the catalog: carry the choice over by name and latency tier
			// where the new catalog has a match, otherwise clear it.
			const previous = colocatedRegionLookup.get(regionId) ?? dedicatedRegionLookup.get(regionId);
			const previousTier = previous?.kind === 'catalog' ? previous.latencyDescription.split(' ')[0].toLowerCase() : '';
			const replacement = previous
				&& (regionLocations?.find(r =>
					r.region === previous.name && r.latencyDescription.split(' ')[0].toLowerCase() === previousTier
				)
					?? regionLocations?.find(r => r.region === previous.name));
			form.setValue(`regionPlans.${i}.regionId`, replacement?.id ?? '');
		}
	}, [
		colocatedRegionLookup,
		dedicatedRegionLookup,
		form,
		regionLocations,
		regionLookup,
		selectedDeployment,
		selectedRegionPlans,
	]);

	useEffect(function revalidateCustomRegionsWhenLookupChanges() {
		// A custom region defined inline only resolves once its refetch lands.
		if (form.getValues('regionPlans').some(entry => isOrganizationRegionId(entry.regionId))) {
			void form.trigger('regionPlans');
		}
	}, [form, regionLookup]);

	const totalPrice = !selectedPlan?.priceUsd
		? 0
		: selectedDeployment === 'Self-Hosted'
		? selectedInstances.length * selectedPlan.priceUsd
		: selectedRegionPlans.reduce((total, entry) => {
			const region = regionLookup.get(entry.regionId);
			if (!region) {
				return total;
			}
			// Central-manager mints a block per instance pair (rounded up) × quantity for a custom region.
			return total + (region.kind === 'organization'
				? selectedPlan.priceUsd * region.blocksPerUnit * (entry.quantity ?? 1)
				: selectedPlan.priceUsd * region.instanceCount / 2);
		}, 0);

	const expirationMonths = selectedPlan?.planLimits?.expirationMonths;
	const termMonths = isPositive(expirationMonths) && expirationMonths < 1000 ? expirationMonths : undefined;
	const monthlyPrice = termMonths ? totalPrice / termMonths : totalPrice;

	const onStartSaving = useCallback(({
		creating,
		deploymentDescription,
	}: {
		creating: boolean;
		deploymentDescription: string;
	}) =>
		toast.message(creating ? 'Creating Cluster' : 'Updating Cluster', {
			description: (
				<EstimatedProgressBar
					message="This may take a little bit, hold tight!"
					lateMessage="Still working on it... why don't you grab a coffee, and I'll let you know when it's done?"
					duration={deploymentDescription === 'Dedicated' ? 60_000 : 5_000}
				/>
			),
			duration: 0,
		}), []);

	const onClusterSavedCallback = useCallback(async ({
		clusterId,
		sourceClusterId,
		creating,
		toastId,
		isSelfManaged,
		skipGtmWait,
	}: {
		clusterId: string;
		sourceClusterId: string | undefined;
		creating: boolean;
		isSelfManaged: boolean;
		toastId: string | number;
		skipGtmWait?: boolean;
	}) => {
		// Only a Try Again create replaces its source. On an edit the source is the edited cluster itself, which an
		// update that fails straight away already shows as FAILED.
		if (creating && sourceClusterId) {
			const existingOrg = await getOrganization(organizationId);
			const sourceCluster = existingOrg.clusters?.find(c => c.id === sourceClusterId);
			if (isFailed(sourceCluster?.status)) {
				await terminateCluster(sourceClusterId);
			}
		}

		void queryClient.invalidateQueries({ queryKey: [organizationId], refetchType: 'active' });
		if (!creating) {
			void invalidateEntityQueries(queryClient, clusterId, { refetchType: 'active' });
		}

		void router.invalidate();
		if (isSelfManaged) {
			void navigate({ to: `/${organizationId}/${clusterId}/instances` });
		} else if (creating) {
			void navigate({ to: `/${organizationId}/${clusterId}/starting-up` });
		} else {
			void navigate({
				to: `/${organizationId}/${clusterId}/scaling`,
				search: skipGtmWait ? { immediate: true } : undefined,
			});
		}
		form.reset();
		toast.success(creating ? 'Cluster Created' : 'Cluster Updated', {
			id: toastId,
			description: isSelfManaged
				? undefined
				: creating
				? 'It is being provisioned now.'
				: 'The updates are being provisioned now.',
			duration: 5_000,
		});
	}, [queryClient, router, navigate, organizationId, form]);

	const executeChangesToCluster = useCallback(async () => {
		// Payment review submits without the details form, and a draft restored after a billing redirect
		// can be stale: a region, a custom region's shape or the staff rules may have changed meanwhile.
		if (!(await form.trigger())) {
			toast.error('Some cluster details are no longer valid. Please review them.');
			setConfirmingPaymentDetails(false);
			return;
		}
		const formData = form.getValues();
		const plans: ClusterUpsertRegionPlan[] = [];
		const plan = deploymentToPerformanceToPlan[formData.deploymentDescription][formData.performanceDescription];

		const isSelfManaged = formData.deploymentDescription === 'Self-Hosted';
		if (isSelfManaged) {
			for (const instance of formData.instances) {
				plans.push({
					autoRenew: true,
					instanceFqdn: instance.fqdn,
					operationsApiPort: instance.port || defaultOperationsApiPort,
					operationsApiSecure: instance.secure === 'true',
					planId: plan.id,
				});
			}
		} else if (mode !== 'version') {
			for (const regionPlan of formData.regionPlans) {
				const region = regionLookup.get(regionPlan.regionId);
				if (!region) {
					toast.error('A selected region is no longer available. Please review your regions.');
					return;
				}
				plans.push({
					autoRenew: true,
					planId: plan.id,
					regionId: region.id,
					...(region.kind === 'organization' ? { quantity: regionPlan.quantity ?? 1 } : {}),
				});
			}
		}
		setSavedClusterState(null);
		const toastId = onStartSaving({ creating: !clusterId, deploymentDescription: formData.deploymentDescription });
		const clearToast = () => toast.dismiss(toastId);
		if (clusterId) {
			submitEditClusterData(
				mode === 'version'
					? { id: clusterId, version: formData.version, skipGtmWait: formData.skipGtmWait }
					: { id: clusterId, regionPlans: plans, skipGtmWait: formData.skipGtmWait },
				{
					onSuccess: (data) =>
						onClusterSavedCallback({
							clusterId: data.id,
							sourceClusterId: formData.sourceClusterId,
							isSelfManaged,
							creating: false,
							toastId,
							skipGtmWait: formData.skipGtmWait,
						}),
					onError: clearToast,
				},
			);
		} else {
			const presetToRecord = !isSelfManaged && harperSupportsPresets(formData.version) ? formData.preset : undefined;
			submitNewClusterData({
				abbreviatedName: isSelfManaged
					? undefined
					: (formData.abbreviatedName || calculatedNames.suggestedAbbreviatedName),
				autoRenew: true,
				fqdn: isSelfManaged && formData.fqdn || undefined,
				name: formData.clusterName,
				version: formData.version,
				organizationId,
				regionPlans: plans,
				// Only where central manager accepts it: a box touched before switching to self-hosted or an
				// older version stays in the form, hidden, and must not turn into a 400. Explicit false
				// overrides central manager's 5.4+ default.
				...(!isSelfManaged && supportsRecordLocks(formData.version)
					? { recordLocks: Boolean(formData.recordLocks) }
					: {}),
				// Recorded so the cluster keeps its job wherever it is opened (a central-manager that predates the
				// field drops it, which is why the browser remembers it too).
				preset: presetToRecord,
			}, {
				onSuccess: (data) => {
					// Remembered before the cluster exists to sign in to; FinishSetup picks it up once its admin does.
					if (presetToRecord) {
						rememberPendingPresetSetup(data.id, presetToRecord);
					}
					return onClusterSavedCallback({
						clusterId: data.id,
						sourceClusterId: formData.sourceClusterId,
						isSelfManaged,
						creating: true,
						toastId,
					});
				},
				onError: clearToast,
			});
		}
	}, [
		calculatedNames.suggestedAbbreviatedName,
		clusterId,
		deploymentToPerformanceToPlan,
		form,
		onClusterSavedCallback,
		onStartSaving,
		organizationId,
		regionLookup,
		setSavedClusterState,
		submitEditClusterData,
		submitNewClusterData,
	]);

	const submitClusterDetailsForm = useCallback(() => {
		if (mode !== 'version' && totalPrice > 0) {
			setConfirmingPaymentDetails(true);
			return;
		}
		return executeChangesToCluster();
	}, [mode, executeChangesToCluster, totalPrice]);

	const onSaveStateForBillingRedirect = useCallback((redirecting: boolean) => {
		setSavedClusterState(redirecting ? { clusterId, ...form.getValues(), skipToBilling: true } : null);
	}, [clusterId, form, setSavedClusterState]);

	const onGoBackToDetails = useCallback(() => {
		setConfirmingPaymentDetails(false);
	}, []);

	const priceSummary = !isEnterprise && mode !== 'version'
		? (
			<aside
				aria-label="Price summary"
				className="min-w-0 rounded-2xl border border-primary/15 bg-primary/5 p-6 xl:order-2"
			>
				<p className="mb-4 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Your plan</p>
				<dl>
					<dt className="text-sm text-muted-foreground">{termMonths ? 'Monthly Price' : 'Total Price'}</dt>
					<dd className="mt-2 font-bold">
						{totalPrice > 0
							? (
								<span className="inline-flex items-baseline">
									<PriceDisplay price={monthlyPrice} />
									{!!termMonths && (
										<span className="text-base font-normal text-muted-foreground">
											/mo{termMonths > 1 && <sup>*</sup>}
										</span>
									)}
								</span>
							)
							: <span className="text-4xl text-green">Free</span>}
					</dd>
				</dl>
				{!!termMonths && termMonths > 1 && totalPrice > 0 && (
					<p className="mt-4 text-sm leading-relaxed text-muted-foreground">
						* Billed as {new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(totalPrice)}{' '}
						every{' '}
						{pluralize(termMonths, 'month', 'months')}, or sooner if you reach a usage limit — then a new license is
						issued.
					</p>
				)}
				<div className="mt-5 border-t border-primary/15 pt-5">
					<Badge variant="warning">Beta pricing subject to change.</Badge>
				</div>
			</aside>
		)
		: null;
	return (
		<div className="space-y-7 py-5">
			<header className="flex items-start gap-4">
				<div className="flex size-14 shrink-0 items-center justify-center rounded-2xl border border-primary/20 bg-primary/10 text-primary">
					<Server className="size-6" aria-hidden="true" />
				</div>
				<div className="min-w-0">
					<p className="mb-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
						{mode === 'version' ? 'Cluster upgrade' : clusterId ? 'Manage your cluster' : 'Your infrastructure'}
					</p>
					<h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
						{confirmingPaymentDetails ? 'Cluster Billing' : 'Cluster Configuration'}
					</h1>
					<p className="mt-2 text-sm text-muted-foreground">
						{confirmingPaymentDetails
							? 'Review your billing details before applying these changes.'
							: mode === 'version'
							? 'Keep your cluster up to date with the right Harper version.'
							: 'Configure your Harper cluster and define deployment plans.'}
					</p>
				</div>
			</header>
			<Form {...form}>
				{!confirmingPaymentDetails
					? (
						<>
							<form
								id="cluster-upsert-form"
								name="cluster-upsert-form"
								onSubmit={form.handleSubmit(submitClusterDetailsForm)}
							>
								<ClusterDetails
									priceSummary={priceSummary}
									calculatedNames={calculatedNames}
									clusterId={clusterId}
									deploymentToPerformanceToPlan={deploymentToPerformanceToPlan}
									form={form}
									isPending={isCreatePending || isEditPending}
									harperVersions={harperVersions}
									mode={mode}
									partialUpgrade={partialUpgrade}
									recordLocksOn={recordLocksOn}
									onRecordLocksUserChange={onRecordLocksUserChange}
									regionLocations={regionLocations}
									regionLookup={regionLookup}
									regionNameToLatencyToRegion={regionNameToLatencyToRegion}
									regionSetFrozen={regionSetFrozen}
									currentPlanId={currentPlanId}
									selectedDeployment={selectedDeployment}
									selectedPerformance={selectedPerformance}
									selectedPlan={selectedPlan}
									submitError={editFailure}
									totalPrice={totalPrice}
									isEnterprise={isEnterprise}
									cloudProvider={cloudProvider}
								/>
							</form>
						</>
					)
					: (
						<>
							<div className={priceSummary ? 'grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_18rem]' : ''}>
								{priceSummary}
								<Card className="min-w-0 xl:order-1">
									<CardHeader>
										<h2 className="flex items-center gap-2 text-base font-semibold">
											<CreditCard className="size-4 text-primary" aria-hidden="true" />Payment review
										</h2>
									</CardHeader>
									<CardContent>
										<ClusterBilling
											clusterId={clusterId}
											isPending={isCreatePending || isEditPending}
											onGoBackToDetails={onGoBackToDetails}
											onSaveStateForBillingRedirect={onSaveStateForBillingRedirect}
											onSubmit={executeChangesToCluster}
											organizationId={organizationId}
											selectedPlan={selectedPlan}
											submitError={editFailure}
										/>
									</CardContent>
								</Card>
							</div>
						</>
					)}
			</Form>
		</div>
	);
}
