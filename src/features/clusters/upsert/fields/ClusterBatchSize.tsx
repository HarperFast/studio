import { FormControl } from '@/components/ui/form/FormControl';
import { FormField } from '@/components/ui/form/FormField';
import { FormItem } from '@/components/ui/form/FormItem';
import { FormLabel } from '@/components/ui/form/FormLabel';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { UpsertClusterSchema } from '@/features/clusters/upsert/upsertClusterSchema';
import { CircleHelp } from 'lucide-react';
import type { UseFormReturn } from 'react-hook-form';
import type { z } from 'zod';

export function ClusterBatchSize({
	className,
	form,
	max,
}: {
	className?: string;
	form: UseFormReturn<z.infer<typeof UpsertClusterSchema>>;
	max: number;
}) {
	if (max <= 1) { return null; }
	return (
		<FormField
			control={form.control}
			name="batchSize"
			render={({ field }) => (
				<FormItem className={className}>
					<div className="flex items-center gap-1.5 pb-1">
						<FormLabel>Instances at a time</FormLabel>
						<Tooltip>
							<TooltipTrigger asChild>
								<button
									type="button"
									aria-label="About instances at a time"
									className="rounded-full text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
								>
									<CircleHelp className="size-3.5" aria-hidden="true" />
								</button>
							</TooltipTrigger>
							<TooltipContent className="max-w-xs text-left">
								More at a time finishes sooner, but leaves fewer instances serving while each batch updates. At most
								half the running instances.
							</TooltipContent>
						</Tooltip>
					</div>
					<Select
						value={String(Math.min(field.value ?? 1, max))}
						onValueChange={(next) => field.onChange(Number(next))}
					>
						<FormControl>
							<SelectTrigger className="w-[4.5rem]">
								<SelectValue />
							</SelectTrigger>
						</FormControl>
						<SelectContent>
							{Array.from({ length: max }, (_, index) => index + 1).map((size) => (
								<SelectItem key={size} value={String(size)}>{size}</SelectItem>
							))}
						</SelectContent>
					</Select>
				</FormItem>
			)}
		/>
	);
}
