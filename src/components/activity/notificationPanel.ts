import type { DropdownMenuContent } from '@/components/ui/dropdownMenu';
import type { ComponentProps } from 'react';

/** `waiting` is the badge's number: notices and outcomes nobody has dealt with yet. */
export function notificationBellLabel(waiting: number, running: number): string {
	const counts = [waiting > 0 && `${waiting} unread`, running > 0 && `${running} in progress`].filter(Boolean);
	return counts.length ? `Notifications (${counts.join(', ')})` : 'Notifications';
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
