import { isDeletedCluster } from '@/config/clusterStatuses';
import { regionFrozenPlanIds } from '@/config/constants';
import { Cluster, ClusterGrant, ExpiryStage } from '@/integrations/api/api.patch';

/**
 * What a cluster's grant means for the customer, in one place so the card badge and the cluster
 * banner can't drift apart.
 *
 * The stages come from central-manager's expiry policies: a grant walks WARNED -> FINAL_WARNING ->
 * SHUTDOWN -> DELETED (consumer trial), or adds GRACE before SHUTDOWN (enterprise). The runner
 * stamps `currentStage` as it applies each one.
 */

export type ExpirySeverity = 'info' | 'warning' | 'critical';

export interface GrantExpiryDescription {
	/**
	 * AWAITING_PLAN is a conversion still applying; UPGRADE_FAILED one that stopped, a separate stage so no reader can
	 * spin or hide on it. PAYMENT_FAILED is not a grant stage: the cluster was stopped over an unpaid invoice.
	 */
	stage: ExpiryStage | 'EXPIRED' | 'UPGRADE_FAILED' | 'PAYMENT_FAILED';
	severity: ExpirySeverity;
	/** Short form for the cluster card. */
	badgeLabel: string;
	/** Compact end date shown beside the badge while a countdown runs, "Sep 30". */
	endsOn?: string | null;
	/** Sentence form for the cluster page banner. */
	title: string;
	detail?: string;
	/** Service has been withdrawn: buying a plan is the only way back up. */
	needsUpgrade: boolean;
	/** Worth showing a route to the plan editor — true well before service is actually withdrawn. */
	offerUpgrade: boolean;
	/** What that route's button says, when not "Choose a Plan": "Keep this plan" for a comp the customer can keep. */
	upgradeLabel?: string;
}

/**
 * Search-param value that tells the cluster editor to open on the Hobbyist plan. The upgrade CTA
 * is a one-click path off an expiring trial, so it lands on the conversion target rather than on
 * whatever the cluster runs today.
 */
export const HOBBYIST_UPGRADE = 'hobbyist';

/** The `upgrade` search param of a "Keep this plan" CTA: the editor sends the same plan as a request to keep it. */
export const KEEP_PLAN_UPGRADE = 'keep';

/**
 * The plan editor's search params for an upgrade CTA. Only a trial, or a cluster on a free plan with its region set
 * frozen (what a legacy trial runs), opens on Hobbyist: for anything bigger Hobbyist is a smaller plan the editor
 * greys out. A comp that can be kept opens on its own plan, asking to keep it.
 */
export function upgradeSearch(cluster: Pick<Cluster, 'grant' | 'plans'>): { upgrade?: string } {
	const onTrial = cluster.grant?.source === 'trial'
		|| !!cluster.plans?.some((plan) => regionFrozenPlanIds.includes(plan.planId));
	if (onTrial) { return { upgrade: HOBBYIST_UPGRADE }; }
	return canKeepCompedPlan(cluster.grant) ? { upgrade: KEEP_PLAN_UPGRADE } : {};
}

/**
 * A live comp with an end, which the customer may keep on the same plan, paying from its end. Only when central
 * manager sends the `continueAsPaid` key: without it, it would refuse the request.
 */
export function canKeepCompedPlan(grant: ClusterGrant | null | undefined): boolean {
	return grant?.source === 'comped' && grant.isActive && !!usableDate(grant.endsAt)
		&& grant.continueAsPaid === null;
}

/** When a comp the customer chose to keep turns into the paid plan; null if they haven't. */
export function paidPlanStartsAt(grant: ClusterGrant | null | undefined): Date | null {
	return grant?.source === 'comped' && grant.isActive && grant.continueAsPaid ? usableDate(grant.endsAt) : null;
}

