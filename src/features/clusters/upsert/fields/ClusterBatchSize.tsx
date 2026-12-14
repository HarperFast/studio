import { FormField } from '@/components/ui/form/FormField';
import { FormItem } from '@/components/ui/form/FormItem';
import { UpdateBatchSizeSelect } from '@/features/cluster/components/UpdateBatchSizeSelect';
import { UpsertClusterSchema } from '@/features/clusters/upsert/upsertClusterSchema';
import { useId } from 'react';
import { UseFormReturn } from 'react-hook-form';
import { z } from 'zod';

export function ClusterBatchSize({
	className,
	form,
	max,
}: {
	className?: string;
	form: UseFormReturn<z.infer<typeof UpsertClusterSchema>>;
	max: number;
}) {
	const id = useId();
	if (max <= 1) { return null; }
	return (
		<FormField
			control={form.control}
			name="batchSize"
			render={({ field }) => (
				<FormItem className={className}>
					<UpdateBatchSizeSelect
						id={id}
						max={max}
						value={Math.min(field.value ?? 1, max)}
						onChange={field.onChange}
					/>
				</FormItem>
			)}
		/>
	);
}
