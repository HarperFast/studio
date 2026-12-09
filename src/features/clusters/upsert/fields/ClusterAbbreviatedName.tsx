import { HostnamePreview } from '@/components/HostnamePreview';
import { FormField } from '@/components/ui/form/FormField';
import { FormItem } from '@/components/ui/form/FormItem';
import { FormLabel } from '@/components/ui/form/FormLabel';
import { FormMessage } from '@/components/ui/form/FormMessage';
import { LengthLimitedInput } from '@/components/ui/form/LengthLimitedInput';
import { specifiedAbbreviatedName, UpsertClusterSchema } from '@/features/clusters/upsert/upsertClusterSchema';
import { useId } from 'react';
import { UseFormReturn } from 'react-hook-form';
import { z } from 'zod';

export function ClusterAbbreviatedName({
	calculatedNames,
	disabled,
	form,
}: {
	calculatedNames: { suggestedAbbreviatedName: string; fullHostName: string };
	disabled?: boolean | undefined;
	form: UseFormReturn<z.infer<typeof UpsertClusterSchema>>;
}) {
	const labelId = useId();
	return (
		<>
			<FormField
				control={form.control}
				name="abbreviatedName"
				render={({ field }) => (
					<FormItem className="col-span-3">
						<FormLabel className="pb-1">Host Name</FormLabel>
						<LengthLimitedInput
							{...field}
							type="text"
							maxLength={specifiedAbbreviatedName.maxLength!}
							autoCapitalize="none"
							autoComplete="off"
							autoCorrect="off"
							placeholder={calculatedNames.suggestedAbbreviatedName}
							disabled={disabled}
						/>
						<FormMessage />
					</FormItem>
				)}
			/>
			<div className="col-span-3 grid min-w-0 gap-2">
				<p id={labelId} className="pb-1 text-sm leading-none font-medium">Full Host Name</p>
				<HostnamePreview
					className="h-9 gap-2 rounded-md border-input bg-muted/50 px-3 py-0 shadow-none"
					hostname={calculatedNames.fullHostName}
					testId="cluster-hostname-preview"
					labelledBy={labelId}
				/>
			</div>
		</>
	);
}