function usableDate(iso: string | null | undefined): Date | null {
	const at = iso ? new Date(iso) : null;
	return at && !Number.isNaN(at.getTime()) ? at : null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** central-manager's `lastContainerActionBy` on a stop its unpaid-invoice pass made; only such a stop is undone once paid. */
const UNPAID_INVOICE_ACTOR = 'unpaid-invoices';

/**
 * Whether to repeat the warning on a surface the customer is working in, which is every expiry
 * stage — including the first, so nobody reaches the last two days without having seen it.
 *
 * The exceptions are news, not warnings: a conversion in flight, where the customer is already
 * mid-purchase, and a comp whose paid plan is already scheduled.
 */
export function isExpiryWarning(description: GrantExpiryDescription | null): boolean {
	return !!description && description.severity !== 'info';
}

/**
 * Whether central-manager's `clusterStartBlockedReason` would refuse a start: a suspension with no live
 * grant, or a payment suspension, which no grant lifts. Never "the grant lapsed" alone: a revoked
 * grant is never suspended, and a customer-stopped cluster whose grant lapsed may still start.
 */
export function isStartBlocked(
	cluster: Pick<Cluster, 'grant' | 'suspendedReason'>,
): boolean {
	return cluster.suspendedReason === 'PAYMENT_FAILED'
		|| (cluster.suspendedReason != null && !cluster.grant?.isActive);
}

/** A conversion that hasn't finished applying its plan yet. Bounded window, not the real terms. */
export function isConversionPending(grant: ClusterGrant | null | undefined): boolean {
	return grant?.expiryPolicy === 'conversion-pending';
}

/**
 * A conversion still doing its work. `conversionState` is the direct signal; the grant check is the
 * belt for a lost marker write — the marker is best-effort, so a missing one on a cluster whose
 * grant is still `conversion-pending` means "probably still applying", never success.
 */
export function isConversionApplying(cluster: Pick<Cluster, 'status' | 'grant' | 'conversionState'>): boolean {
	if (cluster.conversionState === 'FAILED') { return false; }
	return cluster.conversionState === 'APPLYING'
		|| (isConversionPending(cluster.grant) && cluster.grant?.isActive === true);
}

/**
 * The server's single catch marks this; unlike a missing marker, FAILED is reliable — but nothing
 * clears it except a later successful plan change, so once an admin has remediated (revoked the
 * provisional grant and comped the cluster) the marker outlives its cause. Only a live comp reads
 * as remediation: a conversion can fail before the provisional grant replaces the customer's live
 * trial, and that trial still being live is not a fix.
 */
export function isConversionFailed(cluster: Pick<Cluster, 'grant' | 'conversionState'>): boolean {
	if (cluster.conversionState !== 'FAILED') { return false; }
	const grant = cluster.grant;
	return !(grant?.isActive && grant.source === 'comped');
}

/**
 * True once a trial->paid conversion has actually landed. The server starts the cluster before it
 * applies the plan, so RUNNING alone is reached while the change is still in flight — the plan
 * landing is what clears the marker and replaces the provisional grant.
 */
export function isConversionComplete(cluster: Pick<Cluster, 'status' | 'grant' | 'conversionState'>): boolean {
	return cluster.status === 'RUNNING' && !isConversionApplying(cluster) && !isConversionFailed(cluster);
}

/** Whole days from now until `iso`; negative once it has passed. Null if there is no date. */
function daysUntil(iso: string | null, now: number): number | null {
	if (!iso) { return null; }
	const at = new Date(iso).getTime();
	if (Number.isNaN(at)) { return null; }
	// Calendar days, not elapsed 24-hour blocks: rounding up made two hours before midnight read as
	// "ends tomorrow", and that lands inside the final-warning window where the next stage stops the
	// cluster. Comparing local midnights makes "today" mean today.
	return Math.round((startOfDay(at) - startOfDay(now)) / DAY_MS);
}

function startOfDay(at: number): number {
	const day = new Date(at);
	day.setHours(0, 0, 0, 0);
	return day.getTime();
}

function whenPhrase(days: number | null): string {
	if (days == null) { return 'soon'; }
	if (days > 1) { return `in ${days} days`; }
	if (days === 1) { return 'tomorrow'; }
	if (days === 0) { return 'today'; }
	if (days === -1) { return 'yesterday'; }
	return `${Math.abs(days)} days ago`;
}

// Customer-facing wording, keyed by the server's source strings. `contracted` keeps the "Enterprise
// agreement" phrasing a contract customer recognises; the backend name changed, the relationship did not.
const SOURCE_LABEL: Record<string, string> = {
	trial: 'Trial',
	comped: 'Complimentary plan',
	contracted: 'Enterprise agreement',
	free: 'Free plan',
	purchased: 'Plan',
};

/**
 * When this cluster is due to be deleted, or null if nothing will delete it. Read off the server's
 * schedule rather than guessed from the policy name: stage lists differ per policy (enterprise-grace
 * has five, consumer-trial four) and the day offsets live server-side where they can be edited.
 */
function stageDueAt(grant: ClusterGrant, stage: ExpiryStage, now: number): Date | null {
	// The expiry runner skips revoked grants, so their schedule is projected but will never be
	// walked. Promising a date from one would be quoting a timetable nothing runs.
	if (grant.status === 'REVOKED') { return null; }
	const due = grant.timeline?.find((entry) => entry.stage === stage && !entry.applied);
	if (!due?.dueAt) { return null; }
	const at = new Date(due.dueAt);
	// A date already past means the runner is behind; "will be deleted on August 23" on August 25
	// reads as a system that has lost track, so say nothing rather than name a stale date.
	return Number.isNaN(at.getTime()) || at.getTime() <= now ? null : at;
}

/** A grace policy stops the cluster days after the end, so the end date alone would be wrong. */
function stopsWhen(grant: ClusterGrant, now: number): string {
	const shutdown = stageDueAt(grant, 'SHUTDOWN', now);
	const endsAt = usableDate(grant.endsAt);
	return shutdown && (!endsAt || onDate(shutdown) !== onDate(endsAt)) ? `on ${onDate(shutdown)}` : 'when it ends';
}

/** Tense-correct: only claims a past ending when the date actually is in the past. */
function endedTitle(grant: ClusterGrant, days: number | null): string {
	const label = grantSourceLabel(grant);
	return days == null || days > 0 ? `${label} has ended` : `${label} ended ${whenPhrase(days)}`;
}

export const onDate = (at: Date) => new Intl.DateTimeFormat(undefined, { month: 'long', day: 'numeric' }).format(at);
const onShortDate = (at: Date) => new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(at);
const shortEndsOn = (endsAt: string | null | undefined) => {
	const at = endsAt ? new Date(endsAt) : null;
	return at && !Number.isNaN(at.getTime()) ? onShortDate(at) : null;
};

const overageNote = (grant: Pick<ClusterGrant, 'source' | 'overageAt'>) =>
	grant.source === 'trial' && grant.overageAt ? 'You’ve used all of your trial’s included usage. ' : '';

/** The customer-facing name for what a grant is: Trial, Complimentary plan, Plan… */
export function grantSourceLabel(grant: Pick<ClusterGrant, 'source'>): string {
	return SOURCE_LABEL[grant.source] ?? 'Plan';
}

/**
 * The expiry state worth showing, or null when there is nothing to say — no grant, or a healthy
 * one the runner hasn't staged yet.
 */
export function describeGrantExpiry(
	cluster: Pick<
		Cluster,
		'grant' | 'status' | 'suspendedReason' | 'conversionState' | 'lastContainerActionBy' | 'terminatedAt'
	>,
	now: number = Date.now(),
): GrantExpiryDescription | null {
	// Before the grant: a purchased grant stays live through non-payment, and only paying lifts this stop.
	if (cluster.suspendedReason === 'PAYMENT_FAILED' && !isDeletedCluster(cluster)) {
		return {
			stage: 'PAYMENT_FAILED',
			severity: 'critical',
			badgeLabel: 'Payment failed',
			title: 'This cluster was stopped because a payment failed',
			detail: cluster.lastContainerActionBy === UNPAID_INVOICE_ACTOR
				? 'Its data is kept. Update the payment method, and the cluster starts again automatically once the payment goes through.'
				: 'Its data is kept. Update the payment method, and you can start the cluster again once the payment goes through.',
			needsUpgrade: false,
			offerUpgrade: false,
		};
	}

	const grant = cluster.grant;
	if (!grant) { return null; }

	const days = daysUntil(grant.endsAt, now);
	// Read whether the cluster is really down rather than inferring it from the grant: expiring a
	// grant and stopping a cluster are separate acts, the runner can lag between them, and the
	// enterprise policy separates them by a week.
	const stopped = cluster.status === 'STOPPED' || cluster.suspendedReason != null;
	// The plan-ended mark commits when the stop is admitted, and a member that won't stop leaves the cluster
	// PARTIAL or FAILED until a later pass. Central manager takes a plan change only on a STOPPED or RUNNING cluster.
	const stillStopping = cluster.suspendedReason === 'PLAN_ENDED' && cluster.status !== 'STOPPED'
		&& cluster.status !== 'RUNNING';
	const stillStoppingDetail = 'We’re still stopping this cluster. Try again in a few minutes to choose a paid plan.';

	// A failed conversion says so, before anything can dress it as progress or as a plain expiry.
	// Nothing is charged in that window (payment is only verified up front; blocks are minted inside
	// the plan change), so the copy can promise that flatly.
	if (isConversionFailed(cluster)) {
		return {
			stage: 'UPGRADE_FAILED',
			severity: 'critical',
			badgeLabel: 'Upgrade failed',
			title: 'Your upgrade did not go through',
			detail: stillStopping
				? `Nothing was charged. ${stillStoppingDetail}`
				: stopped
				? 'Nothing was charged. The cluster is stopped — choose a paid plan to start it again.'
				: 'Nothing was charged. Choose a plan to try again.',
			needsUpgrade: stopped && !stillStopping,
			offerUpgrade: !stillStopping,
		};
	}

	// A conversion in flight — the marker is the direct signal, with the still-live provisional
	// grant as the belt for a lost write. A lapsed provisional grant without a marker falls through
	// to the honest withdrawn copy below.
	if (isConversionApplying(cluster)) {
		return {
			stage: 'AWAITING_PLAN',
			severity: 'info',
			badgeLabel: 'Upgrading',
			title: 'Your new plan is being applied',
			detail: 'The cluster is starting. This usually takes a few minutes.',
			needsUpgrade: false,
			offerUpgrade: false,
		};
	}

	// GRACE expires the grant but does NOT stop the cluster — the shutdown is a separate stage days
	// later — so it has to be answered before the !isActive branch. Only while the cluster really is
	// up: once it is down, the withdrawn branch below tells the truth and this would not.
	if (grant.currentStage === 'GRACE') {
		const shutdown = stageDueAt(grant, 'SHUTDOWN', now);
		return {
			stage: 'GRACE',
			severity: 'warning',
			badgeLabel: 'Grace period',
			title: endedTitle(grant, days),
			// Read the state rather than assert it: nothing suspended a stopped grace cluster, and a
			// plain Start still works. Grace is the window before a corporate trial becomes a contract
			// or a card, so it offers the plan as the emails do.
			detail: stopped
				? 'Your cluster is stopped. Choose a paid plan to keep it, or contact us about a contract.'
				: `Your cluster is still running, and will be stopped ${
					shutdown ? `on ${onDate(shutdown)}` : 'soon'
				} unless you choose a paid plan. Contact us about a contract.`,
			needsUpgrade: false,
			offerUpgrade: true,
		};
	}

	// isActive, not status: an ACTIVE row past its endsAt is not live until the runner stamps it.
	if (!grant.isActive) {
		const stage = grant.currentStage === 'DELETED'
			? 'DELETED'
			: grant.currentStage === 'SHUTDOWN'
			? 'SHUTDOWN'
			: 'EXPIRED';
		// Nothing deletes a lapsed purchased grant — it carries no policy — so the schedule decides
		// whether deletion is mentioned at all.
		const deletedAt = stageDueAt(grant, 'DELETED', now);
		return {
			stage,
			severity: 'critical',
			badgeLabel: stage === 'DELETED' ? 'Deleted' : 'Plan ended',
			title: stage === 'DELETED'
				? 'This cluster was deleted after its plan ended'
				: endedTitle(grant, days),
			detail: stage === 'DELETED'
				? undefined
				: stillStopping
				? stillStoppingDetail
				: deletedAt
				? stopped
					? `The cluster has been stopped. It and its data will be deleted on ${
						onDate(deletedAt)
					} unless you choose a paid plan.`
					: `The cluster will be stopped, and it and its data deleted on ${
						onDate(deletedAt)
					}, unless you choose a paid plan.`
				: stopped
				? 'The cluster has been stopped. Choose a paid plan to start it again.'
				: 'The cluster will be stopped shortly. Choose a paid plan to keep it running.',
			needsUpgrade: stage !== 'DELETED' && !stillStopping,
			offerUpgrade: stage !== 'DELETED' && !stillStopping,
		};
	}

	if (grant.currentStage !== 'WARNED' && grant.currentStage !== 'FINAL_WARNING') { return null; }
	const ending = {
		stage: grant.currentStage,
		badgeLabel: `Ends ${whenPhrase(days)}`,
		endsOn: shortEndsOn(grant.endsAt),
		title: `${grantSourceLabel(grant)} ends ${whenPhrase(days)}`,
		needsUpgrade: false,
	};
	const paidFrom = paidPlanStartsAt(grant);
	if (paidFrom) {
		return {
			...ending,
			severity: 'info',
			badgeLabel: 'Paid plan scheduled',
			title: `Paid plan starts ${onDate(paidFrom)}`,
			detail: 'Your complimentary plan ends then, and the cluster keeps running on the same plan.',
			offerUpgrade: false,
		};
	}
	const finalWarning = grant.currentStage === 'FINAL_WARNING';
	if (grant.source === 'comped') {
		const endsAt = usableDate(grant.endsAt);
		const stops = finalWarning ? `The cluster will be stopped ${stopsWhen(grant, now)}. ` : '';
		return {
			...ending,
			severity: finalWarning ? 'critical' : 'warning',
			// Without central manager's `continueAsPaid`, buying the same plan only takes effect after the stop.
			detail: canKeepCompedPlan(grant) && endsAt
				? `${stops}Keep this plan to keep it running, paying from ${onDate(endsAt)}. Nothing is charged before then.`
				: `${stops}To keep this plan without a break, contact us, or choose a larger plan.`,
			offerUpgrade: true,
			upgradeLabel: canKeepCompedPlan(grant) ? 'Keep this plan' : undefined,
		};
	}
	return {
		...ending,
		severity: finalWarning ? 'critical' : 'warning',
		detail: finalWarning
			? `${overageNote(grant)}The cluster will be stopped ${
				stopsWhen(grant, now)
			}. Choose a paid plan to keep it running.`
			: `${overageNote(grant)}Choose a paid plan to keep this cluster running.`,
		offerUpgrade: true,
	};
}

/** The quiet reminder for a cluster on its trial, or on a comp that ends. */
export interface GrantReminder {
	/** Which kind, for the card's pill: a comp is good news and reads green, a trial neutral. */
	pill: 'Trial' | 'Comped';
	/** Long form: "Trial · ends September 30", "Comped · ends September 30", or "Trial" with no usable end date. */
	label: string;
	/** Sentence form, for a tooltip. */
	detail: string;
	/** Compact end date for the cluster card, "Sep 30"; null without a usable end date. */
	endsOn: string | null;
}

/**
 * A cluster on a live trial, or a comp with an end date, that nothing louder is being said about.
 * Yields null whenever `describeGrantExpiry` has something to show, so the countdown replaces this
 * in the same spot instead of sitting next to it. A comp with no end date is the cluster's normal
 * terms and gets no reminder.
 */
export function describeGrantReminder(
	cluster: Pick<
		Cluster,
		'grant' | 'status' | 'suspendedReason' | 'conversionState' | 'lastContainerActionBy' | 'terminatedAt'
	>,
	now: number = Date.now(),
): GrantReminder | null {
	const grant = cluster.grant;
	if (!grant || !grant.isActive || (grant.source !== 'trial' && grant.source !== 'comped')) { return null; }
	if (describeGrantExpiry(cluster, now)) { return null; }
	const at = grant.endsAt ? new Date(grant.endsAt) : null;
	const usable = at && !Number.isNaN(at.getTime()) ? at : null;
	const pill = grant.source === 'trial' ? 'Trial' : 'Comped';
	if (!usable) { return pill === 'Trial' ? { pill, label: 'Trial', detail: 'Trial cluster', endsOn: null } : null; }
	const endsOn = onDate(usable);
	if (paidPlanStartsAt(grant)) {
		return {
			pill,
			label: `${pill} · paid plan starts ${endsOn}`,
			detail: `Paid plan starts ${endsOn}`,
			endsOn: onShortDate(usable),
		};
	}
	// After an overage the usage was extended, not the date — that may have moved earlier — so the
	// pill keeps "ends" and only the detail says why.
	const detail = pill === 'Trial' && grant.overageAt
		? `Trial usage used up; extra usage runs until ${endsOn}`
		: `${pill} ends ${endsOn}`;
	return { pill, label: `${pill} · ends ${endsOn}`, detail, endsOn: onShortDate(usable) };
}

/**
 * How an unclaimed voucher reads in the add-cluster picker: what it is and when it lapses. Never
 * the id alone — a customer was handed "a complimentary plan", not a cgr- string.
 */
export function voucherLabel(grant: Pick<ClusterGrant, 'source' | 'endsAt'>): string {
	const at = grant.endsAt ? new Date(grant.endsAt) : null;
	const ends = at && !Number.isNaN(at.getTime()) ? ` · ends ${onDate(at)}` : '';
	return `${grantSourceLabel(grant)}${ends}`;
}
