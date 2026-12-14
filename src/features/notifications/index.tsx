import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { ackNotification, unackNotification, useNotificationAcks } from '@/features/notifications/acks';
import { NoticeTimeline } from '@/features/notifications/components/NoticeTimeline';
import { NotificationLink } from '@/features/notifications/components/NotificationLink';
import { useNotices } from '@/features/notifications/hooks';
import type { Notice } from '@/features/notifications/notices';
import {
	getSeverityConfig,
	getWindowStatus,
	SEVERITY_ORDER,
	toMs,
	type WindowState,
} from '@/features/notifications/notificationHelpers';
import { useNow } from '@/hooks/useNow';
import { cn } from '@/lib/cn';
import { useMemo } from 'react';

const STATE_ORDER: Record<WindowState, number> = { active: 0, upcoming: 1, expired: 2 };

export function NotificationsCenter() {
	const { notices, isLoading, failed } = useNotices('all');
	const acks = useNotificationAcks();
	const now = useNow();

	const sorted = useMemo(() =>
		[...notices].sort((a, b) => {
			const stateA = STATE_ORDER[getWindowStatus(a, now).state];
			const stateB = STATE_ORDER[getWindowStatus(b, now).state];
			if (stateA !== stateB) { return stateA - stateB; }
			const severityDelta = SEVERITY_ORDER[getSeverityConfig(a.type).severity]
				- SEVERITY_ORDER[getSeverityConfig(b.type).severity];
			if (severityDelta !== 0) { return severityDelta; }
			// Most recently ending first within a group. Use MAX_SAFE_INTEGER (not Infinity) as the
			// open-ended fallback so two never-ending notices compare as 0, not NaN (unstable sort).
			const endA = toMs(a.endAt) ?? Number.MAX_SAFE_INTEGER;
			const endB = toMs(b.endAt) ?? Number.MAX_SAFE_INTEGER;
			return endB - endA;
		}), [notices, now]);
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

				{failed && (
					<p className="mt-4 text-sm text-muted-foreground">
						Some of your organizations' notices could not be loaded. Studio keeps trying.
					</p>
				)}
				<div className="mt-6 flex flex-col gap-3">
					{isLoading
						? <Skeleton className="h-24 w-full" />
						: sorted.length === 0
						? (
							<p className="rounded-md border border-border bg-card p-8 text-center text-sm text-muted-foreground dark:bg-black-dark">
								No notifications right now.
							</p>
						)
						: sorted.map((notification) => (
							<NotificationCard
								key={notification.key}
								notification={notification}
								acked={acks.has(notification.ackKey)}
								nowMs={now}
							/>
						))}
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
	const { Icon, iconClass, label, badgeVariant } = getSeverityConfig(notification.type);
	const window = getWindowStatus(notification, nowMs);

	return (
		<div
			className={cn(
				'flex gap-3 rounded-md border border-border bg-card p-4 dark:bg-black-dark',
				acked && 'opacity-60',
				window.state === 'expired' && 'opacity-70',
			)}
		>
			<Icon className={cn('mt-0.5 size-5 shrink-0', iconClass)} />
			<div className="min-w-0 flex-1">
				<div className="flex flex-wrap items-center gap-2">
					<Badge variant={badgeVariant}>{label}</Badge>
					{notification.organization && <Badge variant="outline">{notification.organization.name}</Badge>}
					{window.state !== 'active' && <Badge variant="outline" className="capitalize">{window.state}</Badge>}
					<span className="text-xs text-muted-foreground">{window.label}</span>
				</div>
				{notification.title && (
					<h2 className="mt-2 text-sm font-medium break-words text-foreground">{notification.title}</h2>
				)}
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
						className="font-medium text-primary hover:underline dark:text-white"
					/>
				</div>
			</div>
			<Button
				variant="ghost"
				size="sm"
				className="shrink-0 text-muted-foreground"
				onClick={() => (acked ? unackNotification(notification.ackKey) : ackNotification(notification.ackKey))}
			>
				{acked ? 'Undo' : 'Ignore'}
			</Button>
		</div>
	);
}
