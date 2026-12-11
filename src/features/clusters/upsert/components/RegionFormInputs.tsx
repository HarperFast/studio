import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { FormControl } from '@/components/ui/form/FormControl';
import { FormField } from '@/components/ui/form/FormField';
import { FormItem } from '@/components/ui/form/FormItem';
import { FormLabel } from '@/components/ui/form/FormLabel';
import { FormMessage } from '@/components/ui/form/FormMessage';
import { Input } from '@/components/ui/input';
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectLabel,
	SelectTrigger,
	SelectValue,
} from '@/components/ui/select';
import { UpsertClusterSchemaType } from '@/features/clusters/upsert/upsertClusterSchema';
import { SchemaCloudInstanceTypes, SchemaPlan, SchemaRegion } from '@/integrations/api/api.gen';
import { sortByNumberPrefix } from '@/lib/arrays/sort/byNumberPrefix';
import { pluralize } from '@/lib/pluralize';
import { MapPinIcon, TrashIcon } from 'lucide-react';
import { Ref, useCallback, useId, useMemo, useState } from 'react';
import { Control, UseFieldArrayReturn, UseFormReturn } from 'react-hook-form';
import { PremiumOnlyRegions } from '../lib/calculatePremiumOnlyRegions';
import { UsageScale } from '../lib/calculateUsageScale';
import {
	describeShape,
	isOrganizationRegionId,
	MAX_REGION_PLAN_QUANTITY,
	regionAtQuantity,
	RegionLookup,
} from '../lib/regionLookup';
import { ResourcesPerInstance } from './ResourcesPerInstance';

type RegionFormInputsProps = {
	control: Control<UpsertClusterSchemaType>;
	/** The plan fixes the region and distribution, so both selects are read-only. */
	disabled?: boolean;
	fieldArray: UseFieldArrayReturn<UpsertClusterSchemaType, 'regionPlans'>;
	form: UseFormReturn<UpsertClusterSchemaType>;
	index: number;
	regionLookup: RegionLookup;
	regionNameToLatencyToRegion: Record<string, Record<string, SchemaRegion>>;
	/** Regions this row may pick; falls back to the plan's own list. */
	allowedRegionIds?: string[];
	planFittingRegionIds?: ReadonlySet<string>;
	/** The user chose this row's region or latency. */
	onPicked?: () => void;
	premiumOnlyRegions: PremiumOnlyRegions;
	usageScale: UsageScale;
	selectedPlan: SchemaPlan | undefined;
	isEnterprise: boolean;
	cloudProvider: keyof SchemaCloudInstanceTypes | undefined;
	/** A trial voucher's region allow-list. It bounds custom regions too, unlike the plan's catalog list. */
	grantRegionIds?: string[] | null;
	canUseCustomRegions: boolean;
	lockedOrganizationRegionIds: string[];
	/** Every row's region id, this row's included; a custom region already on another row cannot be picked twice. */
	selectedRegionIds: string[];
};

// The box may sit empty while the number is being retyped: the form only learns a value the box can
// hold, and an empty box on blur falls back to the last one, so no error flashes mid-edit.
function UnitsInput({ value, onChange, onBlur, name, inputRef, disabled }: {
	value: number | undefined;
	onChange: (value: number) => void;
	onBlur: () => void;
	name: string;
	inputRef: Ref<HTMLInputElement>;
	disabled: boolean;
}) {
	const [draft, setDraft] = useState<string | null>(null);
	return (
		<Input
			type="number"
			inputMode="numeric"
			min={1}
			max={MAX_REGION_PLAN_QUANTITY}
			step={1}
			value={draft ?? value ?? ''}
			onChange={event => {
				const raw = event.target.value;
				setDraft(raw);
				const parsed = Number(raw);
				if (raw !== '' && Number.isInteger(parsed) && parsed >= 1) {
					onChange(parsed);
				}
			}}
			onBlur={() => {
				setDraft(null);
				onBlur();
			}}
			name={name}
			ref={inputRef}
			disabled={disabled}
		/>
	);
}

function NoRoomHint() {
	return <span className="text-xs text-muted-foreground">no room for this tier right now</span>;
}

