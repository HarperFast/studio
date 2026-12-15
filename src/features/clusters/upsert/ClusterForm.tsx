import { EstimatedProgressBar } from '@/components/EstimatedProgressBar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Form } from '@/components/ui/form/Form';
import { isFailed } from '@/components/ui/utils/badgeStatus';
import { defaultOperationsApiPort } from '@/config/constants';
import { getClusterInfoQueryOptions } from '@/features/cluster/queries/getClusterInfoQuery';
import {
	defaultsRecordLocksOn,
	RECORD_LOCKS_MIN_VERSION,
	supportsRecordLocks,
} from '@/features/cluster/recordLocks/recordLocksState';
import { scaleScheduleQueryKey } from '@/features/cluster/scheduledScaling/queries';
import {
	isScheduleSizeLockRefusal,
	ScheduleSizeLockNotice,
} from '@/features/cluster/scheduledScaling/ScheduledScaleUpNotices';
import { SizeLock } from '@/features/cluster/scheduledScaling/scheduleText';
import { batchSizeField } from '@/features/cluster/updateBatchSize';
import { useCreateNewClusterMutation } from '@/features/clusters/hooks/useCreateNewCluster';
import { useEditClusterMutation } from '@/features/clusters/hooks/useUpdateCluster';
import { canKeepCompedPlan, onDate, paidPlanStartsAt } from '@/features/clusters/lib/grantExpiry';
import { terminateCluster } from '@/features/clusters/mutations/terminateCluster';
import { harperSupportsPresets } from '@/features/clusters/presets/clusterPresets';
import { rememberPendingPresetSetup } from '@/features/clusters/presets/pendingPresetSetup';
import { HarperVersionsResponse } from '@/features/clusters/queries/getHarperVersionsQuery';
import { getRegionLocationsOptions } from '@/features/clusters/queries/getRegionLocationsQuery';
import { plansFromShape, prefillFromGrant, selfHostedRowCount } from '@/features/clusters/upsert/lib/grantPrefill';
import { allowedRegionIdsFor, shapeCoversRequest, trialScope } from '@/features/clusters/upsert/lib/grantScope';
import { needsBillingStep } from '@/features/clusters/upsert/lib/needsBillingStep';
import { getOrganization } from '@/features/organization/queries/getOrganizationQuery';
import { useIsOrganizationAdmin } from '@/hooks/usePermissions';
import { SchemaPlan, SchemaRegion } from '@/integrations/api/api.gen';
import {
	ClusterGrant,
	ClusterGrantOffer,
	ClusterUpsertRegionPlan,
	Organization,
	OrganizationRegion,
	RegionPlan,
} from '@/integrations/api/api.patch';
import { isUnrestrictedOrgType, onContractedTerms } from '@/integrations/api/orgType';
import { sortByField } from '@/lib/arrays/sort/byField';
import { offerAsGrant } from '@/lib/grantOffer';
import { groupThenKeyBy } from '@/lib/groupThenKeyBy';
import { pluralize } from '@/lib/pluralize';
import { collapseKebabsToMaxLength } from '@/lib/string/collapseKebabsToMaxLength';
import { stringsShareAPrefix } from '@/lib/string/stringsShareAPrefix';
import { toKebabCase } from '@/lib/string/to-kebab-case';
import { invalidateEntityQueries } from '@/react-query/invalidateEntityQueries';
import { describeError } from '@/react-query/queryClient';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useRouter } from '@tanstack/react-router';
import { Server } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { ClusterBilling } from './ClusterBilling';
import { ClusterDetails } from './ClusterDetails';
import { calculateInstanceFQDN } from './lib/calculateInstanceFQDN';
import { ClusterDeployment, deploymentTypeOf, movesDeployment } from './lib/clusterDeployment';
import { clusterTotalPrice, monthlyPrice, planTermMonths } from './lib/clusterPrice';
import { describeRegionSwap, RegionCohort } from './lib/describeRegionSwap';
import { PartialUpgrade } from './lib/detectPartialUpgrade';
import { findRegionWithRoom } from './lib/findRegionWithRoom';
import { pickDefaultDeploymentPerformanceAndRegionPlans } from './lib/pickDefaultDeploymentPerformanceAndRegionPlans';
import { buildRegionLookup, isOrganizationRegionId, MIN_CLUSTER_INSTANCES, regionCohortKey } from './lib/regionLookup';
import { sameCapacity } from './lib/sameCapacity';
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
	maxBatchSize?: number;
	planTypes: SchemaPlan[];
	recordLocksOn?: boolean;
	regionLocationsColocated: SchemaRegion[];
	regionLocationsDedicated: SchemaRegion[];
	/** The cluster's current plan freezes its region set (see central-manager's plan.js). */
	regionSetFrozen?: boolean;
	/** A fresh create, not a draft, voucher or retried cluster. */
	regionDefaultedByForm?: boolean;
	/** What the cluster runs today — kept selectable even when its tier is otherwise not offered. */
	currentPlanId?: string;
	/** Lowest planLevel central-manager accepts for this cluster; unset when creating or self-hosted. */
	planLevelFloor?: number;
	/** The cluster's live grant when editing, so an unchanged free plan reads as the trial or comp it is. */
	currentGrant?: ClusterGrant | null;
	planEnded?: boolean;
	/** Null when the cluster's deployment can't be read. */
	currentDeployment?: ClusterDeployment | null;
	setSavedClusterState: (value: null | ({ clusterId?: string } & UpsertClusterSchemaType)) => void;
	startOffOnBilling: boolean;
	keepPlanRequested?: boolean;
	/** Keeping a plan requires these unchanged. */
	currentInstances?: UpsertClusterSchemaType['instances'];
	grantOffer?: ClusterGrantOffer | null;
	/**
	 * Scheduled scaling on, editing an existing cluster's capacity: whether, and why, its schedule holds its size, and
	 * the plans it runs now, which a save may send again but not change.
	 */
	sizeLock?: { held: SizeLock | null; answers: number; currentPlans: readonly RegionPlan[] };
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
	maxBatchSize = 1,
	planTypes,
	recordLocksOn = false,
	regionLocationsColocated,
	regionLocationsDedicated,
	regionSetFrozen,
	regionDefaultedByForm = false,
	currentPlanId,
	planLevelFloor,
	currentGrant,
	planEnded = false,
	currentDeployment = null,
	setSavedClusterState,
	startOffOnBilling,
	keepPlanRequested = false,
	currentInstances = [],
	grantOffer = null,
	sizeLock,
}: ClusterFormProps) {
	const navigate = useNavigate();
	const router = useRouter();
	const isEnterprise = onContractedTerms(organization, clusterId);
	const mayRedeemPromoCode = useIsOrganizationAdmin(organizationId) && !clusterId
		&& !isUnrestrictedOrgType(organization?.type);
	const cloudProvider = organization?.channel === 'Akamai' ? 'linode' : undefined;

	const queryClient = useQueryClient();
	const { mutate: submitNewClusterData, isPending: isCreatePending } = useCreateNewClusterMutation();
	const {
		mutate: submitEditClusterData,
		isPending: isEditPending,
		error: editError,
		reset: forgetEditFailure,
	} = useEditClusterMutation();
	// Refused for a schedule the read hadn't shown yet: held as if it had, with the same explanation, until a read newer
	// than the refusal answers (the refusal asks for one), and from then on the read decides.
	const sizeLockRefused = !!sizeLock && isScheduleSizeLockRefusal(editError);
	const sizeLocked = !!sizeLock && (!!sizeLock.held || sizeLockRefused);
	const sizeLockApplies = !!sizeLock;
	const scheduleAnswers = sizeLock?.answers ?? 0;
	const scheduleAnswersNow = useRef(scheduleAnswers);
	scheduleAnswersNow.current = scheduleAnswers;
	const scheduleAnswersAtRefusal = useRef(0);
	useEffect(() => {
		if (sizeLockRefused && scheduleAnswers > scheduleAnswersAtRefusal.current) { forgetEditFailure(); }
	}, [forgetEditFailure, scheduleAnswers, sizeLockRefused]);
	const editFailure = editError && !sizeLockRefused ? describeError(editError).message : undefined;
	// Read after the save's own validation awaits, so a lock that arrived meanwhile still holds; billing sends too.
	const heldPlans = useRef<readonly RegionPlan[] | null>(null);
	heldPlans.current = sizeLocked ? sizeLock!.currentPlans : null;
	// The button disables on isPending, but that flips a tick after the click; a second submit in
	// that tick would send the same create or plan change twice, and the server admits both.
	const submitInFlight = useRef(false);

	const [confirmingPaymentDetails, setConfirmingPaymentDetails] = useState(startOffOnBilling);
	// Keeping is asked for, never inferred: a same-shape edit such as a self-hosted port change stays a covered edit.
	const [keepRequested, setKeepRequested] = useState(keepPlanRequested);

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
	// Only the region the form chose itself moves to one with room: a pick by the user, a draft or a
	// voucher keeps its "no room" error instead of changing under them.
	const formPlacedRegionId = useRef(regionDefaultedByForm ? defaultValues.regionPlans[0]?.regionId : undefined);
	const roomCheckedPlanId = useRef<string | undefined>(undefined);
	const onRegionPicked = useCallback(() => {
		formPlacedRegionId.current = undefined;
	}, []);

	const refineZod = useCallback((data: UpsertClusterSchemaType, ctx: z.RefinementCtx) => {
		const names = new Set();
		const selectedPlan = deploymentToPerformanceToPlan?.[data.deploymentDescription]?.[data.performanceDescription];
		const deploymentType = deploymentTypeOf(data.deploymentDescription, deploymentToPerformanceToPlan);
		const isSelfManaged = deploymentType === 'self-hosted';
		// A version edit submits neither regions nor instances, so a stale draft cannot block it.
		if (mode === 'version') {
			// Another field (immediate restart, batch size) can dirty the form before a version is picked.
			if (!data.version) {
				ctx.addIssue({ code: 'custom', path: ['version'], message: 'Choose a Harper version.' });
			}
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
		if (clusterId && movesDeployment(currentDeployment, data.deploymentDescription, deploymentToPerformanceToPlan)) {
			ctx.addIssue({
				code: 'custom',
				path: ['deploymentDescription'],
				message: `This cluster runs ${currentDeployment!.deploymentDescription}, and can't move to another deployment.`,
			});
		}
		if (!selectedPlan) {
			ctx.addIssue({
				code: 'custom',
				path: ['performanceDescription'],
				message: 'This performance tier is no longer available. Please choose another.',
			});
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
			const regionLookup = deploymentType !== 'dedicated'
				? colocatedRegionLookup
				: dedicatedRegionLookup;
			let totalInstances = 0;
			let firstOrganizationRegionIndex = -1;
			let catalogRows = 0;
			const voucherRegionIds = clusterId
				? null
				: trialScope(organization?.unboundGrants?.find((grant) => grant.id === data.grantId))?.regionIds ?? null;
			const selectedRegions: RegionCohort[] = [];
			for (let i = 0; i < data.regionPlans.length; i++) {
				const regionPlan = data.regionPlans[i];
				const region = regionLookup.get(regionPlan.regionId);
				if (!region) {
					if (regionPlan.regionId) {
						ctx.addIssue({
							code: 'custom',
							path: [`regionPlans.${i}.regionId`],
							message: 'This region is not currently available. Contact us to move this cluster.',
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
					if (voucherRegionIds && !voucherRegionIds.includes(region.id)) {
						ctx.addIssue({
							code: 'custom',
							path: [`regionPlans.${i}.regionId`],
							message: 'This custom region is not covered by the selected voucher.',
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
				catalogRows += 1;
				if (voucherRegionIds && !voucherRegionIds.includes(region.id)) {
					ctx.addIssue({
						code: 'custom',
						path: [`regionPlans.${i}.regionId`],
						message: 'This region is not covered by the selected voucher.',
					});
				}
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
					} else if (catalogRows > 1) {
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
		clusterId,
		colocatedRegionLookup,
		currentDeployment,
		currentRegions,
		dedicatedRegionLookup,
		deploymentToPerformanceToPlan,
		mode,
		organization?.unboundGrants,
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
		// With no version picked there is nothing to recheck, and a trigger would flag the untouched picker as required.
		if (mode === 'version' && form.getValues('version')) {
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
	const selectedDeploymentType = deploymentTypeOf(selectedDeployment, deploymentToPerformanceToPlan);
	const deploymentMoved = !!clusterId
		&& movesDeployment(currentDeployment, selectedDeployment, deploymentToPerformanceToPlan);
	useEffect(function sayWhyADraftsDeploymentIsRefused() {
		if (deploymentMoved) { void form.trigger('deploymentDescription'); }
	}, [deploymentMoved, form]);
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

	const dedicatedSelected = selectedDeploymentType === 'dedicated';
	const regionNameToLatencyToRegion = dedicatedSelected
		? dedicatedRegionNameToLatencyToRegion
		: colocatedRegionNameToLatencyToRegion;
	const regionLocations = dedicatedSelected ? regionLocationsDedicated : regionLocationsColocated;
	const regionLookup = dedicatedSelected ? dedicatedRegionLookup : colocatedRegionLookup;

	useEffect(function syncInstancesAndRegionsWithSelfManagedSelection() {
		const values = form.getValues();
		if (!selectedDeploymentType) {
			return;
		}
		if (selectedDeploymentType === 'self-hosted') {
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
				if (!clusterId) {
					formPlacedRegionId.current = form.getValues('regionPlans.0.regionId');
					roomCheckedPlanId.current = undefined;
				}
			}
		}
	}, [clusterId, form, planTypes, regionLocations, selectedDeploymentType]);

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

	// A scoped grant is the request: its plan and regions fill the form and the pickers lock, since
	// central-manager refuses a claim that does not match the grant exactly. Creating, that is one of the
	// organization's unclaimed grants; scaling, the comp Harper staff created for this cluster, if any.
	const availableGrants = useMemo(
		() => (clusterId ? (grantOffer ? [offerAsGrant(grantOffer)] : []) : organization?.unboundGrants ?? []),
		[clusterId, grantOffer, organization?.unboundGrants],
	);
	const selectedGrantId = form.watch('grantId');
	const selectedGrant = useMemo(
		() => availableGrants.find((grant) => grant.id === selectedGrantId) ?? null,
		[availableGrants, selectedGrantId],
	);
	// A pending comp staff withdrew or replaced since it was picked: drop the id, so the form neither skips billing
	// for it nor sends it.
	useEffect(function dropVanishedComp() {
		if (clusterId && selectedGrantId && !selectedGrant) {
			form.setValue('grantId', '');
			toast.info('The pending comp was withdrawn or replaced. Check the plan and regions before saving.');
		}
	}, [clusterId, form, selectedGrantId, selectedGrant]);
	const grantPrefill = useMemo(() => prefillFromGrant(selectedGrant, planTypes), [selectedGrant, planTypes]);
	const lockedByGrant = grantPrefill != null;
	// A trial voucher's allow-lists narrow the pickers: central-manager refuses a claim outside them.
	const scope = useMemo(() => (clusterId ? null : trialScope(selectedGrant)), [clusterId, selectedGrant]);
	const allowedRegionIds = useMemo(() => allowedRegionIdsFor(selectedPlan, scope), [selectedPlan, scope]);
	const scopedDeployments = useMemo(
		() =>
			scope?.planIds
				? [...new Set(planTypes.filter((p) => scope.planIds!.includes(p.id)).map((p) => p.deploymentDescription))]
					.filter((d): d is string => !!d)
				: null,
		[scope, planTypes],
	);
	const deploymentLockedByGrant = scopedDeployments?.length === 1;
	useEffect(function selectTheOnlyScopedDeployment() {
		if (deploymentLockedByGrant && selectedDeployment !== scopedDeployments[0]) {
			form.setValue('deploymentDescription', scopedDeployments[0]);
			void form.trigger();
		}
	}, [deploymentLockedByGrant, form, scopedDeployments, selectedDeployment]);
	// A live comp waives the card for exactly what its shape names — the test central-manager applies.
	const coveredByComp = useMemo(() => {
		if (!clusterId || currentGrant?.source !== 'comped' || !currentGrant.isActive) { return false; }
		const rows = selectedDeploymentType === 'self-hosted'
			? selectedInstances.map(() => ({ regionId: null }))
			: selectedRegionPlans.map((rp) => {
				const region = regionLookup.get(rp.regionId);
				return { regionId: region?.id, quantity: region?.kind === 'organization' ? rp.quantity : undefined };
			});
		return shapeCoversRequest(currentGrant.shape, selectedPlan?.id, rows);
	}, [
		clusterId,
		currentGrant,
		regionLookup,
		selectedDeploymentType,
		selectedInstances,
		selectedPlan,
		selectedRegionPlans,
	]);
	useEffect(function fillFormFromGrant() {
		if (!grantPrefill) { return; }
		form.setValue('deploymentDescription', grantPrefill.deploymentDescription);
		form.setValue('performanceDescription', grantPrefill.performanceDescription);
		if (grantPrefill.regionPlans.length) {
			form.setValue('regionPlans', grantPrefill.regionPlans);
			formPlacedRegionId.current = undefined;
		}
		const { instanceCount } = grantPrefill;
		const instances = form.getValues('instances');
		if (instanceCount != null && instances.length !== instanceCount) {
			form.setValue(
				'instances',
				Array.from(
					{ length: instanceCount },
					(_, index) => instances[index] ?? { secure: 'true' as const, fqdn: '', port: defaultOperationsApiPort },
				),
			);
		}
		void form.trigger();
	}, [form, grantPrefill]);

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

	// A remap writes the row in place, so the array alone would not re-run the effect below.
	const firstSelectedRegionId = selectedRegionPlans[0]?.regionId;
	useEffect(function autoSelectAllowedRegionWithRoom() {
		// Read live, not from this render: an effect earlier in this commit may have just placed it.
		if (form.getValues('regionPlans')[0]?.regionId !== formPlacedRegionId.current) {
			formPlacedRegionId.current = undefined;
		}
		// A frozen region set must reach the server exactly as the cluster already has it. Disabling
		// the select only stopped the customer changing it — these effects still rewrote the value
		// underneath, and the mutated set was what got submitted, which the server then refused. A size a schedule holds
		// is the same.
		if (regionSetFrozen || lockedByGrant || sizeLocked) { return; }
		// A choice made before the first answer would never be revisited: it is already allowed by then.
		if (planRoomPending) {
			return;
		}
		// Another deployment's id: the remap below runs first, and this runs again on its result.
		if (formPlacedRegionId.current && !regionLookup.has(formPlacedRegionId.current)) {
			return;
		}
		// A default placed earlier in this commit is not in this render yet; the next run sees it.
		if (!selectedRegionPlans?.length) {
			return;
		}
		// Only a plan's first answer moves it, even one that lands while it cannot: a later run must not
		// swap the region, and its price, under the user.
		const firstRoomAnswer = !!planRoom && roomCheckedPlanId.current !== planRoom.planId;
		if (planRoom) {
			roomCheckedPlanId.current = planRoom.planId;
		}
		if (selectedRegionPlans?.length !== 1) {
			return;
		}
		const firstRegionId = firstSelectedRegionId ?? '';
		if (isOrganizationRegionId(firstRegionId)) {
			return;
		}
		const formPlaced = formPlacedRegionId.current === firstRegionId;
		const notAllowed = !!allowedRegionIds?.length && !allowedRegionIds.includes(firstRegionId);
		const noRoom = formPlaced && firstRoomAnswer && !planRoom.regionIds.has(firstRegionId);
		if (!notAllowed && !noRoom) {
			return;
		}
		const possibleRegions = allowedRegionIds?.length
			? regionLocations?.filter(r => allowedRegionIds.includes(r.id)) ?? []
			: regionLocations ?? [];
		const hasRoom = (region: SchemaRegion) => !planRoom || planRoom.regionIds.has(region.id);
		const chosenRegionName = regionLookup.get(firstRegionId)?.name;
		const sameRegion = possibleRegions.filter(r => r.region === chosenRegionName);
		const regionToSelect = formPlaced
			? findRegionWithRoom(possibleRegions, chosenRegionName, hasRoom)
				|| (notAllowed
					? sameRegion[0] || possibleRegions.find(r => r.region === 'US') || possibleRegions[0]
					: undefined)
			: sameRegion.find(hasRoom) || sameRegion[0]
				|| possibleRegions.find(r => r.region === 'US' && hasRoom(r)) || possibleRegions.find(hasRoom)
				|| possibleRegions.find(r => r.region === 'US') || possibleRegions[0];
		if (regionToSelect) {
			form.setValue('regionPlans.0.regionId', regionToSelect.id);
			if (formPlaced) {
				formPlacedRegionId.current = regionToSelect.id;
			}
			// Only the tier swap needs every field checked; a region move must not flag a name not yet typed.
			void form.trigger(notAllowed ? undefined : 'regionPlans');
		}
	}, [
		allowedRegionIds,
		selectedPlan,
		selectedRegionPlans,
		firstSelectedRegionId,
		form,
		regionLookup,
		regionLocations,
		regionSetFrozen,
		lockedByGrant,
		sizeLocked,
		planRoom,
		planRoomPending,
	]);

	const remapFromDeploymentType = useRef(selectedDeploymentType);
	useEffect(function syncRegionSelectionsWithPossibleRegions() {
		// Blanking a frozen region leaves the form unsatisfiable: the control is disabled, so nothing
		// can put a value back, and the schema requires one. The cluster is running in that region
		// whether or not it currently accepts new placements.
		if (regionSetFrozen || lockedByGrant || sizeLocked) { return; }
		if (
			!selectedDeploymentType || selectedDeploymentType === 'self-hosted' || !regionLookup.size
			|| !selectedRegionPlans.length
		) {
			return;
		}
		// Only a deployment switch remaps: a refetch that drops a tier must not swap it for a sibling.
		const deploymentSwitched = remapFromDeploymentType.current !== selectedDeploymentType;
		remapFromDeploymentType.current = selectedDeploymentType;
		if (!deploymentSwitched) {
			return;
		}
		let remapped = false;
		for (let i = 0; i < selectedRegionPlans.length; i++) {
			const { regionId } = selectedRegionPlans[i];
			// A custom region is deployment-agnostic; one the lookup lacks is pending a refetch (or gone),
			// which validation reports without discarding the selection.
			if (!regionId || regionLookup.has(regionId) || isOrganizationRegionId(regionId)) {
				continue;
			}
			const previous = colocatedRegionLookup.get(regionId) ?? dedicatedRegionLookup.get(regionId);
			if (!previous) {
				continue;
			}
			const previousTier = previous.kind === 'catalog' ? previous.latencyDescription.split(' ')[0].toLowerCase() : '';
			const replacement = regionLocations?.find(region =>
				region.region === previous.name && region.latencyDescription.split(' ')[0].toLowerCase() === previousTier
			)
				?? regionLocations?.find(region =>
					region.region === previous.name
				);
			form.setValue(`regionPlans.${i}.regionId`, replacement?.id ?? '');
			if (i === 0 && formPlacedRegionId.current === regionId) {
				formPlacedRegionId.current = replacement?.id;
			}
			remapped = true;
		}
		if (remapped) {
			void form.trigger('regionPlans');
		}
	}, [
		colocatedRegionLookup,
		dedicatedRegionLookup,
		form,
		lockedByGrant,
		regionLocations,
		regionLookup,
		regionSetFrozen,
		selectedDeploymentType,
		selectedRegionPlans,
		sizeLocked,
	]);

	useEffect(function revalidateCustomRegionsWhenLookupChanges() {
		// A custom region defined inline only resolves once its refetch lands.
		if (form.getValues('regionPlans').some(entry => isOrganizationRegionId(entry.regionId))) {
			void form.trigger('regionPlans');
		}
	}, [form, regionLookup]);

	const totalPrice = clusterTotalPrice(
		selectedPlan,
		selectedDeploymentType === 'self-hosted',
		selectedInstances.length,
		selectedRegionPlans,
		regionLookup,
	);
	const termMonths = planTermMonths(selectedPlan);
	// central-manager keeps a plan only for the exact instance set the cluster already runs.
	const instanceKey = (instance: UpsertClusterSchemaType['instances'][number]) =>
		`${instance.fqdn}:${instance.port || defaultOperationsApiPort}:${instance.secure}`;
	const currentInstanceKeys = currentInstances.map(instanceKey).sort();
	const selectedInstanceKeys = selectedInstances.map(instanceKey).sort();
	const instancesUnchanged = selectedDeploymentType !== 'self-hosted'
		|| (currentInstanceKeys.length === selectedInstanceKeys.length
			&& currentInstanceKeys.every((key, index) => key === selectedInstanceKeys[index]));
	useEffect(function dropKeepIntentOnceInstancesChange() {
		if (!instancesUnchanged) { setKeepRequested(false); }
	}, [instancesUnchanged]);
	const canKeepPlan = mode !== 'version' && coveredByComp && totalPrice > 0 && instancesUnchanged
		&& canKeepCompedPlan(currentGrant);
	const keepPlanFrom = useMemo(
		() => (keepRequested && canKeepPlan ? new Date(currentGrant!.endsAt!) : undefined),
		[canKeepPlan, currentGrant, keepRequested],
	);
	const coveredByGrant = coveredByComp && !keepPlanFrom;
	const paidPlanStarts = paidPlanStartsAt(currentGrant);
	const monthlyPriceOfPlan = monthlyPrice(totalPrice, termMonths);

	const onStartSaving = useCallback(({
		creating,
		dedicated,
	}: {
		creating: boolean;
		dedicated: boolean;
	}) =>
		toast.message(creating ? 'Creating Cluster' : 'Updating Cluster', {
			description: (
				<EstimatedProgressBar
					message="This may take a little bit, hold tight!"
					lateMessage="Still working on it... why don't you grab a coffee, and I'll let you know when it's done?"
					duration={dedicated ? 60_000 : 5_000}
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
		paidFrom,
		paidStarted,
		workflowId,
	}: {
		clusterId: string;
		sourceClusterId: string | undefined;
		creating: boolean;
		isSelfManaged: boolean;
		toastId: string | number;
		skipGtmWait?: boolean;
		paidFrom?: Date;
		paidStarted?: boolean;
		workflowId?: string;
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
		if (paidFrom) {
			// Nothing changes on the cluster, so there is no provisioning to watch.
			void navigate({ to: `/${organizationId}/${clusterId}` });
			form.reset();
			toast.success(paidStarted ? 'Paid plan started' : 'Paid plan scheduled', {
				id: toastId,
				description: paidStarted
					? 'The complimentary plan has ended, and the cluster keeps running.'
					: `It starts ${onDate(paidFrom)}, and the cluster keeps running.`,
				duration: 5_000,
			});
			return;
		}
		if (isSelfManaged) {
			void navigate({ to: `/${organizationId}/${clusterId}/instances` });
		} else if (creating) {
			void navigate({ to: `/${organizationId}/${clusterId}/starting-up` });
		} else {
			void navigate({
				to: `/${organizationId}/${clusterId}/scaling`,
				search: skipGtmWait || workflowId
					? { ...(skipGtmWait ? { immediate: true } : {}), ...(workflowId ? { workflow: workflowId } : {}) }
					: undefined,
			});
		}
		form.reset();
		const title = creating ? 'Cluster Created' : isSelfManaged ? 'Cluster Updated' : 'Cluster Update Started';
		toast.success(title, {
			id: toastId,
			description: isSelfManaged
				? undefined
				: creating
				? 'It is being provisioned now.'
				: mode === 'version'
				? 'Instances are upgraded in turn.'
				: 'Plans and billing change once the update completes.',
			duration: 5_000,
		});
	}, [queryClient, router, navigate, organizationId, form, mode]);

	const executeChangesToCluster = useCallback(async () => {
		if (submitInFlight.current) { return; }
		// Claimed before the validation below awaits, or a second click gets past the check meanwhile.
		submitInFlight.current = true;
		// Payment review submits without the details form, and a draft restored after a billing redirect
		// can be stale: a region, a custom region's shape or the staff rules may have changed meanwhile.
		let valid: boolean;
		try {
			valid = await form.trigger();
		} catch (error) {
			submitInFlight.current = false;
			throw error;
		}
		if (!valid) {
			submitInFlight.current = false;
			toast.error('Some cluster details are no longer valid. Please review them.');
			setConfirmingPaymentDetails(false);
			return;
		}
		const formData = form.getValues();
		const plans: ClusterUpsertRegionPlan[] = [];
		const plan = deploymentToPerformanceToPlan[formData.deploymentDescription]?.[formData.performanceDescription];

		const deploymentType = deploymentTypeOf(formData.deploymentDescription, deploymentToPerformanceToPlan);
		const isSelfManaged = deploymentType === 'self-hosted';
		// A comp is claimed with its shape, not with what the pickers show: the server admits the claim
		// only when the pairs match exactly, and the pickers can carry one plan where a shape may carry two.
		const shape = selectedGrant?.shape ?? [];
		if (!plan && !shape.length && mode !== 'version') {
			submitInFlight.current = false;
			toast.error('The selected performance tier is no longer available. Please choose another.');
			setConfirmingPaymentDetails(false);
			return;
		}
		const coveredInstances = selfHostedRowCount(shape);
		if (coveredInstances != null && formData.instances.length !== coveredInstances) {
			submitInFlight.current = false;
			toast.error(`The selected grant covers exactly ${pluralize(coveredInstances, 'instance', 'instances')}.`);
			setConfirmingPaymentDetails(false);
			return;
		}
		if (shape.length > 0) {
			plans.push(...plansFromShape(shape, formData.instances, defaultOperationsApiPort));
		} else if (isSelfManaged && mode !== 'version') {
			for (const instance of formData.instances) {
				plans.push({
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
					submitInFlight.current = false;
					toast.error('A selected region is no longer available. Please review your regions.');
					return;
				}
				plans.push({
					planId: plan.id,
					regionId: region.id,
					...(region.kind === 'organization' ? { quantity: regionPlan.quantity ?? 1 } : {}),
				});
			}
		}
		if (heldPlans.current && !sameCapacity(plans, heldPlans.current)) {
			submitInFlight.current = false;
			// Back on the details, where the line beside the save says why; nothing chosen is lost.
			setConfirmingPaymentDetails(false);
			return;
		}
		setSavedClusterState(null);
		const toastId = onStartSaving({ creating: !clusterId, dedicated: deploymentType === 'dedicated' });
		const clearToast = () => toast.dismiss(toastId);
		const release = () => {
			submitInFlight.current = false;
		};
		if (clusterId) {
			// Immediate restart is a version-upgrade choice; the scaling editor does not offer it.
			const skipGtmWait = mode === 'version' ? formData.skipGtmWait : undefined;
			submitEditClusterData(
				mode === 'version'
					? {
						id: clusterId,
						version: formData.version,
						skipGtmWait,
						...batchSizeField(Math.min(formData.batchSize ?? 1, maxBatchSize)),
					}
					: {
						id: clusterId,
						regionPlans: plans,
						// central-manager takes a grant id with the plans and nothing else.
						...(selectedGrant
							? { grantId: selectedGrant.id }
							: keepPlanFrom
							? { continueAsPaid: true as const }
							: {}),
					},
				{
					onSuccess: (data) =>
						onClusterSavedCallback({
							clusterId: data.id,
							sourceClusterId: formData.sourceClusterId,
							isSelfManaged,
							creating: false,
							toastId,
							skipGtmWait,
							paidFrom: selectedGrant ? undefined : keepPlanFrom,
							paidStarted: data.continueAsPaid?.converted,
							workflowId: data.workflowId,
						}),
					onError: (error) => {
						clearToast();
						// A pending comp staff withdrew or replaced since leaves the picker rather than being offered again.
						if (selectedGrant) {
							void queryClient.invalidateQueries({ queryKey: getClusterInfoQueryOptions(clusterId).queryKey });
						}
						// Explained beside the details' save, with the capacity controls it holds.
						if (sizeLockApplies && isScheduleSizeLockRefusal(error)) {
							const scheduleKey = scaleScheduleQueryKey(clusterId);
							// An answer already in the cache but not yet rendered came before the refusal too.
							const cached = queryClient.getQueryState(scheduleKey);
							scheduleAnswersAtRefusal.current = Math.max(
								scheduleAnswersNow.current,
								(cached?.dataUpdateCount ?? 0) + (cached?.errorUpdateCount ?? 0),
							);
							setConfirmingPaymentDetails(false);
							// A read already on its way may have left before the refusal, and with nothing cached a refetch
							// would join it: it is dropped, so the answer that releases the hold was asked for after.
							void queryClient.cancelQueries({ queryKey: scheduleKey, exact: true }).then(() =>
								queryClient.invalidateQueries({ queryKey: scheduleKey, exact: true })
							);
						}
					},
					onSettled: release,
				},
			);
		} else {
			const presetToRecord = !isSelfManaged && harperSupportsPresets(formData.version) ? formData.preset : undefined;
			submitNewClusterData({
				abbreviatedName: isSelfManaged
					? undefined
					: (formData.abbreviatedName || calculatedNames.suggestedAbbreviatedName),
				fqdn: isSelfManaged && formData.fqdn || undefined,
				name: formData.clusterName,
				version: formData.version,
				organizationId,
				regionPlans: plans,
				// Omitted unless one was entered: the server claims a grant only when asked to.
				grantId: formData.grantId?.trim() || undefined,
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
				onSettled: release,
			});
		}
	}, [
		calculatedNames.suggestedAbbreviatedName,
		clusterId,
		queryClient,
		selectedGrant,
		deploymentToPerformanceToPlan,
		form,
		keepPlanFrom,
		maxBatchSize,
		mode,
		onClusterSavedCallback,
		onStartSaving,
		organizationId,
		queryClient,
		regionLookup,
		setSavedClusterState,
		sizeLockApplies,
		submitEditClusterData,
		submitNewClusterData,
	]);

	const submitClusterDetailsForm = useCallback(() => {
		// The update sends the comp's own plans, so a comp the pickers cannot show is never sent behind them.
		if (clusterId && selectedGrant && !grantPrefill) {
			form.setError('grantId', {
				message: "This comp's plan can't be shown here. Choose “Don't use a grant”, or ask Harper support.",
			});
			return;
		}
		if (needsBillingStep({ mode, totalPrice, grantId: selectedGrant?.id, coveredByGrant })) {
			setConfirmingPaymentDetails(true);
			return;
		}
		return executeChangesToCluster();
	}, [mode, executeChangesToCluster, totalPrice, coveredByGrant, selectedGrant, clusterId, grantPrefill, form]);

	const onSaveStateForBillingRedirect = useCallback((redirecting: boolean) => {
		setSavedClusterState(
			redirecting ? { clusterId, ...form.getValues(), skipToBilling: true, keepPlan: !!keepPlanFrom } : null,
		);
	}, [clusterId, form, keepPlanFrom, setSavedClusterState]);

	const onGoBackToDetails = useCallback(() => {
		setConfirmingPaymentDetails(false);
	}, []);

	const labelledGrant = selectedGrant
		?? (currentGrant && ['trial', 'comped'].includes(currentGrant.source) && (totalPrice === 0 || coveredByGrant)
			? currentGrant
			: null);
	const grantLabel = labelledGrant && (labelledGrant.source === 'trial' ? 'Trial' : 'Complimentary');
	const capacityLock = sizeLocked && clusterId
		? {
			notice: (
				<ScheduleSizeLockNotice
					organizationId={organizationId}
					clusterId={clusterId}
					// Refused before the read showed it: a schedule that new has not scaled up yet.
					lock={sizeLock!.held ?? 'scale-up'}
					alert={sizeLockRefused}
				/>
			),
			savable: sameCapacity(
				selectedRegionPlans.map((entry) => ({
					planId: selectedPlan?.id,
					regionId: entry.regionId,
					quantity: entry.quantity,
				})),
				sizeLock!.currentPlans,
			),
		}
		: null;
	const priceSummary = !isEnterprise && mode !== 'version'
		? (
			<aside
				aria-label="Price summary"
				className={`flex min-w-0 flex-col justify-between gap-5 rounded-2xl border border-primary/15 bg-primary/5 p-5 text-foreground dark:border-grey-500 dark:bg-card sm:p-6 ${
					confirmingPaymentDetails ? '' : 'xl:sticky xl:top-[calc(9rem+var(--notification-banner-height,0px))]'
				}`}
			>
				<dl>
					<dt className="text-sm text-muted-foreground">{termMonths ? 'Monthly price' : 'Total price'}</dt>
					<dd className="mt-2 font-bold">
						{grantLabel
							? <span className="text-2xl text-foreground">{grantLabel}</span>
							: totalPrice > 0
							? (
								<span className="inline-flex items-baseline gap-1 tabular-nums">
									<PriceDisplay price={monthlyPriceOfPlan} />
									{!!termMonths && (
										<span className="text-base font-normal text-muted-foreground">
											/mo
										</span>
									)}
								</span>
							)
							: <span className="text-3xl text-foreground">Free</span>}
					</dd>
				</dl>
				{keepPlanFrom && (
					<p className="mt-4 text-sm leading-relaxed text-muted-foreground">
						From {onDate(keepPlanFrom)}, when your complimentary plan ends. Nothing is charged before then.
					</p>
				)}
				{canKeepPlan && !keepPlanFrom && !confirmingPaymentDetails && (
					<div className="mt-4 space-y-2 text-sm leading-relaxed text-muted-foreground">
						<p>
							Your complimentary plan ends{' '}
							{onDate(new Date(currentGrant!.endsAt!))}. Keep this plan to keep the cluster running, paying from then.
						</p>
						<Button type="button" size="sm" variant="outline" onClick={() => setKeepRequested(true)}>
							Keep this plan
						</Button>
					</div>
				)}
				{grantLabel && paidPlanStarts && (
					<p className="mt-4 text-sm leading-relaxed text-muted-foreground">
						Paid plan starts {onDate(paidPlanStarts)}.
					</p>
				)}
				{!grantLabel && !!termMonths && termMonths > 1 && totalPrice > 0 && (
					<p className="mt-4 text-sm leading-relaxed text-muted-foreground">
						Billed as {new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(totalPrice)} every
						{' '}
						{pluralize(termMonths, 'month', 'months')}. Usage beyond that is added to your next bill.
					</p>
				)}
				<div className="border-t border-border pt-4">
					<Badge variant="warning">Beta pricing may change</Badge>
				</div>
			</aside>
		)
		: null;
	return (
		<div className="space-y-7 py-5 dark:[--input:var(--grey)]">
			<header className="flex items-start gap-4">
				<div className="flex size-14 shrink-0 items-center justify-center rounded-2xl border border-primary/20 bg-primary/10 text-primary dark:text-grey-300">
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
									maxBatchSize={maxBatchSize}
									recordLocksOn={recordLocksOn}
									onRecordLocksUserChange={onRecordLocksUserChange}
									regionLocations={regionLocations}
									regionLookup={regionLookup}
									regionNameToLatencyToRegion={regionNameToLatencyToRegion}
									regionSetFrozen={regionSetFrozen}
									currentPlanId={currentPlanId}
									planLevelFloor={planLevelFloor}
									unboundGrants={availableGrants}
									promoCodeOrganizationId={mayRedeemPromoCode ? organizationId : undefined}
									lockedByGrant={lockedByGrant}
									deploymentLockedByGrant={deploymentLockedByGrant}
									grantPlanIds={scope?.planIds ?? null}
									grantRegionIds={scope?.regionIds ?? null}
									allowedRegionIds={allowedRegionIds}
									coveredByGrant={coveredByGrant}
									resubmitsCurrentPlan={!!keepPlanFrom || (planEnded && totalPrice > 0)}
									currentDeployment={currentDeployment}
									currentPlanRetired={!!clusterId && !!currentPlanId && !planTypes.some((p) => p.id === currentPlanId)}
									planFittingRegionIds={planRoom?.regionIds}
									onRegionPicked={onRegionPicked}
									organizationId={organizationId}
									canUseCustomRegions={canUseCustomRegions}
									canDefineCustomRegions={canDefineCustomRegions}
									lockedOrganizationRegionIds={lockedOrganizationRegionIds}
									selectedDeployment={selectedDeployment}
									selectedPerformance={selectedPerformance}
									selectedPlan={selectedPlan}
									submitError={editFailure}
									totalPrice={totalPrice}
									isEnterprise={isEnterprise}
									cloudProvider={cloudProvider}
									capacityLock={capacityLock}
								/>
							</form>
						</>
					)
					: (
						<ClusterBilling
							priceSummary={priceSummary}
							clusterId={clusterId}
							isPending={isCreatePending || isEditPending}
							onGoBackToDetails={onGoBackToDetails}
							onSaveStateForBillingRedirect={onSaveStateForBillingRedirect}
							onSubmit={executeChangesToCluster}
							organizationId={organizationId}
							paidFrom={keepPlanFrom}
							selectedPlan={selectedPlan}
							submitError={editFailure}
						/>
					)}
			</Form>
		</div>
	);
}
