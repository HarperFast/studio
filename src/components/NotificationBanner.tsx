import { ackNotification } from '@/features/notifications/acks';
import { NotificationLink } from '@/features/notifications/components/NotificationLink';
import { useUnackedActiveNotices } from '@/features/notifications/hooks';
import { latestStep, type Notice, noticeOutcome, noticeSeverityConfig } from '@/features/notifications/notices';
import { SEVERITY_ORDER } from '@/features/notifications/notificationHelpers';
import { cn } from '@/lib/cn';
import { publishHeightAs } from '@/lib/publishHeightAs';
import { Link } from '@tanstack/react-router';
import { XIcon } from 'lucide-react';
import { useEffect, useRef } from 'react';

export const BANNER_HEIGHT_VAR = '--notification-banner-height';
const publishBannerHeight = publishHeightAs(BANNER_HEIGHT_VAR);

/** The banner shows the most serious notices up to this many; the rest are a count and a link. */
const BANNER_STRIPS = 3;

/**
 * Full-width banner for active, un-acknowledged notifications — the "hey, look at me" surface for
 * system-wide notices (#1259) and the user's organizations' notices, each with its worst outcome and latest step. Dismissing a strip acknowledges it (localStorage), so it drops from
 * the banner and the bell badge but stays visible in the notification center.
 *
 * Anchored to the bottom of the viewport: Studio's chrome hardcodes the top band (fixed header at
 * top-0, sub-nav bars at top-20, page content at mt-32), so a top banner would require offsetting
 * every page. A bottom bar is robust on every route and never hides the primary navigation.
 *
 * Opaque under the severity tint, which is translucent and would let the page's text show through.
 */
export function NotificationBanner() {
	const unacked = useUnackedActiveNotices();
	// The dismissed strip leaves the page: once it has, focus goes on to the strip now in its place, else to the bell.
	const focusAfter = useRef<{ ackKey: string; index: number } | null>(null);
	useEffect(() => {
		const pending = focusAfter.current;
		if (!pending || unacked.some((notice) => notice.ackKey === pending.ackKey)) { return; }
		focusAfter.current = null;
		const buttons = document.querySelectorAll<HTMLButtonElement>('[data-notification-banner] button[data-dismiss]');
		// The desktop and the mobile navigation each have a bell; one of them is hidden.
		const bell = [...document.querySelectorAll<HTMLButtonElement>('[data-notification-bell]')].find((button) =>
			button.getClientRects().length > 0
		);
		(buttons[Math.min(pending.index, buttons.length - 1)] ?? bell)?.focus();
	});
	if (unacked.length === 0) { return null; }

	const ordered = [...unacked].sort((a, b) =>
		SEVERITY_ORDER[noticeSeverityConfig(a).severity] - SEVERITY_ORDER[noticeSeverityConfig(b).severity]
	);
	const shown = ordered.slice(0, BANNER_STRIPS);
	const more = ordered.length - shown.length;
	// Interrupt the screen reader for a critical notice (outage, failed upgrade), but stay polite otherwise.
	const hasCritical = shown.some((notification) => noticeSeverityConfig(notification).severity === 'critical');

	const dismiss = (notification: Notice, index: number) => {
		focusAfter.current = { ackKey: notification.ackKey, index };
		ackNotification(notification.ackKey);
	};

	return (
		<>
			{/* Reserves the banner's height at the end of the page, so a long page can scroll clear of it. */}
			<div aria-hidden="true" className="h-(--notification-banner-height)" />
			<div
				ref={publishBannerHeight}
				data-notification-banner=""
				role="region"
				aria-label="System notifications"
				aria-live={hasCritical ? 'assertive' : 'polite'}
				className="fixed inset-x-0 bottom-0 z-50 flex max-h-[50vh] flex-col overflow-y-auto bg-background shadow-[0_-2px_12px_rgba(0,0,0,0.12)]"
			>
				{shown.map((notification, index) => (
					<BannerStrip
						key={notification.key}
						notification={notification}
						onDismiss={() => dismiss(notification, index)}
					/>
				))}
				{more > 0 && (
					<p className="border-t px-4 py-2 text-sm md:px-12">
						{more} more not dismissed.{' '}
						<Link to="/notifications" className="font-medium underline underline-offset-2">
							View all notifications
						</Link>
					</p>
				)}
			</div>
		</>
	);
}

function BannerStrip({ notification, onDismiss }: { notification: Notice; onDismiss: () => void }) {
	const { Icon, iconClass, bannerClass } = noticeSeverityConfig(notification);
	const step = latestStep(notification);
	const outcome = noticeOutcome(notification);
	const name = notification.title ?? notification.message;

	return (
		<div className={cn('flex items-start gap-3 border-t px-4 py-3 md:px-12', bannerClass)}>
			<Icon aria-hidden="true" className={cn('mt-0.5 size-5 shrink-0', iconClass)} />
			<div className="min-w-0 flex-1 text-sm text-foreground">
				{notification.organization
					? (
						<span className="break-words">
							<span className="font-medium">
								{notification.organization.name}: {name}
							</span>
							{outcome && <span className={cn('ml-1 font-medium', iconClass)}>{outcome.label}.</span>}
							{step && <span>{` ${step.message}`}</span>}
						</span>
					)
					: <span className="break-words">{notification.message}</span>}
				<NotificationLink
					url={notification.url}
					accessibleName={name}
					className="ml-2 font-medium whitespace-nowrap underline underline-offset-2"
				/>
			</div>
			<button
				type="button"
				data-dismiss=""
				aria-label={`Dismiss: ${name}`}
				onClick={onDismiss}
				className="-my-1 shrink-0 rounded p-1.5 hover:bg-foreground/10"
			>
				<XIcon className="size-4" />
			</button>
		</div>
	);
}
