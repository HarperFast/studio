import { Badge } from '@/components/ui/badge';
import { FormControl } from '@/components/ui/form/FormControl';
import { FormField } from '@/components/ui/form/FormField';
import { FormItem } from '@/components/ui/form/FormItem';
import { FormMessage } from '@/components/ui/form/FormMessage';
import { useFormField } from '@/components/ui/form/useFormField';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { UnitsInput } from '@/features/clusters/upsert/components/UnitsInput';
import { cn } from '@/lib/cn';
import { pluralize } from '@/lib/pluralize';
import { ControllerRenderProps, useFormContext, useWatch } from 'react-hook-form';
import { DescribedRefusal } from './describeScheduleRefusal';
import { RegionRow, sameSizeTierLabel, targetInstances } from './regionCapacity';
import { ScheduleFormValues } from './scheduleDraft';

const instances = (count: number | undefined) => count === undefined ? '—' : pluralize(count, 'instance', 'instances');

const COLUMNS = 'sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.3fr)_minmax(0,1fr)]';

// From `sm` up, each cell takes the admin tables' inset (`TABLE_CELL_INSET`) so the first and last columns don't sit
// flush with the rows' rules; below it, each region is a card with the same inset.
function Cell({ label, children }: { label: string; children: React.ReactNode }) {
	return (
		<div className="grid content-start gap-1 sm:px-3 sm:py-2">
			<span className="text-xs font-medium text-muted-foreground sm:sr-only">{label}</span>
			{children}
		</div>
	);
}

function UnitsCell({ row, field }: {
	row: RegionRow;
	field: ControllerRenderProps<ScheduleFormValues, `targets.${number}.quantity`>;
}) {
	const { error, formItemId, formMessageId } = useFormField();
	return (
		<UnitsInput
			value={field.value}
			onChange={field.onChange}
			onBlur={field.onBlur}
			name={field.name}
			inputRef={field.ref}
			disabled={false}
			min={row.currentQuantity}
			inputProps={{
				'id': formItemId,
				'aria-label': `Units after scale-up in ${row.name}`,
				'aria-describedby': error ? formMessageId : undefined,
				'aria-invalid': !!error,
			}}
		/>
	);
}

/**
 * One row per region the cluster runs in, the changed ones first (`order`, fixed when the draft opened so rows don't
 * move under the pointer). A row's region is fixed: a catalog region takes its current tier or a larger one of the
 * same family, an organization region takes at least its current units.
 */
