import { Button } from '@/components/ui/button';
import { defaultOperationsApiPort } from '@/config/constants';
import { UpsertClusterSchemaType } from '@/features/clusters/upsert/upsertClusterSchema';
import { PlusIcon } from 'lucide-react';
import { useCallback } from 'react';
import { useFieldArray, UseFormReturn } from 'react-hook-form';
import { InstanceFormInputs } from './InstanceFormInputs';

interface ClusterInstancesProps {
	form: UseFormReturn<UpsertClusterSchemaType>;
	/** A grant's shape fixes how many instances it covers: rows stay editable but cannot be added or removed. */
	countSetByGrant?: boolean;
}

export function ClusterInstances({
	form,
	countSetByGrant = false,
}: ClusterInstancesProps) {
	const instancesFieldArray = useFieldArray({
		control: form.control,
		name: 'instances',
	});

	const onAddInstanceClick = useCallback(() => {
		instancesFieldArray.append({
			secure: 'true',
			fqdn: '',
			port: defaultOperationsApiPort,
		});
	}, [instancesFieldArray]);

	return (
		<>
			{instancesFieldArray.fields.map((field, index) => (
				<InstanceFormInputs
					control={form.control}
					fieldArray={instancesFieldArray}
					form={form}
					index={index}
					removable={!countSetByGrant}
					key={field.id}
				/>
			))}

			<div className="md:col-span-6 col-span-3">
				{countSetByGrant
					? (
						<p className="text-sm text-muted-foreground">
							The grant chosen above sets the number of instances. Choose “Don't use a grant” there to add or remove
							one.
						</p>
					)
					: (
						<Button
							type="button"
							variant="positiveOutline"
							onClick={onAddInstanceClick}
						>
							<PlusIcon />
							Add Instance
						</Button>
					)}
			</div>
		</>
	);
}
