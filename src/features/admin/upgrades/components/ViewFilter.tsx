import { Button } from '@/components/ui/button';

/** Which rows of a list to show, as a row of toggle buttons. */
export function ViewFilter<T extends string>({ label, value, options, onChange }: {
	label: string;
	value: T;
	options: ReadonlyArray<readonly [T, string]>;
	onChange: (value: T) => void;
}) {
	return (
		<div role="group" aria-label={label} className="flex flex-wrap gap-1">
			{options.map(([option, text]) => (
				<Button
					key={option}
					variant={option === value ? 'secondary' : 'ghost'}
					size="sm"
					aria-pressed={option === value}
					onClick={() => onChange(option)}
				>
					{text}
				</Button>
			))}
		</div>
	);
}
