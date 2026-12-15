// Radix Select can't be driven in jsdom. Tests mock '@/components/ui/select' with this module: a native <select>
// carrying the trigger's id, so a <Label htmlFor> still names it and `fireEvent.change` reaches `onValueChange`.
import { Children, isValidElement, ReactElement, ReactNode } from 'react';

export const SelectTrigger = (_props: { id?: string; className?: string; children?: ReactNode }) => null;
export const SelectValue = (_props: { placeholder?: string }) => null;
export const SelectContent = ({ children }: { children?: ReactNode }) => <>{children}</>;
export function SelectItem({ value, children }: { value: string; children?: ReactNode }) {
	// As Radix does: an empty value is reserved for showing the placeholder.
	if (value === '') { throw new Error('A <Select.Item /> must have a value prop that is not an empty string.'); }
	return <option value={value}>{children}</option>;
}

export function Select({ value, disabled, onValueChange, children }: {
	value?: string;
	disabled?: boolean;
	onValueChange?: (value: string) => void;
	children?: ReactNode;
}) {
	const parts = Children.toArray(children).filter(isValidElement) as ReactElement<{ id?: string }>[];
	const trigger = parts.find((part) => part.type === SelectTrigger);
	const content = parts.find((part) => part.type === SelectContent);
	return (
		<select
			id={trigger?.props.id}
			value={value}
			disabled={disabled}
			onChange={(event) => onValueChange?.(event.target.value)}
		>
			{content}
		</select>
	);
}
