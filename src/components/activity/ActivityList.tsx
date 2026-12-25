import { Button } from '@/components/ui/button';
import { useNow } from '@/hooks/useNow';
import {
	type Activity,
	type ActivityProgress,
	type ActivityState,
	dismissActivity,
	requestCancel,
} from '@/lib/activity/activityStore';
import { activityStateLabel } from '@/lib/activity/activityText';
import { cn } from '@/lib/cn';
import { formatRelativeTime } from '@/lib/timeText';
import { BanIcon, CircleAlertIcon, CircleCheckIcon, CircleHelpIcon, LoaderCircleIcon, XIcon } from 'lucide-react';
import { type RefObject, useLayoutEffect, useRef } from 'react';

export const STATE_ICONS: Record<ActivityState, { Icon: typeof BanIcon; className: string }> = {
	running: { Icon: LoaderCircleIcon, className: 'animate-spin motion-reduce:animate-none text-muted-foreground' },
	succeeded: { Icon: CircleCheckIcon, className: 'text-green-700 dark:text-green' },
	failed: { Icon: CircleAlertIcon, className: 'text-destructive' },
	cancelled: { Icon: BanIcon, className: 'text-muted-foreground' },
	unknown: { Icon: CircleHelpIcon, className: 'text-orange-700 dark:text-orange-400' },
};

interface ActivityListProps {
	activities: readonly Activity[];
	label: string;
	className?: string;
	onNavigate?: () => void;
}

/** The group stays mounted when empty, so focus has somewhere to go once the last row is dismissed. */
export function ActivityList({ activities, label, className, onNavigate }: ActivityListProps) {
	const group = useRef<HTMLDivElement>(null);
	return (
		<div ref={group} role="group" aria-label={label} tabIndex={-1} className="outline-none">
			{activities.length > 0 && (
				<ul className={cn('divide-y divide-border', className)}>
					{activities.map((activity) => (
						<ActivityRow
							key={activity.id}
							activity={activity}
							onNavigate={onNavigate}
							onDismiss={() => {
								group.current?.focus();
								dismissActivity(activity.id);
							}}
						/>
					))}
				</ul>
			)}
		</div>
	);
}

function ActivityRow(
	{ activity, onNavigate, onDismiss }:
		& { activity: Activity; onDismiss: () => void }
		& Pick<ActivityListProps, 'onNavigate'>,
) {
	const { title, state, detail, serverMessage, progress, cancel, endedAt, page } = activity;
	const { Icon, className: iconClass } = STATE_ICONS[state];
	const row = useRef<HTMLLIElement>(null);
	return (
		<li ref={row} tabIndex={-1} className="flex gap-3 px-4 py-3 outline-none">
			<Icon aria-hidden="true" className={cn('mt-0.5 size-4 shrink-0', iconClass)} />
			<div className="min-w-0 flex-1 text-sm">
				<div className="flex flex-wrap items-baseline gap-x-3">
					<p className="min-w-0 break-words text-foreground">
						<span className="font-medium">{title}</span>
						<span className="text-muted-foreground">
							{' · '}
							{activityStateLabel(activity)}
						</span>
					</p>
					{endedAt && <EndedAt at={endedAt} />}
				</div>
				{detail && <p className="mt-0.5 break-words whitespace-pre-line text-foreground">{detail}</p>}
				{serverMessage && (
					<p className="mt-0.5 break-words whitespace-pre-line text-muted-foreground">{serverMessage}</p>
				)}
				{progress && <ActivityProgressBar title={title} progress={progress} />}
				{cancel && <CancelButton activity={activity} leaveFocusOn={row} className="mt-2" />}
				<p className="mt-1 text-xs">
					{/* Not a router Link, which would encode the path again and read a `$` in it as a parameter. */}
					<a
						href={`#${page}`}
						onClick={onNavigate}
						aria-label={`Go to page: ${title}`}
						className="font-medium text-primary hover:underline dark:text-white"
					>
						Go to page
					</a>
				</p>
			</div>
			{state !== 'running' && (
				<Button
					variant="ghost"
					size="icon"
					className="-my-1 -mr-2 shrink-0 text-muted-foreground"
					aria-label={`Dismiss: ${title}`}
					title="Dismiss"
					onClick={onDismiss}
				>
					<XIcon />
				</Button>
			)}
		</li>
	);
}

function EndedAt({ at }: { at: number }) {
	return <p className="text-xs text-muted-foreground">{formatRelativeTime(new Date(at), Math.max(useNow(), at))}</p>;
}

/** For a button that can leave while it has focus. The browser would send focus back to the top of the page. */
export function useLeaveFocusOn(place: RefObject<HTMLElement | null>): RefObject<HTMLButtonElement | null> {
	const button = useRef<HTMLButtonElement>(null);
	useLayoutEffect(() => {
		const element = button.current;
		return () => {
			if (element && element.ownerDocument.activeElement === element) {
				place.current?.focus();
			}
		};
	}, [place]);
	return button;
}

/**
 * Away from Dismiss and Hide, and never turned into one: a press landing just as the work ends would put away a result
 * nobody has read.
 */
export function CancelButton(
	{ activity, leaveFocusOn, className }: {
		activity: Activity;
		leaveFocusOn: RefObject<HTMLElement | null>;
		className?: string;
	},
) {
	const button = useLeaveFocusOn(leaveFocusOn);
	const requested = activity.cancel === 'requested';
	return (
		<Button
			ref={button}
			variant="outline"
			size="sm"
			className={className}
			aria-disabled={requested}
			aria-label={`${requested ? 'Cancelling' : 'Cancel'}: ${activity.title}`}
			onClick={() => requestCancel(activity.id)}
		>
			{requested ? 'Cancelling…' : 'Cancel'}
		</Button>
	);
}

export function ActivityProgressBar(
	{ title, progress: { done, total } }: { title: string; progress: ActivityProgress },
) {
	const percent = total > 0 ? Math.round(Math.min(Math.max(done / total, 0), 1) * 100) : 0;
	return (
		<div
			role="progressbar"
			aria-label={title}
			aria-valuemin={0}
			aria-valuemax={100}
			aria-valuenow={percent}
			className="mt-2 h-1.5 overflow-hidden rounded-full bg-gray-200 dark:bg-gray-700"
		>
			<div
				className="h-full bg-primary transition-[width] duration-1000 motion-reduce:transition-none dark:bg-white"
				style={{ width: `${percent}%` }}
			/>
		</div>
	);
}
