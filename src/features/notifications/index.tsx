import { ShowMore, useShownCount } from '@/components/ShowMore';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { ackNotification, unackNotification, useNotificationAcks } from '@/features/notifications/acks';
import { EmailPreferences } from '@/features/notifications/components/EmailPreferences';
import { NoticeTimeline } from '@/features/notifications/components/NoticeTimeline';
import { NotificationLink } from '@/features/notifications/components/NotificationLink';
import { useNotices } from '@/features/notifications/hooks';
import { type Notice, noticeOutcome, noticeSeverityConfig } from '@/features/notifications/notices';
import {
	getWindowState,
	getWindowStatus,
	SEVERITY_ORDER,
	toMs,
	type WindowState,
} from '@/features/notifications/notificationHelpers';
import { useNow } from '@/hooks/useNow';
import { cn } from '@/lib/cn';
import { useMemo } from 'react';

const STATE_ORDER: Record<WindowState, number> = { active: 0, upcoming: 1, expired: 2 };
const NOTICES_STEP = 20;

export function NotificationsCenter() {
	const { notices, isLoading, failed, stale, settled, coverage, retry, retrying } = useNotices('all');
	const { unreadable } = coverage;
	const [shown, showMore] = useShownCount(NOTICES_STEP);
	const acks = useNotificationAcks();
	const now = useNow();

	const sorted = useMemo(() =>
		notices
			.map((notice) => ({
				notice,
				state: STATE_ORDER[getWindowState(notice, now)],
				severity: SEVERITY_ORDER[noticeSeverityConfig(notice).severity],
				// Use MAX_SAFE_INTEGER (not Infinity) as the open-ended fallback so two never-ending notices
				// compare as 0, not NaN (unstable sort).
				end: toMs(notice.endAt) ?? Number.MAX_SAFE_INTEGER,
			}))
			// Most recently ending first within a state and severity.
			.sort((a, b) => a.state - b.state || a.severity - b.severity || b.end - a.end)
			.map(({ notice }) => notice), [notices, now]);
	const hasOrganizationNotices = notices.some((notice) => notice.source === 'organization');

	return (
		<div className="mt-32 px-4 pt-4 md:px-12 min-h-[calc(100vh-(--spacing(32))-var(--notification-banner-height))]">
			<div className="max-w-3xl">
				<h1 className="text-2xl font-light">Notifications</h1>
				<p className="mt-2 text-sm text-muted-foreground">
					{hasOrganizationNotices
						? 'System-wide notices, and notices about your organizations and their clusters, such as automatic upgrades.'
						: 'System-wide notices, including maintenance windows and downstream provider incidents.'}
				</p>

				<EmailPreferences />
				{(failed || stale) && !isLoading && (
					<div
						role="status"
						className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-yellow/40 bg-yellow/10 px-3 py-2 text-sm"
					>
						<span>
							{failed
								? "Some notifications couldn't be loaded, so this list may be missing some."
								: "Some notifications couldn't be refreshed; those shown are the last ones read."}
						</span>
						<Button type="button" size="sm" variant="outline" disabled={retrying} onClick={retry}>
							{retrying ? 'Retrying…' : 'Retry'}
						</Button>
					</div>
				)}
				{unreadable > 0 && (
					<p className="mt-4 text-sm text-muted-foreground">
						{unreadable === 1 ? "One of your organizations' notices" : `${unreadable} of your organizations' notices`}
						{' '}
						can't be read with this sign-in, such as an organization that needs its single sign-on first.
					</p>
				)}
				<div className="mt-6 flex flex-col gap-3">
					{isLoading
						? <Skeleton role="status" aria-label="Loading notifications" className="h-24 w-full" />
						: sorted.length === 0
						? (
							<p className="rounded-md border border-border bg-card p-8 text-center text-sm text-muted-foreground dark:bg-black-dark">
								{failed
									? "Notifications couldn't be loaded."
									: settled
									? (stale
										? 'No notifications as of the last read.'
										: unreadable > 0
										? 'No notifications from the organizations read.'
										: 'No notifications right now.')
									: 'Waiting to load notifications.'}
							</p>
						)
						: sorted.slice(0, shown).map((notification) => (
							<NotificationCard
								key={notification.key}
								notification={notification}
								acked={acks.has(notification.ackKey)}
								nowMs={now}
							/>
						))}
					<ShowMore shown={shown} total={sorted.length} step={NOTICES_STEP} noun="notifications" onMore={showMore} />
					{hasOrganizationNotices && (
						<p className="text-xs text-muted-foreground">
							Each organization's 50 most recently changed notices are listed.
						</p>
					)}
				</div>
			</div>
		</div>
	);
}

function NotificationCard({
	notification,
	acked,
	nowMs,
}: {
	notification: Notice;
	acked: boolean;
	nowMs: number;
}) {
	const { Icon, iconClass, label, badgeVariant } = noticeSeverityConfig(notification);
	// The timeline shows only its latest steps at first; a failure before them still heads the card.
	const outcome = noticeOutcome(notification);
	const window = getWindowStatus(notification, nowMs);
	const name = notification.title ?? notification.message;

	return (
		<div
			className={cn(
				'flex gap-3 rounded-md border border-border bg-card p-4 dark:bg-black-dark',
				acked && 'opacity-60',
				window.state === 'expired' && 'opacity-70',
			)}
		>
			<Icon aria-hidden="true" className={cn('mt-0.5 size-5 shrink-0', iconClass)} />
			<div className="min-w-0 flex-1">
				<div className="flex flex-wrap items-center gap-2">
					<Badge variant={badgeVariant}>{label}</Badge>
					{notification.organization && (
						<Badge variant="outline" className="max-w-full" title={notification.organization.name}>
							<span className="truncate">{notification.organization.name}</span>
						</Badge>
					)}
					{window.state !== 'active' && <Badge variant="outline" className="capitalize">{window.state}</Badge>}
					<span className="text-xs text-muted-foreground">{window.label}</span>
				</div>
				{notification.title && (
					<h2 className="mt-2 text-sm font-medium break-words text-foreground">{notification.title}</h2>
				)}
				{outcome && <p className={cn('mt-1 text-sm font-medium', iconClass)}>{outcome.label}.</p>}
				{/* Central manager writes an organization notice's message as lines. */}
				<p
					className={cn(
						'text-sm break-words text-foreground',
						notification.source === 'organization' && 'whitespace-pre-line',
						notification.title ? 'mt-1' : 'mt-2',
					)}
				>
					{notification.message}
				</p>
				{notification.timeline.length > 0 && <NoticeTimeline steps={notification.timeline} />}
				<div className="mt-2 flex items-center gap-4 text-sm">
					<NotificationLink
						url={notification.url}
						accessibleName={name}
						className="font-medium text-primary hover:underline dark:text-white"
					/>
				</div>
			</div>
			<Button
				variant="ghost"
				size="sm"
				className="shrink-0 text-muted-foreground"
				aria-label={`${acked ? 'Restore' : 'Dismiss'}: ${name}`}
				onClick={() => (acked ? unackNotification(notification.ackKey) : ackNotification(notification.ackKey))}
			>
				{acked ? 'Restore' : 'Dismiss'}
			</Button>
		</div>
	);
}
