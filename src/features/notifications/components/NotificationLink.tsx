import { parseNotificationLink } from '@/features/notifications/notificationHelpers';
import { Link } from '@tanstack/react-router';
import { ExternalLinkIcon } from 'lucide-react';
import { ReactNode } from 'react';

/**
 * Renders a notification's optional deep link. External URLs (any scheme) open in a new tab as a plain
 * anchor; internal paths use the router `Link` so they resolve through the app's hash history. Renders
 * nothing when there's no usable link.
 */
export function NotificationLink({
	url,
	className,
	children,
	onNavigate,
	accessibleName,
}: {
	url: string | null | undefined;
	className?: string;
	children?: ReactNode;
	/** What the link is about, so a list of "View details" links reads apart to a screen reader. */
	accessibleName?: string;
	/** Called after an internal navigation, e.g. to close the containing dropdown. */
	onNavigate?: () => void;
}) {
	const link = parseNotificationLink(url);
	if (!link) { return null; }

	if (link.kind === 'external') {
		return (
			<a
				href={link.href}
				target="_blank"
				rel="noreferrer noopener"
				className={className}
				aria-label={accessibleName ? `Learn more: ${accessibleName} (opens in a new tab)` : undefined}
			>
				{children ?? 'Learn more'}
				<ExternalLinkIcon className="inline size-3 ml-1 align-[-1px]" />
			</a>
		);
	}

	return (
		<Link
			to={link.href}
			className={className}
			onClick={onNavigate}
			aria-label={accessibleName ? `View details: ${accessibleName}` : undefined}
		>
			{children ?? 'View details'}
		</Link>
	);
}
