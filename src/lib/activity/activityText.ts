import type { Activity, ActivityEvent, ActivityState } from '@/lib/activity/activityStore';

const STATE_LABELS: Record<ActivityState, string> = {
	running: 'In progress',
	succeeded: 'Done',
	failed: 'Failed',
	cancelled: 'Cancelled',
	unknown: 'Outcome unknown',
};

export function activityStateLabel({ state, label, cancel }: Activity): string {
	return state === 'running' && cancel === 'requested' ? 'Cancelling' : label ?? STATE_LABELS[state];
}

function sentence(text: string | undefined): string {
	const trimmed = text?.trim();
	return !trimmed || /[.!?…]$/.test(trimmed) ? trimmed ?? '' : `${trimmed}.`;
}

/** A server's message can be a stack trace, which would hold a screen reader up for minutes. The list has it whole. */
const MAX_SPOKEN_SERVER_MESSAGE = 300;

export interface Announcement {
	text: string;
	/** Interrupts whatever is being read: for a failure or an unknown outcome, which may need the person to act. */
	urgent: boolean;
}

export function announcementFor(event: Exclude<ActivityEvent, { type: 'cleared' }>): Announcement {
	const { title, state, detail, serverMessage } = event.activity;
	const stateText = `${title}: ${activityStateLabel(event.activity)}`;
	const parts = event.type === 'progressed'
		? [`${title}: ${detail}`]
		: event.type === 'cancelRequested'
		? [stateText]
		: [stateText, detail, serverMessage?.slice(0, MAX_SPOKEN_SERVER_MESSAGE)];
	return {
		text: parts.map(sentence).filter(Boolean).join(' '),
		urgent: event.type === 'ended' && (state === 'failed' || state === 'unknown'),
	};
}
