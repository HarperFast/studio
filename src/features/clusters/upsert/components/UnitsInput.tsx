import { Input } from '@/components/ui/input';
import { ComponentProps, Ref, useState } from 'react';
import { MAX_REGION_PLAN_QUANTITY } from '../lib/regionLookup';

// The box may sit empty while the number is being retyped: the form only learns a value the box can
// hold, and an empty box on blur falls back to the last one, so no error flashes mid-edit.
export function UnitsInput({ value, onChange, onBlur, name, inputRef, disabled, min = 1, inputProps }: {
	value: number | undefined;
	onChange: (value: number) => void;
	onBlur: () => void;
	name: string;
	inputRef: Ref<HTMLInputElement>;
	disabled: boolean;
	/** The spinner's floor. A smaller number typed in still reaches the form, whose validation explains it. */
	min?: number;
	inputProps?: Pick<ComponentProps<'input'>, 'id' | 'aria-label' | 'aria-describedby' | 'aria-invalid'>;
}) {
	const [draft, setDraft] = useState<string | null>(null);
	return (
		<Input
			{...inputProps}
			type="number"
			inputMode="numeric"
			min={min}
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
