import type { DropdownMenuContent } from '@/components/ui/dropdownMenu';
import type { ComponentProps } from 'react';

export function notificationBellLabel(notDismissed: number, running: number, name = 'Notifications'): string {
	const counts = [notDismissed > 0 && `${notDismissed} not dismissed`, running > 0 && `${running} in progress`].filter(
		Boolean,
	);
	return counts.length ? `${name} (${counts.join(', ')})` : name;
}

/**
 * Radix's menu keeps Tab for itself and tells screen readers it holds menu items. The bell's panel holds text, links
 * and buttons, so it is a dialog that Tab moves through.
 */
export const notificationPanelProps = {
	'role': 'dialog',
	'aria-label': 'Notifications',
	'aria-labelledby': undefined,
	'aria-orientation': undefined,
	'onKeyDownCapture': (event) => {
		if (event.key === 'Tab') {
			event.stopPropagation();
		}
	},
} satisfies ComponentProps<typeof DropdownMenuContent>;
