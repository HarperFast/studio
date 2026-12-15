import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ackNotification, unackNotification, useNotificationAcks } from '@/features/notifications/acks';
import { NotificationLink } from '@/features/notifications/components/NotificationLink';
import { useActiveNotices } from '@/features/notifications/hooks';
import { latestStep, type Notice, noticeOutcome, noticeSeverityConfig } from '@/features/notifications/notices';
import { BellIcon, getWindowStatus, SEVERITY_ORDER } from '@/features/notifications/notificationHelpers';
import { useNow } from '@/hooks/useNow';
import { cn } from '@/lib/cn';
import { Link } from '@tanstack/react-router';
import { type CSSProperties, useEffect, useId, useMemo, useRef, useState } from 'react';

/**
 * Browsers without it (and jsdom) get a panel the button shows and hides, closed by Escape or a press outside it. Vite
 * builds for Chrome and Edge 111, Firefox 114 and Safari 16.4; the API arrived in Chrome and Edge 114, Firefox 125 and
 * Safari 17, so the versions in between take this panel.
 */
const POPOVER_API = typeof HTMLElement !== 'undefined' && 'showPopover' in HTMLElement.prototype;

/** Under the bell's trigger, as wide as 24rem or the screen allows, and never past either edge of the screen. */
function panelPlacement(trigger: HTMLElement | null): CSSProperties {
	const rect = trigger?.getBoundingClientRect();
	const margin = 8;
	const width = Math.min(384, window.innerWidth - 2 * margin);
	const alignedRight = rect ? window.innerWidth - rect.right : margin;
	return {
		inset: 'auto',
		margin: 0,
		top: rect ? rect.bottom + margin : 72,
		right: Math.max(margin, Math.min(alignedRight, window.innerWidth - width - margin)),
		width,
	};
}

/**
 * The bell: a count of active notices not dismissed, and a panel of them. The panel is a popover right after the
 * button, so it sits in ordinary tab order between the bell and the rest of the page (not a menu: its rows hold links
 * and buttons). It says it is still loading, that a read failed, or that it covers only some of the user's
 * organizations, and claims "all caught up" only once every read answered with nothing.
 */
