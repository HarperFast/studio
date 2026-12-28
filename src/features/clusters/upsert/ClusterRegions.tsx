import { ContactUs } from '@/components/ContactUs';
import { ErrorComponent } from '@/components/ErrorComponent';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdownMenu';
import { OrganizationRegionFormModal } from '@/features/admin/organizationRegions/components/OrganizationRegionFormModal';
import { SchemaCloudInstanceTypes, SchemaPlan, SchemaRegion } from '@/integrations/api/api.gen';
import { OrganizationRegion } from '@/integrations/api/api.patch';
import { MapPinnedIcon, PencilIcon, PlusIcon } from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';
import { useFieldArray, UseFormReturn } from 'react-hook-form';
import { toast } from 'sonner';
import { RegionFormInputs } from './components/RegionFormInputs';
import { PremiumOnlyRegions } from './lib/calculatePremiumOnlyRegions';
import { UsageScale } from './lib/calculateUsageScale';
import { regionCohortKey, RegionLookup, ResolvedRegion } from './lib/regionLookup';
import { RegionPlanEntry, UpsertClusterSchemaType } from './upsertClusterSchema';

interface ClusterRegionsProps {
	/** Lock the region set: the plan prescribes it, so changing it can only be refused. */
	disabled?: boolean;
	/** Why the rows are locked; the plan-change wording is the default, and `null` says nothing here. */
	disabledReason?: string | null;
	form: UseFormReturn<UpsertClusterSchemaType>;
	regionLocations: SchemaRegion[] | undefined;
	/** Regions a row may pick; the rest are shown but cannot be chosen or added. */
	allowedRegionIds?: string[];
	/** A trial voucher's region allow-list. It bounds custom regions too, unlike the plan's catalog list. */
	grantRegionIds?: string[] | null;
	regionLookup: RegionLookup;
	regionNameToLatencyToRegion: Record<string, Record<string, SchemaRegion>>;
	planFittingRegionIds?: ReadonlySet<string>;
	onRegionPicked?: () => void;
	premiumOnlyRegions: PremiumOnlyRegions;
	usageScale: UsageScale;
	selectedPlan: SchemaPlan | undefined;
	totalPrice: number | undefined;
	isEnterprise: boolean;
	cloudProvider: keyof SchemaCloudInstanceTypes | undefined;
	organizationId: string;
	canUseCustomRegions: boolean;
	canDefineCustomRegions: boolean;
	/** Custom regions the server already has on this cluster; a member keeps these, read-only. */
	lockedOrganizationRegionIds: string[];
}

