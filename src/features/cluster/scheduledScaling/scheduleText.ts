import { ScaleScheduleStatus } from '@/integrations/api/cluster/scaleSchedule';

const RATES_SENTENCE = 'The monthly rates above describe the capacity shown.';

/** The billing rule and the acknowledgement, in one place, so their wording changes in one edit. */
export const SCHEDULED_SCALING_BILLING = {
	rule: [
		"When scaling up begins, you'll pay full price for the added capacity for a full billing period, and your "
		+ 'billing cycle will restart.',
		'Scaling down gives no credit for the current billing period.',
		RATES_SENTENCE,
		'Your invoice will show the exact charge.',
	],
	acknowledgement: 'I understand that even a short scale-up is billed for a full billing period.',
} as const;

export function billingRule(showsRates: boolean): string {
	return SCHEDULED_SCALING_BILLING.rule.filter((sentence) => showsRates || sentence !== RATES_SENTENCE).join(' ');
}

const STATUS_HEADERS: Record<ScaleScheduleStatus, string> = {
	'scheduled': 'Scheduled',
	'scale-up-due': 'Waiting to start',
	'scaling-up': 'Scaling up',
	'scaled-up': 'Scaled up',
	'scale-down-due': 'Waiting to scale down',
	'scaling-down': 'Scaling down',
	'done': 'Finished',
	'cancelled': 'Cancelled',
	'failed': 'Needs attention',
};

/** The header for a status; a status this Studio doesn't know yet is shown as the control plane names it. */
export function statusHeader(status: string): string {
	return Object.hasOwn(STATUS_HEADERS, status) ? STATUS_HEADERS[status as ScaleScheduleStatus] : status;
}

export function isScaleUpPending(status: string): boolean {
	return status === 'scheduled' || status === 'scale-up-due';
}

/** A new schedule may follow one that is over. */
export function isScheduleOver(status: string): boolean {
	return status === 'done' || status === 'cancelled';
}

export const EMPTY_STATE_TEXT = 'No scaling is scheduled.';
export const CAPACITY_NEEDED_BY_HELP = 'Choose when you need the extra capacity. This is the target time.';
export const KEEP_CAPACITY_TEXT =
	'No scale-down scheduled. The added capacity stays in place and continues to be billed until you scale down.';
export const CANCEL_DIALOG_TITLE = 'Cancel this scaling schedule?';
export const SIZE_LOCK_TEXT = 'This cluster has a scheduled scale-up. To change its size, edit or cancel the schedule.';

/**
 * The capacity time passed and the scale-up isn't applied: what was missed, in the words of the Capacity needed by row
 * (`neededBy` formatted as that row shows it), then what is happening now.
 */
export function capacityLateText(neededBy: string, status: string): string {
	return `The added capacity wasn't in place by ${neededBy}. ${
		status === 'scaling-up' ? 'The scale-up is still running.' : "The scale-up hasn't started yet."
	}`;
}

/** What cancelling leaves in place, which is everything: cancelling never changes capacity itself. */
export function cancelEffectText(schedule: { scaleUpAppliedAt: string | null; scaleDownAt: string | null }): string {
	if (!schedule.scaleUpAppliedAt) { return 'Nothing has changed yet. The cluster stays at its current capacity.'; }
	return schedule.scaleDownAt
		? "The added capacity stays in place. The scheduled scale-down won't run, so scale down from the Scaling page when "
			+ 'you no longer need it.'
		: 'The added capacity stays in place. Scale down from the Scaling page when you no longer need it.';
}

export function needsReplanText(start: string): string {
	return `Capacity changed after this schedule was saved. Re-plan before ${start} or the scale-up will fail.`;
}

export function phaseFailedText(phase: string | null): string {
	return `${phase === 'scale-up' ? 'Scale-up' : phase === 'scale-down' ? 'Scale-down' : 'Scaling'} failed.`;
}