export function NotificationBell() {
	const panelId = useId();
	const panel = useRef<HTMLDivElement>(null);
	const trigger = useRef<HTMLButtonElement>(null);
	const [open, setOpen] = useState(false);
	const [placement, setPlacement] = useState<CSSProperties>({});
	const { active, loading, failed, stale, settled, coverage, retry, retrying } = useActiveNotices();
	const acks = useNotificationAcks();
	const now = useNow();

	const count = active.filter((notice) => !acks.has(notice.ackKey)).length;
	// With an organization it didn't read, "all caught up" would claim what it never saw.
	const partial = coverage.total > coverage.shown;
	const close = () => {
		if (POPOVER_API) { panel.current?.hidePopover(); }
		setOpen(false);
	};

	useEffect(() => {
		if (!open) { return; }
		// The desktop and the mobile navigation each have a bell; across their breakpoint this one's trigger is hidden.
		const place = () => {
			if (trigger.current?.getClientRects().length) {
				setPlacement(panelPlacement(trigger.current));
			} else {
				panel.current?.hidePopover?.();
				setOpen(false);
			}
		};
		window.addEventListener('resize', place);
		return () => window.removeEventListener('resize', place);
	}, [open]);

	// What the browser's popover does on its own, for the panel that stands in for it: Escape closes it and takes focus
	// from the panel back to the bell, and a press outside the bell and the panel closes it.
	useEffect(() => {
		if (POPOVER_API || !open) { return; }
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== 'Escape') { return; }
			const focusInPanel = panel.current?.contains(document.activeElement) ?? false;
			setOpen(false);
			if (focusInPanel) { trigger.current?.focus(); }
		};
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target as Node;
			if (!panel.current?.contains(target) && !trigger.current?.contains(target)) { setOpen(false); }
		};
		document.addEventListener('keydown', onKeyDown);
		document.addEventListener('pointerdown', onPointerDown);
		return () => {
			document.removeEventListener('keydown', onKeyDown);
			document.removeEventListener('pointerdown', onPointerDown);
		};
	}, [open]);

	// Not dismissed first, then by severity (most serious first); a closed bell shows none of them.
	const ordered = useMemo(() => {
		if (!open) { return []; }
		return [...active].sort((a, b) => {
			const ackedA = acks.has(a.ackKey) ? 1 : 0;
			const ackedB = acks.has(b.ackKey) ? 1 : 0;
			if (ackedA !== ackedB) { return ackedA - ackedB; }
			return SEVERITY_ORDER[noticeSeverityConfig(a).severity] - SEVERITY_ORDER[noticeSeverityConfig(b).severity];
		});
	}, [open, active, acks]);

	return (
		<>
			<Button
				ref={trigger}
				variant="ghost"
				size="icon"
				className="relative"
				data-notification-bell=""
				popoverTarget={panelId}
				aria-expanded={open}
				aria-controls={panelId}
				aria-label={count > 0 ? `Notifications (${count} not dismissed)` : 'Notifications'}
				onClick={POPOVER_API ? undefined : () => {
					setPlacement(panelPlacement(trigger.current));
					setOpen((current) => !current);
				}}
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
			<div
				id={panelId}
				ref={panel}
				popover="auto"
				role="dialog"
				aria-label="Notifications"
				style={POPOVER_API ? placement : { ...placement, display: open ? 'flex' : 'none' }}
				onBeforeToggle={(event) => {
					if (event.newState === 'open') {
						setPlacement(panelPlacement(trigger.current));
						setOpen(true);
					}
				}}
				onToggle={(event) => setOpen(event.newState === 'open')}
				className="fixed z-50 max-h-[calc(100vh-6rem-var(--notification-banner-height,0px))] flex-col overflow-hidden rounded-md border bg-popover p-0 text-popover-foreground shadow-md [&:popover-open]:flex"
			>
				{open && (
					<>
						<div className="flex items-center justify-between gap-3 px-4 py-3">
							<h2 className="text-sm font-semibold">Notifications</h2>
							{count > 0 && <span className="text-xs text-muted-foreground">{count} not dismissed</span>}
						</div>
						<div className="border-t border-border" />
						<div className="min-h-0 flex-1 overflow-y-auto">
							{(ordered.length > 0 ? failed || stale : (stale && !failed) || (failed && loading)) && (
								<ReadProblem stale={!failed} onRetry={retry} retrying={retrying} />
							)}
							{/* A read still out, or an upgrade cycle's notice waiting on its organization's schedule, can add a row. */}
							{ordered.length > 0 && loading && (
								<p role="status" className="border-b border-border px-4 py-2 text-xs text-muted-foreground">
									Still loading some notifications…
								</p>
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
												onNavigate={close}
											/>
										))}
									</ul>
								)
								: loading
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
											? `Nothing new from the ${coverage.shown} ${
												coverage.shown === 1 ? 'organization' : 'organizations'
											} read.`
											: "You're all caught up."}
									</p>
								)
								: (
									<p role="status" className="px-4 py-8 text-center text-sm text-muted-foreground">
										Waiting to load notifications.
									</p>
								)}
						</div>
						{partial && !loading && (
							<p className="border-t border-border px-4 py-2 text-xs text-muted-foreground">
								Showing notices from {coverage.shown} of your {coverage.total} organizations.
								{coverage.beyond > 0 && ' All notifications reads more of them.'}
							</p>
						)}
						<div className="border-t border-border" />
						<Link
							to="/notifications"
							onClick={close}
							className="block px-4 py-3 text-center text-sm font-medium text-primary hover:underline dark:text-white"
						>
							View all notifications
						</Link>
					</>
				)}
			</div>
		</>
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
	const outcome = noticeOutcome(notification);
	const name = notification.title ?? notification.message;

	return (
		<li className={cn('flex gap-3 px-4 py-3', acked && 'opacity-55')}>
			<Icon aria-hidden="true" className={cn('mt-0.5 size-4 shrink-0', iconClass)} />
			<div className="min-w-0 flex-1">
				{notification.organization && (
					<p className="text-xs text-muted-foreground break-words">{notification.organization.name}</p>
				)}
				<p className="text-sm text-foreground break-words">{name}</p>
				{(outcome || step) && (
					<p className="mt-0.5 text-xs text-foreground/80 break-words">
						{outcome && <span className={cn('mr-1 font-medium', iconClass)}>{outcome.label}.</span>}
						{step?.message}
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
