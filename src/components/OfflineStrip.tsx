import { getSeverityConfig } from '@/features/notifications/notificationHelpers';
import { cn } from '@/lib/cn';
import { WifiOffIcon } from 'lucide-react';

/** Leaves by itself when the connection is back, so it has no dismiss button. */
export function OfflineStrip() {
	const { iconClass, bannerClass } = getSeverityConfig('info');
	return (
		<div className={cn('flex items-start gap-3 border-t px-4 py-3 md:px-12', bannerClass)}>
			<WifiOffIcon className={cn('mt-0.5 size-5 shrink-0', iconClass)} />
			<p className="min-w-0 flex-1 text-sm text-foreground">
				You&rsquo;re offline. Changes may not save, and what you see may be out of date, until you&rsquo;re back online.
			</p>
		</div>
	);
}
