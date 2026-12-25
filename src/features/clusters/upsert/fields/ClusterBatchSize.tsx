import { FormField } from '@/components/ui/form/FormField';
import { InstancesAtATime } from '@/features/clusters/components/InstancesAtATime';
import type { UpsertClusterSchemaType } from '@/features/clusters/upsert/upsertClusterSchema';
import type { UseFormReturn } from 'react-hook-form';

export function ClusterBatchSize({
	className,
	form,
	max,
}: {
	className?: string;
	form: UseFormReturn<UpsertClusterSchemaType>;
	max: number;
}) {
	if (max <= 1) { return null; }
	return (
		<FormField
			control={form.control}
			name="batchSize"
			render={({ field }) => (
				<InstancesAtATime className={className} value={field.value ?? 1} max={max} onChange={field.onChange} />
			)}
		/>
	);
}
