import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ackNotification, unackNotification, useNotificationAcks } from '@/features/notifications/acks';
import { NotificationLink } from '@/features/notifications/components/NotificationLink';
import { useActiveNotices } from '@/features/notifications/hooks';
import { latestStep, type Notice, noticeSeverityConfig, stepOutcome } from '@/features/notifications/notices';
import { BellIcon, getWindowStatus, SEVERITY_ORDER } from '@/features/notifications/notificationHelpers';
import { useNow } from '@/hooks/useNow';
import { cn } from '@/lib/cn';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { Link } from '@tanstack/react-router';
import { type CSSProperties, useEffect, useMemo, useRef, useState } from 'react';

/** Under the bell's trigger, as wide as 24rem or the screen allows, and never past either edge of the screen. */
function panelPlacement(trigger: HTMLElement | null): CSSProperties {
	const rect = trigger?.getBoundingClientRect();
	const margin = 8;
	const width = Math.min(384, window.innerWidth - 2 * margin);
	const alignedRight = rect ? window.innerWidth - rect.right : margin;
	return {
		top: rect ? rect.bottom + margin : 72,
		right: Math.max(margin, Math.min(alignedRight, window.innerWidth - width - margin)),
		width,
	};
}

/**
 * The bell: a count of active notices not dismissed, and a panel of them in ordinary tab order (not a menu: its rows
 * hold links and buttons). It says it is still loading, that a read failed, or that it covers only some of the user's
 * organizations, and claims "all caught up" only once every read answered with nothing.
 */
export function NotificationBell() {
	const [open, setOpen] = useState(false);
	const trigger = useRef<HTMLButtonElement>(null);
	const [placement, setPlacement] = useState<CSSProperties>({});
	const { active, isLoading, failed, stale, settled, coverage, retry, retrying } = useActiveNotices();
	const acks = useNotificationAcks();
	const now = useNow();

	const count = active.filter((notice) => !acks.has(notice.ackKey)).length;
	// The bell reads at most ten organizations; with more, "all caught up" would claim what it never read.
	const partial = coverage.total > coverage.shown;

	// Placed as it opens; a window resized while it is open places it again.
	useEffect(() => {
		if (!open) { return; }
		// Across the navigation's breakpoint its trigger is hidden, and a panel pinned to nothing closes.
		const place = () =>
			trigger.current?.getClientRects().length
				? setPlacement(panelPlacement(trigger.current))
				: setOpen(false);
		window.addEventListener('resize', place);
		return () => window.removeEventListener('resize', place);
	}, [open]);

	// Not dismissed first, then by severity (most serious first).
	const ordered = useMemo(() => {
		return [...active].sort((a, b) => {
			const ackedA = acks.has(a.ackKey) ? 1 : 0;
			const ackedB = acks.has(b.ackKey) ? 1 : 0;
			if (ackedA !== ackedB) { return ackedA - ackedB; }
			return SEVERITY_ORDER[noticeSeverityConfig(a).severity] - SEVERITY_ORDER[noticeSeverityConfig(b).severity];
		});
	}, [active, acks]);

	return (
		<DialogPrimitive.Root
			open={open}
			modal={false}
			onOpenChange={(next) => {
				if (next) { setPlacement(panelPlacement(trigger.current)); }
				setOpen(next);
			}}
		>
			<DialogPrimitive.Trigger asChild>
				<Button
					ref={trigger}
					variant="ghost"
					size="icon"
					className="relative"
					data-notification-bell=""
					aria-label={count > 0 ? `Notifications (${count} not dismissed)` : 'Notifications'}
				>
					<BellIcon />
					{count > 0 && (
						<Badge
							variant="destructive"
							className="absolute -top-1 -right-1 h-4 min-w-4 justify-center rounded-full px-1 text-[10px] leading-none"
						>
							{count > 9 ? '9+' : count}
						</Badge>
					)}
				</Button>
			</DialogPrimitive.Trigger>
			<DialogPrimitive.Portal>
				<DialogPrimitive.Content
					aria-describedby={undefined}
					style={placement}
					className="fixed z-50 flex max-h-[calc(100vh-6rem-var(--notification-banner-height,0px))] flex-col rounded-md border bg-popover text-popover-foreground shadow-md focus:outline-none"
				>
					<div className="flex items-center justify-between gap-3 px-4 py-3">
						<DialogPrimitive.Title className="text-sm font-semibold">Notifications</DialogPrimitive.Title>
						{count > 0 && <span className="text-xs text-muted-foreground">{count} not dismissed</span>}
					</div>
					<div className="border-t border-border" />
					<div className="min-h-0 flex-1 overflow-y-auto">
						{/* An empty list that failed has its own retry below. */}
						{(ordered.length > 0 ? failed || stale : stale && !failed) && (
							<ReadProblem stale={!failed} onRetry={retry} retrying={retrying} />
						)}
						{ordered.length > 0
							? (
								<ul className="divide-y divide-border">
									{ordered.map((notification) => (
										<NotificationRow
											key={notification.key}
											notification={notification}
											acked={acks.has(notification.ackKey)}
											nowMs={now}
											onNavigate={() => setOpen(false)}
										/>
									))}
								</ul>
							)
							: isLoading
							? (
								<p role="status" className="px-4 py-8 text-center text-sm text-muted-foreground">
									Loading notifications…
								</p>
							)
							: failed
							? (
								<div className="space-y-3 px-4 py-6 text-center text-sm">
									<p>Notifications couldn't be loaded.</p>
									<Button type="button" size="sm" variant="outline" disabled={retrying} onClick={retry}>
										{retrying ? 'Retrying…' : 'Retry'}
									</Button>
								</div>
							)
							: settled
							? (
								<p className="px-4 py-8 text-center text-sm text-muted-foreground">
									{stale
										? 'Nothing new as of the last read.'
										: partial
										? `Nothing new from the ${coverage.shown} organizations shown.`
										: "You're all caught up."}
								</p>
							)
							: (
								<p role="status" className="px-4 py-8 text-center text-sm text-muted-foreground">
									Waiting to load notifications.
								</p>
							)}
					</div>
					{partial && (
						<p className="border-t border-border px-4 py-2 text-xs text-muted-foreground">
							Showing notices from {coverage.shown} of your {coverage.total}{' '}
							organizations. All notifications lists every one.
						</p>
					)}
					<div className="border-t border-border" />
					<Link
						to="/notifications"
						onClick={() => setOpen(false)}
						className="block px-4 py-3 text-center text-sm font-medium text-primary hover:underline dark:text-white"
					>
						View all notifications
					</Link>
				</DialogPrimitive.Content>
			</DialogPrimitive.Portal>
		</DialogPrimitive.Root>
	);
}

