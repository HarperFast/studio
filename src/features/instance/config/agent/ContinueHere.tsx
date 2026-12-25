import { ReactNode, useId } from 'react';

/** Asked before anything moves a session to this instance that may be another's. */
export function ContinueHere({ label, checked, onChange, children }: {
	label: string;
	checked: boolean;
	onChange: (checked: boolean) => void;
	children: ReactNode;
}) {
	const id = useId();
	return (
		<div className="flex flex-col gap-2 rounded-md border border-yellow p-3 text-sm">
			<p>{children}</p>
			<label htmlFor={id} className="flex items-start gap-2 font-medium">
				<input
					id={id}
					type="checkbox"
					className="mt-0.5 size-4 shrink-0"
					checked={checked}
					onChange={(event) => onChange(event.target.checked)}
				/>
				<span className="min-w-0 break-words">Continue this session on {label}</span>
			</label>
		</div>
	);
}