function pickLatencyDescription(options: readonly string[], preferred: string | undefined): string | undefined {
	const tier = preferred?.split(' ')[0].toLowerCase();
	return options.find(description => !tier ? true : description.split(' ')[0].toLowerCase() === tier) || options[0];
}

export function RegionFormInputs({
	control,
	disabled,
	fieldArray,
	form,
	index,
	regionLookup,
	regionNameToLatencyToRegion,
	allowedRegionIds: allowedRegionIdsProp,
	planFittingRegionIds,
	onPicked,
	premiumOnlyRegions,
	usageScale,
	selectedPlan,
	isEnterprise,
	cloudProvider,
	grantRegionIds,
	canUseCustomRegions,
	lockedOrganizationRegionIds,
	selectedRegionIds,
}: RegionFormInputsProps) {
	const latencyId = useId();
	const availableRegionNames = useMemo(() => Object.keys(regionNameToLatencyToRegion).sort(), [
		regionNameToLatencyToRegion,
	]);
	const isDedicated = selectedPlan?.deploymentType === 'dedicated';
	const entryRegionId = form.watch(`regionPlans.${index}.regionId`);
	const entryQuantity = form.watch(`regionPlans.${index}.quantity`);
	const resolved = regionLookup.get(entryRegionId);
	const catalogSelection = resolved?.kind === 'catalog' ? resolved : undefined;
	const organizationSelection = resolved?.kind === 'organization' ? resolved : undefined;
	const selectedRegionName = catalogSelection?.name ?? '';
	const selectedLatencyDescription = catalogSelection?.latencyDescription ?? '';
	const availableLatencyDescriptions = useMemo(
		() => Object.keys(regionNameToLatencyToRegion[selectedRegionName] || {}).sort(sortByNumberPrefix).reverse(),
		[regionNameToLatencyToRegion, selectedRegionName],
	);
	const organizationRegions = useMemo(
		() =>
			[...regionLookup.values()].filter(region =>
				region.kind === 'organization' && (region.active || region.id === entryRegionId)
			),
		[entryRegionId, regionLookup],
	);
	const showCustomGroup = canUseCustomRegions ? organizationRegions.length > 0 : !!organizationSelection;
	// A member keeps a custom region staff placed, but cannot swap it for anything else.
	// Locked only when the server's plans carry it: a retried failed cluster carries the row as a draft,
	// which a member must be able to swap out.
	const lockedToOrganizationRegion = !!organizationSelection && !canUseCustomRegions
		&& lockedOrganizationRegionIds.includes(organizationSelection.id);

	const allowedRegionIds = allowedRegionIdsProp ?? selectedPlan?.allowedRegionIds;
	const isRegionAllowedByPlan = useCallback(
		(regionName: string) =>
			!allowedRegionIds?.length
			|| Object.values(regionNameToLatencyToRegion[regionName] || {}).some(region =>
				allowedRegionIds.includes(region.id)
			),
		[allowedRegionIds, regionNameToLatencyToRegion],
	);
	const isLatencyAllowedByPlan = useCallback(
		(latencyDescription: string) => {
			if (!allowedRegionIds?.length) {
				return true;
			}
			const id = regionNameToLatencyToRegion[selectedRegionName]?.[latencyDescription]?.id;
			return !id || allowedRegionIds.includes(id);
		},
		[allowedRegionIds, regionNameToLatencyToRegion, selectedRegionName],
	);

	const isTierEligible = useCallback(
		(id: string) =>
			(!allowedRegionIds?.length || allowedRegionIds.includes(id))
			&& (!planFittingRegionIds || planFittingRegionIds.has(id)),
		[allowedRegionIds, planFittingRegionIds],
	);
	const regionHasRoom = useCallback(
		(regionName: string) =>
			!planFittingRegionIds
			|| Object.values(regionNameToLatencyToRegion[regionName] || {}).some(region => isTierEligible(region.id)),
		[isTierEligible, planFittingRegionIds, regionNameToLatencyToRegion],
	);
	const latencyHasRoom = useCallback(
		(latencyDescription: string) => {
			const id = regionNameToLatencyToRegion[selectedRegionName]?.[latencyDescription]?.id;
			return !planFittingRegionIds || !id || planFittingRegionIds.has(id);
		},
		[planFittingRegionIds, regionNameToLatencyToRegion, selectedRegionName],
	);

	const setEntry = useCallback((regionId: string, quantity: number | undefined) => {
		onPicked?.();
		form.setValue(`regionPlans.${index}.regionId`, regionId, { shouldDirty: true });
		form.setValue(`regionPlans.${index}.quantity`, quantity, { shouldDirty: true });
		void form.trigger();
	}, [form, index, onPicked]);

	const onRegionValueChange = useCallback((value: string) => {
		if (isOrganizationRegionId(value)) {
			setEntry(value, entryQuantity ?? 1);
			return;
		}
		const tiers = regionNameToLatencyToRegion[value] || {};
		const latencyOptions = Object.keys(tiers).sort(sortByNumberPrefix).reverse();
		const eligibleOptions = latencyOptions.filter(latency => isTierEligible(tiers[latency].id));
		const latency = pickLatencyDescription(
			eligibleOptions.length ? eligibleOptions : latencyOptions,
			selectedLatencyDescription,
		);
		setEntry((latency && tiers[latency]?.id) || '', undefined);
	}, [entryQuantity, isTierEligible, regionNameToLatencyToRegion, selectedLatencyDescription, setEntry]);

	const onLatencyValueChange = useCallback((value: string) => {
		const region = regionNameToLatencyToRegion[selectedRegionName]?.[value];
		if (region) {
			setEntry(region.id, undefined);
		}
	}, [regionNameToLatencyToRegion, selectedRegionName, setEntry]);

	const onRemoveClicked = useCallback(() => {
		fieldArray?.remove(index);
		void form.trigger();
	}, [fieldArray, form, index]);

	const resourcesRegion = useMemo(() => resolved ? regionAtQuantity(resolved, entryQuantity) : undefined, [
		entryQuantity,
		resolved,
	]);

	return (
		<div className="col-span-full grid min-w-0 gap-3 border-t border-border pt-4">
			<div className="grid min-w-0 gap-x-6 gap-y-2 sm:auto-cols-fr sm:grid-flow-col sm:grid-rows-[auto_auto_auto]">
				<FormField
					control={control}
					name={`regionPlans.${index}.regionId`}
					render={() => (
						<FormItem className="min-w-0 content-start sm:row-span-3 sm:grid-rows-subgrid">
							<FormLabel className="flex items-center gap-1.5">
								<MapPinIcon className="size-4 shrink-0" />
								Region {fieldArray.fields.length > 1 ? index + 1 : ''}
							</FormLabel>
							<FormControl>
								<Select
									value={organizationSelection?.id ?? selectedRegionName}
									onValueChange={onRegionValueChange}
									disabled={disabled || lockedToOrganizationRegion}
								>
									<SelectTrigger className="w-full">
										<SelectValue placeholder="Choose Region" />
									</SelectTrigger>
									<SelectContent>
										<SelectGroup>
											{showCustomGroup && <SelectLabel>Regions</SelectLabel>}
											{availableRegionNames.map((regionName) => {
												const allowed = isRegionAllowedByPlan(regionName);
												const hasRoom = regionHasRoom(regionName);
												return (
													<SelectItem key={regionName} value={regionName} disabled={!allowed || !hasRoom}>
														<span className="flex items-center gap-2">
															{regionName}
															{premiumOnlyRegions.regionNames.has(regionName) && <Badge>Premium</Badge>}
															{allowed && !hasRoom && <NoRoomHint />}
														</span>
													</SelectItem>
												);
											})}
										</SelectGroup>
										{showCustomGroup && (
											<SelectGroup>
												<SelectLabel>Custom regions</SelectLabel>
												{organizationRegions.map((region) => {
													const onAnotherRow = region.id !== entryRegionId && selectedRegionIds.includes(region.id);
													// Listed rather than hidden, so a region placed on the other provider is explained, not lost.
													const noDatacenters = region.instanceCount === 0;
													const outsideVoucher = !!grantRegionIds && !grantRegionIds.includes(region.id);
													return (
														<SelectItem
															key={region.id}
															value={region.id}
															disabled={onAnotherRow || noDatacenters || outsideVoucher}
														>
															<span className="flex items-center gap-2">
																{region.name}
																<Badge variant="secondary">Custom</Badge>
																{!region.active && <Badge variant="secondary">Inactive</Badge>}
																{noDatacenters && (
																	<span className="text-xs text-muted-foreground">
																		lists no {cloudProvider === 'linode' ? 'Linode' : 'GCP'} datacenters
																	</span>
																)}
																{outsideVoucher && (
																	<span className="text-xs text-muted-foreground">
																		not covered by the selected voucher
																	</span>
																)}
																{onAnotherRow && (
																	<span className="text-xs text-muted-foreground">
																		already on this cluster — change its units
																	</span>
																)}
															</span>
														</SelectItem>
													);
												})}
											</SelectGroup>
										)}
									</SelectContent>
								</Select>
							</FormControl>
							<FormMessage />
						</FormItem>
					)}
				/>

				{organizationSelection
					? (
						<>
							<div className="grid min-w-0 content-start gap-2 sm:row-span-3 sm:grid-rows-subgrid">
								<span className="text-sm leading-none font-medium">Datacenters per unit</span>
								<p className="font-mono text-sm leading-9">
									{organizationSelection.shape.length
										? describeShape(organizationSelection.shape)
										: 'No datacenters on this provider'}
								</p>
							</div>
							<FormField
								control={control}
								name={`regionPlans.${index}.quantity`}
								render={({ field }) => (
									<FormItem className="min-w-0 content-start sm:row-span-3 sm:grid-rows-subgrid">
										<FormLabel>Units</FormLabel>
										<FormControl>
											<UnitsInput
												value={field.value}
												onChange={value => {
													field.onChange(value);
													void form.trigger();
												}}
												onBlur={field.onBlur}
												name={field.name}
												inputRef={field.ref}
												disabled={disabled || !canUseCustomRegions}
											/>
										</FormControl>
										{/* One element: the subgrid has three rows, and a fourth child lands on top of the third. */}
										<div data-slot="units-notes" className="grid gap-1">
											<p className="text-xs text-muted-foreground">
												{pluralize(organizationSelection.instanceCount * (entryQuantity ?? 1), 'instance', 'instances')}
											</p>
											<FormMessage />
										</div>
									</FormItem>
								)}
							/>
						</>
					)
					: (
						<div className="grid min-w-0 content-start gap-2 sm:row-span-3 sm:grid-rows-subgrid">
							<label htmlFor={latencyId} className="text-sm leading-none font-medium">
								Estimated {isDedicated ? 'P95' : 'P90'} Latency, Distribution
							</label>
							<Select
								value={selectedLatencyDescription}
								onValueChange={onLatencyValueChange}
								disabled={disabled || !availableLatencyDescriptions?.length}
							>
								<SelectTrigger id={latencyId} className="w-full">
									<SelectValue placeholder="Choose Latency Tier" />
								</SelectTrigger>
								<SelectContent>
									<SelectGroup>
										{availableLatencyDescriptions.map((latencyDescription) => (
											<SelectItem
												key={latencyDescription}
												value={latencyDescription}
												disabled={!isLatencyAllowedByPlan(latencyDescription) || !latencyHasRoom(latencyDescription)}
											>
												<span className="flex items-center gap-2">
													{latencyDescription}
													{(() => {
														const id = regionNameToLatencyToRegion[selectedRegionName]?.[latencyDescription]?.id;
														return id && premiumOnlyRegions.regionIds.has(id) && <Badge>Premium</Badge>;
													})()}
													{isLatencyAllowedByPlan(latencyDescription) && !latencyHasRoom(latencyDescription) && (
														<NoRoomHint />
													)}
												</span>
											</SelectItem>
										))}
									</SelectGroup>
								</SelectContent>
							</Select>
						</div>
					)}
			</div>
			{!disabled && fieldArray.fields.length > 1 && !lockedToOrganizationRegion && (
				<div className="justify-self-end">
					<Button
						type="button"
						variant="destructiveOutline"
						size="sm"
						onClick={onRemoveClicked}
					>
						<TrashIcon /> <span className="sr-only">Remove</span>
					</Button>
				</div>
			)}
			<ResourcesPerInstance
				selectedPlan={selectedPlan}
				selectedRegion={resourcesRegion}
				usageScale={usageScale}
				isEnterprise={isEnterprise}
				cloudProvider={cloudProvider}
			/>
		</div>
	);
}
