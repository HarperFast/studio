import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader } from '@/components/ui/card';
import { DialogFooter } from '@/components/ui/dialog';
import { clusterPresetsEnabled } from '@/config/constants';
import { SubmitErrorMessage } from '@/features/auth/components/SubmitErrorMessage';
import { RECORD_LOCKS_MIN_VERSION, supportsRecordLocks } from '@/features/cluster/recordLocks/recordLocksState';
import { HarperVersionsResponse } from '@/features/clusters/queries/getHarperVersionsQuery';
import { SubmitPendingNote } from '@/features/clusters/upsert/components/SubmitPendingNote';
import { ClusterAbbreviatedName } from '@/features/clusters/upsert/fields/ClusterAbbreviatedName';
import { ClusterDeploymentDescription } from '@/features/clusters/upsert/fields/ClusterDeploymentDescription';
import { ClusterFQDN } from '@/features/clusters/upsert/fields/ClusterFQDN';
import { ClusterGrantId } from '@/features/clusters/upsert/fields/ClusterGrantId';
import { ClusterName } from '@/features/clusters/upsert/fields/ClusterName';
import { ClusterPerformanceDescription } from '@/features/clusters/upsert/fields/ClusterPerformanceDescription';
import { ClusterPreset } from '@/features/clusters/upsert/fields/ClusterPreset';
import { ClusterPromoCode } from '@/features/clusters/upsert/fields/ClusterPromoCode';
import { ClusterRecordLocks } from '@/features/clusters/upsert/fields/ClusterRecordLocks';
import { ClusterSkipGtmWait } from '@/features/clusters/upsert/fields/ClusterSkipGtmWait';
import { ClusterVersion } from '@/features/clusters/upsert/fields/ClusterVersion';
import { needsBillingStep } from '@/features/clusters/upsert/lib/needsBillingStep';
import { SchemaCloudInstanceTypes, SchemaPlan, SchemaRegion } from '@/integrations/api/api.gen';
import { ClusterGrant } from '@/integrations/api/api.patch';
import { Link } from '@tanstack/react-router';
import { ArrowRight, Layers3, Loader2, Server, Sparkles } from 'lucide-react';
import { ReactNode, useEffect, useMemo, useState } from 'react';
import { UseFormReturn, useFormState } from 'react-hook-form';
import { ClusterRegions } from './ClusterRegions';
import { ClusterInstances } from './components/ClusterInstances';
import { calculatePremiumOnlyRegions } from './lib/calculatePremiumOnlyRegions';
import { calculateUsageScale } from './lib/calculateUsageScale';
import {
	ClusterDeployment,
	deploymentTypeOf,
	isSmallerPlan,
	reachableDeploymentTypes,
	refusedDeploymentMove,
	selectablePlansOfType,
} from './lib/clusterDeployment';
import { PartialUpgrade } from './lib/detectPartialUpgrade';
import { RegionLookup } from './lib/regionLookup';
import { selectablePlansByTier } from './lib/selectablePlans';
import { UpsertClusterSchemaType } from './upsertClusterSchema';

interface ClusterDetailsProps {
	priceSummary?: ReactNode;
	calculatedNames: { suggestedAbbreviatedName: string; fullHostName: string };
	clusterId?: string;
	deploymentToPerformanceToPlan: Record<string, Record<string, SchemaPlan>>;
	form: UseFormReturn<UpsertClusterSchemaType>;
	harperVersions: HarperVersionsResponse | undefined;
	isEnterprise: boolean;
	cloudProvider: keyof SchemaCloudInstanceTypes | undefined;
	isPending: boolean;
	mode: 'version' | undefined;
	partialUpgrade: PartialUpgrade | null;
	recordLocksOn: boolean;
	onRecordLocksUserChange?: () => void;
	regionLocations: SchemaRegion[] | undefined;
	regionLookup: RegionLookup;
	regionNameToLatencyToRegion: Record<string, Record<string, SchemaRegion>>;
	regionSetFrozen?: boolean;
	currentPlanId?: string;
	currentPlans?: SchemaPlan[];
	/** The organization's unclaimed vouchers, offered on create. */
	unboundGrants?: ClusterGrant[];
	/** Set when this user may redeem a promo code for the organization from the create form. */
	promoCodeOrganizationId?: string;
	/** A scoped grant is selected: its plan and regions are the request, so those pickers lock. */
	lockedByGrant?: boolean;
	/** A trial voucher's allowed plans all share one deployment, so that picker has nothing to offer. */
	deploymentLockedByGrant?: boolean;
	/** A trial voucher's allowed plans; tiers outside them are shown but cannot be picked. */
	grantPlanIds?: string[] | null;
	/** Its allowed regions; a tier whose own regions share none of them cannot be picked either. */
	grantRegionIds?: string[] | null;
	/** The regions a row may pick, from the plan and the grant. */
	allowedRegionIds?: string[];
	currentDeployment?: ClusterDeployment | null;
	coveredByGrant?: boolean;
	resubmitsCurrentPlan?: boolean;
	currentPlanRetired?: boolean;
	planFittingRegionIds?: ReadonlySet<string>;
	onRegionPicked?: () => void;
	organizationId: string;
	canUseCustomRegions: boolean;
	canDefineCustomRegions: boolean;
	lockedOrganizationRegionIds: string[];
	selectedDeployment: string;
	selectedPerformance: string;
	selectedPlan: SchemaPlan | undefined;
	submitError?: string;
	totalPrice: number;
}