export function RegionTargets({ rows, order, oldReturns, refusal }: {
	rows: readonly RegionRow[];
	order: readonly number[];
	/** Re-plan: each region's return size as saved, by row key, shown beside the one it would return to now. */
	oldReturns: ReadonlyMap<string, number> | null;
	refusal: DescribedRefusal | null;
}) {
	const form = useFormContext<ScheduleFormValues>();
	const [targets, afterBusyPeriod] = useWatch({ control: form.control, name: ['targets', 'afterBusyPeriod'] });
	const rootError = form.formState.errors.targets?.root?.message;
	const regionId = refusal?.regionId;
	const idRows = regionId
		? rows.filter((row) => row.currentRegionId === regionId || row.tiers.some((tier) => tier.regionId === regionId))
		: [];
	// A label counts only when no id matched, and only if one row has it: a shared label stays with the whole table.
	const namedRows = regionId && !idRows.length ? rows.filter((row) => row.name === regionId) : [];
	const refusedRows = idRows.length ? idRows : namedRows.length === 1 ? namedRows : [];
	const rowRefusal = (row: RegionRow) => refusedRows.includes(row) ? refusal : null;
	const unplacedRefusal = refusal && !rows.some((row) => rowRefusal(row)) ? refusal : null;

	return (
		<div className="grid gap-3">
			<div
				aria-hidden="true"
				className={`hidden border-b border-grey-700 text-xs font-medium text-muted-foreground sm:grid ${COLUMNS} [&>span]:flex [&>span]:h-10 [&>span]:items-center [&>span]:px-3`}
			>
				<span>Region</span>
				<span>Current capacity</span>
				<span>Capacity after scale-up</span>
				<span>Capacity after scale-down</span>
			</div>
			<ul className="grid gap-3 sm:gap-0">
				{order.map((index) => {
					const row = rows[index];
					const target = targets[index];
					const planned = targetInstances(row, target);
					const twinLabel = sameSizeTierLabel(row, target);
					const nameId = `scheduled-region-${index}`;
					const placedRefusal = rowRefusal(row);
					return (
						<li
							key={row.key}
							role="group"
							aria-labelledby={nameId}
							className={`grid gap-3 rounded-lg border px-3 py-2 sm:items-start sm:gap-0 sm:rounded-none sm:border-0 sm:border-b sm:border-grey-700 sm:p-0 sm:last:border-b-0 ${COLUMNS}`}
						>
							<Cell label="Region">
								<span className="flex flex-wrap items-center gap-2">
									<span id={nameId} className="font-medium">{row.name}</span>
									{row.kind === 'organization' && <Badge variant="secondary">Custom</Badge>}
								</span>
							</Cell>
							<Cell label="Current capacity">
								<span className="text-sm">
									{row.kind === 'organization'
										? pluralize(row.currentQuantity ?? 1, 'unit', 'units')
										: instances(row.currentInstances)}
									<span className="block text-muted-foreground">
										{row.kind === 'organization'
											? instances(row.currentInstances)
											: row.tiers.find((tier) => tier.regionId === row.currentRegionId)?.label}
									</span>
								</span>
							</Cell>
							<Cell label="Capacity after scale-up">
								{row.kind === 'organization'
									? (
										<FormField
											control={form.control}
											name={`targets.${index}.quantity`}
											render={({ field }) => (
												<FormItem className="gap-1">
													<UnitsCell row={row} field={field} />
													<span className="text-sm text-muted-foreground">{instances(planned)}</span>
													<FormMessage />
												</FormItem>
											)}
										/>
									)
									: (
										<FormField
											control={form.control}
											name={`targets.${index}.regionId`}
											render={({ field }) => (
												<FormItem className="gap-1">
													<Select
														value={field.value}
														onValueChange={(value) => {
															field.onChange(value);
															void form.trigger(`targets.${index}.regionId`);
														}}
													>
														<FormControl>
															<SelectTrigger
																ref={field.ref}
																// Two lines when the latency names the tier, so a narrow column can't cut off what tells it apart.
																className={cn(
																	'w-full',
																	twinLabel && 'h-auto min-h-9 text-left *:data-[slot=select-value]:whitespace-normal!',
																)}
																aria-label={`Capacity after scale-up in ${row.name}`}
															>
																<SelectValue>
																	{instances(planned)}
																	{twinLabel && (
																		<>
																			{' '}
																			<span className="block text-xs text-muted-foreground">{twinLabel}</span>
																		</>
																	)}
																</SelectValue>
															</SelectTrigger>
														</FormControl>
														<SelectContent>
															{row.tiers.map((tier) => (
																<SelectItem key={tier.regionId} value={tier.regionId}>
																	{instances(tier.instances)}{' '}
																	<span className="text-muted-foreground">{tier.label}</span>
																</SelectItem>
															))}
														</SelectContent>
													</Select>
													<FormMessage />
												</FormItem>
											)}
										/>
									)}
								{placedRefusal && <p className="text-destructive text-sm">{placedRefusal.message}</p>}
							</Cell>
							<Cell label="Capacity after scale-down">
								<span className="text-sm">
									{afterBusyPeriod === 'keep'
										? `No scale-down: stays at ${instances(planned)}`
										: oldReturns
										? `${oldReturns.get(row.key) ?? '—'} → ${instances(row.currentInstances)}`
										: instances(row.currentInstances)}
								</span>
								{oldReturns && afterBusyPeriod !== 'keep' && (
									<span className="text-xs text-muted-foreground">Saved return → return now</span>
								)}
							</Cell>
						</li>
					);
				})}
			</ul>
			{rootError && <p className="text-destructive text-sm">{rootError}</p>}
			{unplacedRefusal && <p className="text-destructive text-sm">{unplacedRefusal.message}</p>}
		</div>
	);
}
