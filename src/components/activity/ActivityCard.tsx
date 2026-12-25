import { ActivityProgressBar, CancelButton, STATE_ICONS, useLeaveFocusOn } from '@/components/activity/ActivityList';
import { Button } from '@/components/ui/button';
import { useActivities } from '@/hooks/useActivities';
import { type Activity, tuckActivity, tuckEndedActivities } from '@/lib/activity/activityStore';
import { activityStateLabel } from '@/lib/activity/activityText';
import { cn } from '@/lib/cn';
import { ChevronUpIcon } from 'lucide-react';
import { type RefObject, useEffect, useRef, useState } from 'react';

const LEAVES_AFTER_SECONDS = 6;

interface ActivityCardProps {
	/** Gets the focus back when the card is put away. */
	bell: RefObject<HTMLButtonElement | null>;
	/** The bell's list, which shows the same work. */
	listOpen: boolean;
	onOpenList: () => void;
}

/**
 * Comes out of the bell with whatever matters most: a result that needs attention, then one that will leave by itself,
 * then work in progress. It is rendered right after the bell so that Tab goes from one to the other, and inside the
 * header so that dialogs cover it.
 */
export function ActivityCard({ bell, listOpen, onOpenList }: ActivityCardProps) {
	const activities = useActivities();
	useEffect(() => {
		if (listOpen) {
			tuckEndedActivities();
		}
	}, [listOpen, activities]);

	const [first, ...others] = activities.filter(({ tucked }) => !tucked).sort((a, b) => rank(a) - rank(b));
	if (listOpen || !first) {
		return null;
	}
	return (
		// Nothing wide, so the card's place is where the bell ends. From there it reaches left, under the bell.
		<div className="inline-block w-0 align-top">
			<Card activity={first} others={others.length} bell={bell} onOpenList={onOpenList} />
		</div>
	);
}

function needsAttention({ state }: Activity): boolean {
	return state === 'failed' || state === 'unknown';
}

function rank(activity: Activity): number {
	return needsAttention(activity) ? 0 : activity.state === 'running' ? 2 : 1;
}

function Card(
	{ activity, others, bell, onOpenList }:
		& { activity: Activity; others: number }
		& Pick<ActivityCardProps, 'bell' | 'onOpenList'>,
) {
	const { id, title, state, detail, serverMessage, progress, cancel } = activity;
	const { Icon, className: iconClass } = STATE_ICONS[state];
	const card = useRef<HTMLDivElement>(null);
	const [pointerOn, setPointerOn] = useState(false);
	const attention = needsAttention(activity);
	useLeavesByItself(id, card, state !== 'running' && !attention && !pointerOn);

	const text = detail ?? serverMessage;
	const opensList = [attention && 'Details', others > 0 && `${others} more`].filter(Boolean).join(' and ');
	const hide = () => {
		if (card.current?.contains(document.activeElement)) {
			bell.current?.focus();
		}
		tuckActivity(id);
	};
	return (
		<div
			ref={card}
			role="group"
			aria-label="Latest activity"
			tabIndex={-1}
			onPointerEnter={() => setPointerOn(true)}
			onPointerLeave={() => setPointerOn(false)}
			onKeyDown={({ key }) => {
				if (key === 'Escape') {
					hide();
				}
			}}
			className="fixed inset-x-4 top-[calc(var(--shell-nav-height)+0.5rem)] z-10 flex origin-top-right gap-3 rounded-md border border-border bg-popover px-3 py-2.5 text-sm text-popover-foreground shadow-lg outline-none animate-in fade-in-0 zoom-in-50 slide-in-from-top-16 duration-300 motion-reduce:animate-none sm:inset-x-auto sm:w-80 sm:-translate-x-full"
		>
			<Icon aria-hidden="true" className={cn('mt-0.5 size-4 shrink-0', iconClass)} />
			<div className="min-w-0 flex-1">
				<p className="line-clamp-2 break-words">
					<span className="font-medium">{title}</span>
					<span className="text-muted-foreground">
						{' · '}
						{activityStateLabel(activity)}
					</span>
				</p>
				{text && (
					<p title={text} className={cn('mt-0.5', attention ? 'line-clamp-3 break-words' : 'truncate')}>{text}</p>
				)}
				{progress && <ActivityProgressBar title={title} progress={progress} />}
				{(cancel || opensList) && (
					<div className="mt-2 flex items-center">
						{/* Keyed, so that a press or focus meant for one never carries over to the next. */}
						{cancel && <CancelButton key={id} activity={activity} leaveFocusOn={card} />}
						{opensList && <OpenListButton label={opensList} leaveFocusOn={card} onClick={onOpenList} />}
					</div>
				)}
			</div>
			<Button
				variant="ghost"
				size="icon"
				className="-mt-1.5 -mr-2 shrink-0 text-muted-foreground"
				aria-label={`Hide: ${title}`}
				title="Hide. It stays in the bell."
				onClick={hide}
			>
				<ChevronUpIcon />
			</Button>
		</div>
	);
}

function OpenListButton(
	{ label, leaveFocusOn, onClick }: {
		label: string;
		leaveFocusOn: RefObject<HTMLElement | null>;
		onClick: () => void;
	},
) {
	const button = useLeaveFocusOn(leaveFocusOn);
	return (
		<Button ref={button} variant="link" size="sm" className="-mr-3 ml-auto dark:text-white" onClick={onClick}>
			{label}
		</Button>
	);
}

/**
 * Counts only the seconds in which someone could have read the card. It can't be read in a background tab, behind a
 * dialog, or in whichever of the two navbars (desktop and phone) isn't showing.
 */
function useLeavesByItself(id: string, card: RefObject<HTMLElement | null>, leaves: boolean): void {
	useEffect(() => {
		if (!leaves) {
			return;
		}
		let seconds = 0;
		const timer = setInterval(() => {
			const element = card.current;
			if (!element || document.hidden || element.closest('[aria-hidden="true"]')) {
				return;
			}
			if (element.checkVisibility?.() === false) {
				return;
			}
			if (element.contains(document.activeElement)) {
				seconds = 0;
				return;
			}
			seconds += 1;
			if (seconds >= LEAVES_AFTER_SECONDS) {
				tuckActivity(id);
			}
		}, 1_000);
		return () => clearInterval(timer);
	}, [id, card, leaves]);
}