export function ClusterRegions({
	disabled,
	disabledReason,
	form,
	regionLocations,
	allowedRegionIds,
	grantRegionIds,
	regionLookup,
	regionNameToLatencyToRegion,
	planFittingRegionIds,
	onRegionPicked,
	premiumOnlyRegions,
	usageScale,
	selectedPlan,
	totalPrice,
	isEnterprise,
	cloudProvider,
	organizationId,
	canUseCustomRegions,
	canDefineCustomRegions,
	lockedOrganizationRegionIds,
}: ClusterRegionsProps) {
	const selectedRegionPlans = form.watch('regionPlans');

	const regionPlansFieldArray = useFieldArray({
		control: form.control,
		name: 'regionPlans',
	});

	const nextAvailableRegionToAdd = useMemo<RegionPlanEntry | null>(() => {
		if (!totalPrice || disabled) {
			// Free plans — and any plan whose region set is fixed — get a single region.
			return null;
		}
		const selectedCohorts = new Set(
			selectedRegionPlans.map(entry => {
				const region = regionLookup.get(entry.regionId);
				return region ? regionCohortKey(region) : null;
			}),
		);
		const nextCatalogRegion = regionLocations?.find(catalogRegion =>
			!selectedCohorts.has(catalogRegion.region)
			&& (!allowedRegionIds?.length || allowedRegionIds.includes(catalogRegion.id))
			&& (!planFittingRegionIds || planFittingRegionIds.has(catalogRegion.id))
		);
		if (nextCatalogRegion) {
			return { regionId: nextCatalogRegion.id };
		}
		if (canUseCustomRegions) {
			for (const region of regionLookup.values()) {
				if (
					region.kind === 'organization' && region.active && region.instanceCount > 0
					&& !selectedCohorts.has(region.id) && (!grantRegionIds || grantRegionIds.includes(region.id))
				) {
					return { regionId: region.id, quantity: 1 };
				}
			}
		}
		return null;
	}, [
		allowedRegionIds,
		canUseCustomRegions,
		disabled,
		grantRegionIds,
		planFittingRegionIds,
		regionLocations,
		regionLookup,
		selectedRegionPlans,
		totalPrice,
	]);

	const onAddARegionClick = useCallback(() => {
		if (nextAvailableRegionToAdd) {
			regionPlansFieldArray.append(nextAvailableRegionToAdd);
			void form.trigger();
		}
	}, [form, nextAvailableRegionToAdd, regionPlansFieldArray]);

	const [regionModalOpen, setRegionModalOpen] = useState(false);
	const [editingRegion, setEditingRegion] = useState<OrganizationRegion | null>(null);
	const openRegionModal = useCallback((region: OrganizationRegion | null) => {
		setEditingRegion(region);
		setRegionModalOpen(true);
	}, []);
	// Defining never edits the rows: staff choose which custom regions this cluster deploys.
	const onCustomRegionSaved = useCallback((region: OrganizationRegion) => {
		toast.success(`${region.name} is ready to pick under Custom regions`);
	}, []);
	const onCustomRegionEdited = useCallback((region: OrganizationRegion) => {
		toast.success(`${region.name} saved`);
	}, []);
	// Every one the organization owns, inactive included so it can be turned back on; not only this
	// cluster's, since a region nobody has deployed yet is the one whose shape can still change.
	const organizationRegions = useMemo(
		() =>
			[...regionLookup.values()]
				.filter((region): region is Extract<ResolvedRegion, { kind: 'organization' }> => region.kind === 'organization')
				.sort((a, b) => a.name.localeCompare(b.name)),
		[regionLookup],
	);

	const offersCustomRegion = lockedOrganizationRegionIds.length > 0 || canDefineCustomRegions
		|| (canUseCustomRegions
			&& [...regionLookup.values()].some(region =>
				region.kind === 'organization' && region.active && region.instanceCount > 0
				&& (!grantRegionIds || grantRegionIds.includes(region.id))
			));
	if (!regionLocations?.length && !offersCustomRegion) {
		return (
			<div className="md:col-span-6 col-span-3">
				<ErrorComponent
					className="mt-0 m-0"
					title="No Regions Available"
					showReturnToHome={false}
					error={{
						message: (
							<>
								The deployment type you selected currently has no available regions. Please try a different deployment
								type, try again later, or <ContactUs />.
							</>
						),
					}}
				/>
			</div>
		);
	}

	return (
		<>
			{regionPlansFieldArray.fields.map((field, index) => (
				<RegionFormInputs
					control={form.control}
					disabled={disabled}
					fieldArray={regionPlansFieldArray}
					form={form}
					index={index}
					key={field.id}
					regionLookup={regionLookup}
					regionNameToLatencyToRegion={regionNameToLatencyToRegion}
					allowedRegionIds={allowedRegionIds}
					planFittingRegionIds={planFittingRegionIds}
					onPicked={onRegionPicked}
					premiumOnlyRegions={premiumOnlyRegions}
					usageScale={usageScale}
					selectedPlan={selectedPlan}
					isEnterprise={isEnterprise}
					cloudProvider={cloudProvider}
					grantRegionIds={grantRegionIds}
					canUseCustomRegions={canUseCustomRegions}
					lockedOrganizationRegionIds={lockedOrganizationRegionIds}
					selectedRegionIds={selectedRegionPlans.map(entry => entry.regionId)}
				/>
			))}

			{disabled && disabledReason !== null && (
				<p className="md:col-span-6 col-span-3 text-xs font-light text-muted-foreground">
					{disabledReason
						?? 'Your region stays as it is while you change plans. Once the new plan is active you can add or move regions.'}
				</p>
			)}

			{(nextAvailableRegionToAdd || (canDefineCustomRegions && !disabled)) && (
				<div className="md:col-span-6 col-span-3 grid gap-3 sm:flex sm:flex-wrap">
					{nextAvailableRegionToAdd && (
						<Button
							type="button"
							variant="positiveOutline"
							onClick={onAddARegionClick}
						>
							<PlusIcon />
							Add Additional Region Usage
						</Button>
					)}
					{canDefineCustomRegions && !disabled && (
						<Button
							type="button"
							variant="outline"
							onClick={() => openRegionModal(null)}
						>
							<MapPinnedIcon />
							Define custom region
						</Button>
					)}
					{canDefineCustomRegions && !disabled && organizationRegions.length > 0 && (
						<DropdownMenu>
							<DropdownMenuTrigger asChild>
								<Button type="button" variant="outline">
									<PencilIcon />
									Edit custom region
								</Button>
							</DropdownMenuTrigger>
							<DropdownMenuContent align="start">
								{organizationRegions.map((region) => (
									<DropdownMenuItem
										key={region.id}
										onSelect={() => openRegionModal(region.source)}
									>
										{region.active ? region.name : `${region.name} (inactive)`}
									</DropdownMenuItem>
								))}
							</DropdownMenuContent>
						</DropdownMenu>
					)}
				</div>
			)}
			{canDefineCustomRegions && (
				<OrganizationRegionFormModal
					open={regionModalOpen}
					onOpenChange={setRegionModalOpen}
					organizationId={organizationId}
					region={editingRegion}
					onSaved={editingRegion ? onCustomRegionEdited : onCustomRegionSaved}
				/>
			)}
		</>
	);
}
