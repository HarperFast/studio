import { restoreActivities, subscribeToActivityEvents } from '@/lib/activity/activityStore';
import { type Announcement, announcementFor } from '@/lib/activity/activityText';
import { useEffect, useRef, useState } from 'react';

/** Long enough to be read out; after that, someone moving through the page with a screen reader shouldn't meet it. */
const SPOKEN_WITHIN_MS = 10_000;

/** Text that arrives together with its live region often isn't read, so what a reload left to say waits this long. */
const SETTLE_MS = 1_000;

interface Message extends Announcement {
	key: number;
	/** The activity whose progress this is. Its next step replaces it, so a burst of steps doesn't queue up to be read. */
	progressOf?: string;
}

/**
 * Tells screen readers what the activity list shows, on every page while signed in. Each message is a node of its own,
 * so the same text twice is read twice.
 */
export function ActivityAnnouncer({ owner }: { owner: string }) {
	const [messages, setMessages] = useState<readonly Message[]>([]);
	const lastKey = useRef(0);

	useEffect(() => {
		const timers = new Set<ReturnType<typeof setTimeout>>();
		const after = (delay: number, run: () => void) => {
			const timer = setTimeout(() => {
				timers.delete(timer);
				run();
			}, delay);
			timers.add(timer);
		};
		let unsubscribe = () => {};
		after(SETTLE_MS, () => {
			unsubscribe = subscribeToActivityEvents((event) => {
				if (event.type === 'cleared') {
					setMessages([]);
					return;
				}
				const key = ++lastKey.current;
				const progressOf = event.type === 'progressed' ? event.activity.id : undefined;
				setMessages((previous) => [
					...previous.filter((message) => !progressOf || message.progressOf !== progressOf),
					{ key, progressOf, ...announcementFor(event) },
				]);
				after(SPOKEN_WITHIN_MS, () =>
					setMessages((previous) =>
						previous.some((message) => message.key === key)
							? previous.filter((message) => message.key !== key)
							: previous
					));
			});
		});
		return () => {
			unsubscribe();
			timers.forEach(clearTimeout);
		};
	}, []);

	useEffect(() => restoreActivities(owner), [owner]);

	const spoken = (urgent: boolean) =>
		messages.filter((message) => message.urgent === urgent).map(({ key, text }) => <p key={key}>{text}</p>);
	return (
		<div className="sr-only">
			<div aria-live="polite" aria-relevant="additions">{spoken(false)}</div>
			<div aria-live="assertive" aria-relevant="additions">{spoken(true)}</div>
		</div>
	);
}