function ReadProblem({ stale, onRetry, retrying }: { stale: boolean; onRetry: () => void; retrying: boolean }) {
	return (
		<div className="flex items-center justify-between gap-3 border-b border-border bg-yellow/10 px-4 py-2 text-xs">
			<span>
				{stale
					? "Some notifications couldn't be refreshed; these are the last ones read."
					: "Some notifications couldn't be loaded."}
			</span>
			<Button type="button" size="sm" variant="outline" disabled={retrying} onClick={onRetry}>
				{retrying ? 'Retrying…' : 'Retry'}
			</Button>
		</div>
	);
}

function NotificationRow({
	notification,
	acked,
	nowMs,
	onNavigate,
}: {
	notification: Notice;
	acked: boolean;
	nowMs: number;
	onNavigate: () => void;
}) {
	const { Icon, iconClass } = noticeSeverityConfig(notification);
	const window = getWindowStatus(notification, nowMs);
	const step = latestStep(notification);
	const outcome = stepOutcome(step);
	const name = notification.title ?? notification.message;

	return (
		<li className={cn('flex gap-3 px-4 py-3', acked && 'opacity-55')}>
			<Icon aria-hidden="true" className={cn('mt-0.5 size-4 shrink-0', iconClass)} />
			<div className="min-w-0 flex-1">
				{notification.organization && (
					<p className="text-xs text-muted-foreground break-words">{notification.organization.name}</p>
				)}
				<p className="text-sm text-foreground break-words">{name}</p>
				{step && (
					<p className="mt-0.5 text-xs text-foreground/80 break-words">
						{outcome && <span className={cn('mr-1 font-medium', iconClass)}>{outcome.label}:</span>}
						{step.message}
					</p>
				)}
				<p className="mt-1 text-xs text-muted-foreground">{window.label}</p>
				<div className="mt-1 flex items-center gap-3 text-xs">
					<NotificationLink
						url={notification.url}
						onNavigate={onNavigate}
						accessibleName={name}
						className="font-medium text-primary hover:underline dark:text-white"
					/>
					<button
						type="button"
						aria-label={`${acked ? 'Restore' : 'Dismiss'}: ${name}`}
						className="text-muted-foreground hover:text-foreground"
						onClick={() => (acked ? unackNotification(notification.ackKey) : ackNotification(notification.ackKey))}
					>
						{acked ? 'Restore' : 'Dismiss'}
					</button>
				</div>
			</div>
		</li>
	);
}
