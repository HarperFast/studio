import { TriangleAlertIcon } from 'lucide-react';
import { ComponentProps, ReactNode } from 'react';

// Always rendered, so screen readers already track the live region when the message arrives.
export function FormWarning(
	{ message, ...props }: Omit<ComponentProps<'p'>, 'children' | 'className'> & { message: ReactNode },
) {
	return (
		<p
			aria-live="polite"
			aria-atomic="true"
			className={message
				? 'flex items-start gap-1.5 text-sm text-amber-800 [overflow-wrap:anywhere] dark:text-yellow'
				: 'sr-only'}
			{...props}
		>
			{message && <TriangleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />}
			{message}
		</p>
	);
}