export function ClusterDetails({
	priceSummary,
	calculatedNames,
	clusterId,
	deploymentToPerformanceToPlan,
	form,
	harperVersions,
	isEnterprise,
	cloudProvider,
	isPending,
	mode,
	partialUpgrade,
	recordLocksOn,
	onRecordLocksUserChange,
	regionLocations,
	regionLookup,
	regionNameToLatencyToRegion,
	regionSetFrozen,
	currentPlanId,
	currentPlans,
	unboundGrants,
	promoCodeOrganizationId,
	lockedByGrant,
	deploymentLockedByGrant,
	grantPlanIds,
	grantRegionIds,
	allowedRegionIds,
	coveredByGrant,
	resubmitsCurrentPlan = false,
	currentDeployment = null,
	currentPlanRetired = false,
	planFittingRegionIds,
	onRegionPicked,
	organizationId,
	canUseCustomRegions,
	canDefineCustomRegions,
	lockedOrganizationRegionIds,
	selectedDeployment,
	selectedPerformance,
	selectedPlan,
	submitError,
	totalPrice,
}: ClusterDetailsProps) {
	const { isDirty, isValid } = useFormState();
	const [redeemingPromoCode, setRedeemingPromoCode] = useState(false);
	const deploymentMoved = !!clusterId
		&& refusedDeploymentMove(currentDeployment, selectedDeployment, deploymentToPerformanceToPlan, regionSetFrozen);
	const availablePerformanceDescriptions = useMemo(() => {
		const plansByTier = selectablePlansByTier(deploymentToPerformanceToPlan[selectedDeployment] || {}, {
			isExistingCluster: !!clusterId,
			currentPlanId,
			selectedPerformance,
		});
		return Object.entries(plansByTier).map(([performanceTier, plan]) => {
			const disabledReason = (grantPlanIds && !grantPlanIds.includes(plan.id))
					|| (grantRegionIds && plan.allowedRegionIds?.length
						&& !plan.allowedRegionIds.some((id) => grantRegionIds.includes(id)))
				? 'Not covered by the grant chosen above.'
				: undefined;
			const splitByParens = performanceTier.slice(0, -1).split('(');
			if (splitByParens.length > 1) {
				return {
					performanceTier,
					name: splitByParens[0],
					description: splitByParens[1],
					disabledReason,
				};
			}
			const splitByFor = performanceTier.split(' for ');
			if (splitByFor.length > 1) {
				return {
					performanceTier,
					name: splitByFor[0],
					description: 'For ' + splitByFor[1],
					disabledReason,
				};
			}
			return {
				performanceTier,
				name: performanceTier,
				description: '',
				disabledReason,
			};
		});
	}, [
		clusterId,
		currentPlanId,
		grantPlanIds,
		grantRegionIds,
		deploymentToPerformanceToPlan,
		selectedDeployment,
		selectedPerformance,
	]);
	// An edit offers the labels of the types it may move to that hold a tier it may pick, and the one showing so the
	// picker can leave it; every label while the form holds a type it can't, so the customer can move it back.
	const availableDeploymentTypes = useMemo(() => {
		const labels = Object.keys(deploymentToPerformanceToPlan).sort();
		if (!clusterId || deploymentMoved || !currentDeployment) { return labels; }
		const offered = new Set(
			reachableDeploymentTypes(currentDeployment.deploymentType, regionSetFrozen).flatMap((deploymentType) =>
				selectablePlansOfType(deploymentType, deploymentToPerformanceToPlan, { currentPlanId, selectedPerformance })
					.map((plan) => plan.deploymentDescription)
			),
		);
		return labels.filter((label) => label === selectedDeployment || offered.has(label));
	}, [
		clusterId,
		currentDeployment,
		currentPlanId,
		deploymentMoved,
		deploymentToPerformanceToPlan,
		regionSetFrozen,
		selectedDeployment,
		selectedPerformance,
	]);
	const deploymentFixed = !!clusterId && !!currentDeployment && !deploymentMoved
		&& availableDeploymentTypes.length < 2;
	const premiumOnlyRegions = useMemo(
		() =>
			calculatePremiumOnlyRegions(
				Object.values(deploymentToPerformanceToPlan[selectedDeployment] || {}),
				regionNameToLatencyToRegion,
			),
		[deploymentToPerformanceToPlan, regionNameToLatencyToRegion, selectedDeployment],
	);
	const usageScale = useMemo(
		() =>
			calculateUsageScale(
				Object.values(deploymentToPerformanceToPlan).flatMap(performanceToPlan => Object.values(performanceToPlan)),
				regionNameToLatencyToRegion,
			),
		[deploymentToPerformanceToPlan, regionNameToLatencyToRegion],
	);

	useEffect(function autoSelectFirstAvailablePerformanceDescription() {
		const selectable = availablePerformanceDescriptions?.filter(sp => !sp.disabledReason) ?? [];
		if (selectable.length && !selectable.find(sp => sp.performanceTier === selectedPerformance)) {
			form.setValue('performanceDescription', selectable[0].performanceTier);
			void form.trigger();
		} else if (availablePerformanceDescriptions?.length && !selectable.length && selectedPerformance) {
			// Nothing in this deployment can be picked, so the selection is cleared rather than left on a
			// tier the server would refuse — or, from another deployment, one that names no plan at all.
			form.setValue('performanceDescription', '');
			void form.trigger();
		}
	}, [selectedDeployment, selectedPerformance, availablePerformanceDescriptions, form]);

	const isSelfManaged = deploymentTypeOf(selectedDeployment, deploymentToPerformanceToPlan) === 'self-hosted';
	const editsPlans = !!clusterId && mode !== 'version';
	const movesHosting = editsPlans && !!currentDeployment && !!selectedPlan
		&& selectedPlan.deploymentType !== currentDeployment.deploymentType && !deploymentMoved;
	const smallerPlan = editsPlans && isSmallerPlan(currentPlans, selectedPlan);
	const selectedVersion = form.watch('version');
	const versionsHeldBackByRecordLocks = recordLocksOn
		&& !!harperVersions?.value?.some(version => !supportsRecordLocks(version.version));

	// Names for a scoped voucher's plan and region ids, so its coverage note reads the way the
	// pickers above it do. Falls back to the id for anything not in the catalogue.
	const planNameById = useMemo(
		() =>
			Object.fromEntries(
				Object.values(deploymentToPerformanceToPlan)
					.flatMap((tier) => Object.values(tier))
					.map((p) => [p.id, p.performanceDescription ?? p.id]),
			),
		[deploymentToPerformanceToPlan],
	);
	const regionNameById = useMemo(
		() => Object.fromEntries((regionLocations ?? []).map((r) => [r.id, r.region ?? r.id])),
		[regionLocations],
	);

	// On a partially-upgraded cluster the version is already pre-selected to the latest, so the form
	// never goes dirty — allow re-submitting it anyway so the lagging instances can be retried. Not
	// when the target is ambiguous: nothing is pre-selected then, and the user's pick dirties the form.
	const allowVersionResubmit = mode === 'version' && !!partialUpgrade && !partialUpgrade.ambiguous;
	// The upgrade CTA opens the editor already showing the plan the customer came to buy, which makes
	// it the form's default — so `isDirty` is false and the submit button sits disabled on a form that
	// does have something to submit. Same shape as the version resubmit above: the intent came from
	// the route, not from a field the customer touched.
	const allowUpgradeResubmit = !!clusterId && !!currentPlanId
		&& (selectedPlan?.id !== currentPlanId || resubmitsCurrentPlan);

	const footer = (
		<DialogFooter className="mt-6 mb-8 border-t border-border/60 pt-6 sm:items-center">
			<SubmitErrorMessage message={submitError} />
			<SubmitPendingNote
				isPending={isPending}
				dedicated={mode !== 'version' && selectedPlan?.deploymentType === 'dedicated'}
			/>
			<Button
				className="w-full sm:w-auto"
				type="submit"
				variant="submit"
				disabled={isPending
					|| redeemingPromoCode
					|| (clusterId && !isDirty && !allowVersionResubmit && !allowUpgradeResubmit)
					|| !isValid}
			>
				{needsBillingStep({ mode, totalPrice, grantId: form.watch('grantId'), coveredByGrant })
					? 'Confirm Payment Details'
					: clusterId
					? 'Edit Cluster'
					: 'Create New Cluster'}
				{isPending ? <Loader2 className="animate-spin" aria-hidden="true" /> : <ArrowRight />}
			</Button>
		</DialogFooter>
	);

	if (mode === 'version') {
		return (
			<>
				<Card className="min-w-0 gap-0 overflow-hidden py-0">
					<CardHeader className="border-b border-primary/10 bg-linear-to-br from-primary/5 to-primary/15 py-5 dark:from-primary/15 dark:to-primary/5">
						<h2 className="flex items-center gap-2 text-base font-semibold">
							<Server className="size-4 text-primary dark:text-grey-300" aria-hidden="true" />Cluster details
						</h2>
						<CardDescription>
							Choose the Harper version for your cluster.
						</CardDescription>
					</CardHeader>
					<CardContent className="grid min-w-0 grid-cols-3 items-start gap-6 py-6 text-foreground md:grid-cols-6">
						<ClusterName
							className={harperVersions?.value?.length ? 'col-span-3' : 'md:col-span-6 col-span-3'}
							disabled={true}
							form={form}
						/>
						<ClusterVersion
							className="col-span-3"
							form={form}
							harperVersions={harperVersions}
							recordLocksOn={recordLocksOn}
						/>
						{versionsHeldBackByRecordLocks && (
							<p className="col-span-3 md:col-span-6 max-w-prose text-xs font-light text-muted-foreground">
								Record locks are on, and they need Harper {RECORD_LOCKS_MIN_VERSION}{' '}
								or later. To move to an older version, turn them off on the{' '}
								<Link className="underline" to={`/${organizationId}/${clusterId}/record-locks`}>Record Locks page</Link>
								{' '}
								first.
							</p>
						)}
						<ClusterSkipGtmWait className="col-span-3 md:col-span-6" form={form} />
						{partialUpgrade && (
							<p className="col-span-3 md:col-span-6 max-w-prose text-xs font-light text-amber-600 dark:text-amber-400">
								{partialUpgrade.behindCount} of {partialUpgrade.total} instances{' '}
								{partialUpgrade.behindCount === 1 ? 'is' : 'are'} {partialUpgrade.ambiguous
									? `on a different version from ${partialUpgrade.latest}, and a version pinned to your organization is among them. Choose the version the whole cluster should run.`
									: `still on an older version. Re-run the upgrade to bring ${
										partialUpgrade.behindCount === 1 ? 'it' : 'them'
									} up to ${partialUpgrade.latest}.`}
							</p>
						)}
					</CardContent>
				</Card>
				{footer}
			</>
		);
	}

	return (
		<>
			<div className={priceSummary ? 'grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_18rem]' : ''}>
				<div className="min-w-0 space-y-6">
					{clusterPresetsEnabled && !clusterId && !isSelfManaged && (
						<Card className="min-w-0 gap-0 overflow-hidden py-0">
							<CardHeader className="border-b border-primary/10 bg-linear-to-br from-primary/5 to-primary/15 py-5 dark:from-primary/15 dark:to-primary/5">
								<h2 className="flex items-center gap-2 text-base font-semibold">
									<Sparkles className="size-4 text-primary dark:text-grey-300" />What is this cluster for?
								</h2>
								<CardDescription>
									Pick a job and Studio sets the cluster up for it once you have signed in.
								</CardDescription>
							</CardHeader>
							<CardContent className="py-6 text-foreground">
								<ClusterPreset className="w-full" form={form} />
							</CardContent>
						</Card>
					)}
					<Card className="min-w-0 gap-0 overflow-hidden py-0">
						<CardHeader className="border-b border-primary/10 bg-linear-to-br from-primary/5 to-primary/15 py-5 dark:from-primary/15 dark:to-primary/5">
							<h2 className="flex items-center gap-2 text-base font-semibold">
								<Server className="size-4 text-primary dark:text-grey-300" aria-hidden="true" />Cluster details
							</h2>
							<CardDescription>
								Your cluster’s identity, version, and address.
							</CardDescription>
						</CardHeader>
						<CardContent className="grid min-w-0 grid-cols-3 items-start gap-6 py-6 text-foreground md:grid-cols-6">
							<ClusterName
								className={harperVersions?.value?.length ? 'col-span-3' : 'md:col-span-6 col-span-3'}
								disabled={!!clusterId}
								form={form}
							/>
							<ClusterVersion
								className="col-span-3"
								disabled={!!clusterId}
								form={form}
								harperVersions={harperVersions}
							/>

							{isSelfManaged
								? <ClusterFQDN form={form} disabled={!!clusterId} />
								: <ClusterAbbreviatedName form={form} calculatedNames={calculatedNames} disabled={!!clusterId} />}
							{!clusterId && !isSelfManaged && supportsRecordLocks(selectedVersion) && (
								<ClusterRecordLocks
									className="col-span-3 md:col-span-6"
									form={form}
									onUserChange={onRecordLocksUserChange}
								/>
							)}
						</CardContent>
					</Card>
					<Card className="min-w-0 gap-0 overflow-hidden py-0">
						<CardHeader className="border-b border-primary/10 bg-linear-to-br from-primary/5 to-primary/15 py-5 dark:from-primary/15 dark:to-primary/5">
							<h2 className="flex items-center gap-2 text-base font-semibold">
								<Layers3 className="size-4 text-primary dark:text-grey-300" aria-hidden="true" />Deployment &amp;
								capacity
							</h2>
							<CardDescription>Choose your infrastructure and the capacity your workload needs.</CardDescription>
						</CardHeader>
						<CardContent className="grid min-w-0 grid-cols-3 items-start gap-6 py-6 text-foreground md:grid-cols-6">
							{!clusterId && (
								<ClusterGrantId
									className="col-span-3 md:col-span-6"
									form={form}
									unboundGrants={unboundGrants}
									planNameById={planNameById}
									regionNameById={regionNameById}
								/>
							)}
							{!clusterId && promoCodeOrganizationId && (
								<ClusterPromoCode
									className="col-span-3 md:col-span-6"
									form={form}
									organizationId={promoCodeOrganizationId}
									onBusyChange={setRedeemingPromoCode}
								/>
							)}
							{currentPlanRetired && (
								<p role="status" className="col-span-3 text-sm text-amber-800 md:col-span-6 dark:text-amber-400">
									This cluster's plan is no longer offered. Saving moves it onto the plan chosen below.
								</p>
							)}
							<ClusterDeploymentDescription
								form={form}
								availableDeploymentTypes={availableDeploymentTypes}
								disabled={deploymentFixed || lockedByGrant || deploymentLockedByGrant}
							/>

							<ClusterPerformanceDescription
								availablePerformanceDescriptions={availablePerformanceDescriptions}
								form={form}
								isSelfManaged={isSelfManaged}
								disabled={lockedByGrant}
							/>
							{movesHosting && (
								<p role="status" className="col-span-3 text-sm text-muted-foreground md:col-span-6">
									Moving between shared and dedicated hosts replaces each instance with a new one copied from it. The
									old instances leave once the new ones are serving.
								</p>
							)}
							{smallerPlan && (
								<p role="status" className="col-span-3 text-sm text-muted-foreground md:col-span-6">
									This is a smaller plan. The update is refused unless every instance's data fits in 80% of its storage.
									The cluster moves to it right away, and the lower price starts at your next renewal.
								</p>
							)}

							{isSelfManaged
								? <ClusterInstances form={form} countSetByGrant={lockedByGrant} />
								: (
									<ClusterRegions
										disabled={regionSetFrozen || lockedByGrant}
										disabledReason={lockedByGrant
											? 'Set by the grant chosen above. Choose None there to pick your own regions.'
											: undefined}
										form={form}
										regionLocations={regionLocations}
										allowedRegionIds={allowedRegionIds}
										grantRegionIds={grantRegionIds}
										regionLookup={regionLookup}
										regionNameToLatencyToRegion={regionNameToLatencyToRegion}
										planFittingRegionIds={planFittingRegionIds}
										onRegionPicked={onRegionPicked}
										organizationId={organizationId}
										canUseCustomRegions={canUseCustomRegions}
										canDefineCustomRegions={canDefineCustomRegions}
										lockedOrganizationRegionIds={lockedOrganizationRegionIds}
										premiumOnlyRegions={premiumOnlyRegions}
										usageScale={usageScale}
										selectedPlan={selectedPlan}
										totalPrice={totalPrice}
										isEnterprise={isEnterprise}
										cloudProvider={cloudProvider}
									/>
								)}
						</CardContent>
					</Card>
				</div>
				{priceSummary}
			</div>
			{footer}
		</>
	);
}
