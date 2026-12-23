import { FormControl } from '@/components/ui/form/FormControl';
import { useLengthLimit } from '@/components/ui/form/useLengthLimit';
import { Input } from '@/components/ui/input';
import { ComponentProps } from 'react';

type LengthLimitedInputProps = ComponentProps<typeof Input> & { maxLength: number };

export function LengthLimitedInput(
	{ maxLength, onPaste, 'aria-describedby': describedBy, ...props }: LengthLimitedInputProps,
) {
	const { controlProps, inputProps, hint } = useLengthLimit(maxLength, onPaste);
	// Set on the input itself, it would replace the description, error and hint ids that FormControl joins.
	const controlDescribedBy = [controlProps['aria-describedby'], describedBy].filter(Boolean).join(' ') || undefined;

	return (
		<>
			<FormControl aria-describedby={controlDescribedBy}>
				<Input {...props} {...inputProps} />
			</FormControl>
			{hint}
		</>
	);
}
