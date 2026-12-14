import { ScaleScheduleStatus } from '@/integrations/api/cluster/scaleSchedule';

/** The billing rule and the acknowledgement, in one place, so their wording changes in one edit. */
export const SCHEDULED_SCALING_BILLING = {
	rule: "When scaling up begins, you'll pay full price for the added capacity for a full billing period, and your "
		+ 'billing cycle will restart. Scaling down gives no credit for the current billing period. The monthly rates '
		+ 'above describe the capacity shown. Your invoice will show the exact charge.',
	/** Left out of the rule where no rates are shown. */
	ratesSentence: ' The monthly rates above describe the capacity shown.',
	acknowledgement: 'I understand that even a short scale-up is billed for a full billing period.',
} as const;

export function billingRule(showsRates: boolean): string {
	return showsRates
		? SCHEDULED_SCALING_BILLING.rule
		: SCHEDULED_SCALING_BILLING.rule.replace(SCHEDULED_SCALING_BILLING.ratesSentence, '');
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

/** A scale-up that hasn't started: the overview chip and the cluster editor's line name it as scheduled. */
export function isScaleUpPending(status: string): boolean {
	return status === 'scheduled' || status === 'scale-up-due';
}

/** A schedule that has run its course or was called off; a new one may be scheduled after it. */
export function isScheduleOver(status: string): boolean {
	return status === 'done' || status === 'cancelled';
}

export const EMPTY_STATE_TEXT = 'No scaling is scheduled.';
export const CAPACITY_NEEDED_BY_HELP = 'Choose when you need the extra capacity. This is the target time.';
export const KEEP_CAPACITY_TEXT =
	'No scale-down scheduled. The added capacity stays in place and continues to be billed until you scale down.';
export const TARGET_PASSED_TEXT = 'The ready-by target passed.';
export const CANCEL_DIALOG_TITLE = 'Cancel this scaling schedule?';
export const EDITOR_NOTICE_TEXT = 'Saving these capacity changes means the scheduled scale-up needs a new plan.';

export function needsReplanText(start: string): string {
	return `Capacity changed after this schedule was saved. Re-plan before ${start} or the scale-up will fail.`;
}

export function phaseFailedText(phase: string | null): string {
	return `${phase === 'scale-up' ? 'Scale-up' : phase === 'scale-down' ? 'Scale-down' : 'Scaling'} failed.`;
}
