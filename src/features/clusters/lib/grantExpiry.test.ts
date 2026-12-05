import { ClusterGrant } from '@/integrations/api/api.patch';
import { describe, expect, it } from 'vitest';
import {
	describeGrantExpiry,
	describeGrantReminder,
	isConversionComplete,
	isConversionFailed,
	isConversionPending,
	isExpiryWarning,
	isStartBlocked,
	upgradeSearch,
	voucherLabel,
} from './grantExpiry';

const NOW = new Date('2026-08-25T12:00:00.000Z').getTime();
const daysFromNow = (days: number) => new Date(NOW + days * 24 * 60 * 60 * 1000).toISOString();

function grant(overrides: Partial<ClusterGrant> = {}): ClusterGrant {
	return {
		id: 'cgr-test',
		source: 'trial',
		status: 'ACTIVE',
		isActive: true,
		startsAt: daysFromNow(-30),
		endsAt: daysFromNow(30),
		cycleAnchor: null,
		expiryPolicy: 'consumer-trial',
		currentStage: null,
		stageUpdatedAt: null,
		allowedPlanIds: null,
		allowedRegionIds: null,
		timeline: null,
		...overrides,
	};
}

describe('describeGrantExpiry', () => {
	it('says nothing for a cluster that never had a grant', () => {
		expect(describeGrantExpiry({ grant: null }, NOW)).toBeNull();
		expect(describeGrantExpiry({}, NOW)).toBeNull();
	});

	it('says nothing for a live grant the runner has not staged', () => {
		expect(describeGrantExpiry({ grant: grant() }, NOW)).toBeNull();
	});

	it('warns with a countdown at WARNED', () => {
		const result = describeGrantExpiry({ grant: grant({ currentStage: 'WARNED', endsAt: daysFromNow(5) }) }, NOW);
		expect(result).toMatchObject({ stage: 'WARNED', severity: 'warning', needsUpgrade: false });
		expect(result?.title).toBe('Trial ends in 5 days');
		expect(result?.endsOn).toBe('Aug 30');
	});

	it('says the usage ran out after an overage', () => {
		const extended = grant({ currentStage: 'WARNED', endsAt: daysFromNow(5), overageAt: daysFromNow(-2) });
		expect(describeGrantExpiry({ grant: extended }, NOW)?.detail).toMatch(
			/^You’ve used all of your trial’s included usage\. /,
		);
		const plain = grant({ currentStage: 'WARNED', endsAt: daysFromNow(5) });
		expect(describeGrantExpiry({ grant: plain }, NOW)?.detail).not.toMatch(/included usage/);
	});

	it('escalates to critical at FINAL_WARNING without claiming service has ended', () => {
		const result = describeGrantExpiry(
			{ grant: grant({ currentStage: 'FINAL_WARNING', endsAt: daysFromNow(2) }) },
			NOW,
		);
		expect(result).toMatchObject({ stage: 'FINAL_WARNING', severity: 'critical', needsUpgrade: false });
		expect(result?.title).toBe('Trial ends in 2 days');
		expect(result?.endsOn).toBe('Aug 27');
	});

	it('treats an expired grant as needing an upgrade, and dates it in the past', () => {
		const result = describeGrantExpiry(
			{ grant: grant({ isActive: false, status: 'EXPIRED', currentStage: 'SHUTDOWN', endsAt: daysFromNow(-3) }) },
			NOW,
		);
		expect(result).toMatchObject({ stage: 'SHUTDOWN', severity: 'critical', needsUpgrade: true });
		expect(result?.title).toBe('Trial ended 3 days ago');
	});

	// The whole reason the projection exposes isActive: an ACTIVE row past its endsAt is not live
	// until the runner stamps it, so trusting `status` would report a dead cluster as healthy.
	it('trusts isActive over status for a grant the runner has not caught up with', () => {
		const stale = grant({ status: 'ACTIVE', isActive: false, currentStage: null, endsAt: daysFromNow(-1) });
		const result = describeGrantExpiry({ grant: stale }, NOW);
		expect(result).toMatchObject({ stage: 'EXPIRED', severity: 'critical', needsUpgrade: true });
	});

	it('does not offer an upgrade for a deleted cluster', () => {
		const result = describeGrantExpiry(
			{ grant: grant({ isActive: false, status: 'EXPIRED', currentStage: 'DELETED' }) },
			NOW,
		);
		expect(result).toMatchObject({ stage: 'DELETED', needsUpgrade: false });
	});

	it('renders a mid-flight conversion as progress, not as an expiry warning', () => {
		const converting = grant({ source: 'purchased', expiryPolicy: 'conversion-pending', endsAt: daysFromNow(0) });
		const result = describeGrantExpiry({ grant: converting }, NOW);
		expect(result).toMatchObject({ stage: 'AWAITING_PLAN', severity: 'info', needsUpgrade: false });
	});

	// A lapsed conversion window would otherwise read as "upgrading" forever.
	it('reports a lapsed conversion window as ended once the grant is no longer active', () => {
		const lapsed = grant({ source: 'purchased', expiryPolicy: null, isActive: false, endsAt: daysFromNow(-1) });
		expect(describeGrantExpiry({ grant: lapsed }, NOW)).toMatchObject({ needsUpgrade: true });
	});

	it('names the grant source so a comped cluster does not read as a trial', () => {
		const comp = grant({ source: 'comped', currentStage: 'WARNED', endsAt: daysFromNow(4) });
		expect(describeGrantExpiry({ grant: comp }, NOW)?.title).toBe('Complimentary plan ends in 4 days');
	});

	describe('a comp that ends', () => {
		const comp = (overrides: Partial<ClusterGrant>) =>
			describeGrantExpiry(
				{ grant: grant({ source: 'comped', expiryPolicy: 'comped', endsAt: daysFromNow(4), ...overrides }) },
				NOW,
			);

		// The same plan bought before the end only took effect after the cluster stopped, so the warning
		// must not say a paid plan keeps it running.
		it('offers keeping the plan, paid from the end, when central manager can schedule it', () => {
			for (const stage of ['WARNED', 'FINAL_WARNING'] as const) {
				const result = comp({ currentStage: stage, continueAsPaid: null });
				expect(result).toMatchObject({ offerUpgrade: true, upgradeLabel: 'Keep this plan' });
				expect(result?.detail).toMatch(/Keep this plan to keep it running, paying from August 29\. Nothing is charged/);
			}
		});

		it('points to us or a larger plan when it cannot', () => {
			const result = comp({ currentStage: 'WARNED' });
			expect(result?.upgradeLabel).toBeUndefined();
			expect(result?.detail).toBe('To keep this plan without a break, contact us, or choose a larger plan.');
			expect(comp({ currentStage: 'FINAL_WARNING' })?.detail).toBe(
				'The cluster will be stopped when it ends. To keep this plan without a break, contact us, or choose a larger plan.',
			);
		});

		it('says when the paid plan starts once it is scheduled, and warns no more', () => {
			const result = comp({ currentStage: 'FINAL_WARNING', continueAsPaid: { requestedAt: daysFromNow(-1) } });
			expect(result).toMatchObject({
				severity: 'info',
				title: 'Paid plan starts August 29',
				badgeLabel: 'Paid plan scheduled',
				offerUpgrade: false,
			});
			expect(isExpiryWarning(result)).toBe(false);
		});
	});

	// The upgrade route is the point of the warning stages — it must not wait for the shutdown.
	it('offers an upgrade well before service is withdrawn', () => {
		for (const stage of ['WARNED', 'FINAL_WARNING'] as const) {
			const result = describeGrantExpiry({ grant: grant({ currentStage: stage, endsAt: daysFromNow(3) }) }, NOW);
			expect({ stage, offerUpgrade: result?.offerUpgrade }).toEqual({ stage, offerUpgrade: true });
			// Still running: an upgrade is available, but nothing needs restoring.
			expect(result?.needsUpgrade).toBe(false);
		}
	});

	// Grace is the window before a corporate trial becomes a contract or a card, and its emails say
	// "Upgrade now": the banner offering only "Contact us" contradicted them for seven days.
	it('offers a plan during an enterprise grace period, and says when the cluster stops', () => {
		const inGrace = grant({
			isActive: false,
			expiryPolicy: 'enterprise-grace',
			currentStage: 'GRACE',
			endsAt: daysFromNow(-1),
			timeline: [
				{ stage: 'GRACE', dueAt: daysFromNow(-1), applied: true },
				{ stage: 'SHUTDOWN', dueAt: daysFromNow(6), applied: false },
			],
		});
		const result = describeGrantExpiry({ grant: inGrace, status: 'RUNNING' }, NOW);
		expect(result).toMatchObject({ stage: 'GRACE', offerUpgrade: true, needsUpgrade: false });
		expect(result?.detail).toBe(
			'Your cluster is still running, and will be stopped on August 31 unless you choose a paid plan. Contact us about a contract.',
		);
	});

	// The final warning under a grace policy said the cluster stops at the end; it stops a week later.
	it('names the stop date when it is not the end', () => {
		const timeline = (shutdownInDays: number) => [
			{ stage: 'SHUTDOWN' as const, dueAt: daysFromNow(shutdownInDays), applied: false },
		];
		const finalWarning = (shutdownInDays: number) =>
			describeGrantExpiry(
				{
					grant: grant({
						currentStage: 'FINAL_WARNING',
						endsAt: daysFromNow(2),
						timeline: timeline(shutdownInDays),
					}),
				},
				NOW,
			)?.detail;
		expect(finalWarning(9)).toBe('The cluster will be stopped on September 3. Choose a paid plan to keep it running.');
		expect(finalWarning(2)).toBe('The cluster will be stopped when it ends. Choose a paid plan to keep it running.');
	});

	it('offers no upgrade once the cluster is deleted or while a conversion is settling', () => {
		const deleted = grant({ isActive: false, status: 'EXPIRED', currentStage: 'DELETED' });
		expect(describeGrantExpiry({ grant: deleted }, NOW)?.offerUpgrade).toBe(false);

		const converting = grant({ source: 'purchased', expiryPolicy: 'conversion-pending' });
		expect(describeGrantExpiry({ grant: converting }, NOW)?.offerUpgrade).toBe(false);
	});

	// The bug this covers: GRACE runs expireGrant but NOT stopCluster — the shutdown is a separate
	// stage days later — so a running cluster in its grace period was being told it had been stopped.
	it('does not claim a grace-period cluster has been stopped', () => {
		const inGrace = grant({
			isActive: false,
			status: 'EXPIRED',
			expiryPolicy: 'enterprise-grace',
			currentStage: 'GRACE',
			endsAt: daysFromNow(0),
		});
		const result = describeGrantExpiry({ grant: inGrace, status: 'RUNNING' }, NOW);
		expect(result).toMatchObject({ stage: 'GRACE', severity: 'warning', needsUpgrade: false });
		expect(result?.detail).toContain('still running');
		expect(result?.detail).not.toContain('has been stopped');
	});

	// The runner expires the grant and stops the cluster in one stage, but it can lag behind.
	it('says the cluster will stop, not that it has, while it is still running', () => {
		const lagging = grant({ isActive: false, status: 'EXPIRED', currentStage: null, endsAt: daysFromNow(-1) });
		const result = describeGrantExpiry({ grant: lagging, status: 'RUNNING' }, NOW);
		expect(result?.detail).toContain('will be stopped');
		expect(result?.detail).not.toContain('has been stopped');
	});

	it('says the cluster has been stopped once it actually is', () => {
		const shutdown = grant({ isActive: false, status: 'EXPIRED', currentStage: 'SHUTDOWN', endsAt: daysFromNow(-1) });
		const stopped = describeGrantExpiry({ grant: shutdown, status: 'STOPPED' }, NOW);
		expect(stopped?.detail).toContain('has been stopped');
		// suspendedReason alone is enough — it is what marks a withdrawal rather than a user stop.
		const suspended = describeGrantExpiry({ grant: shutdown, status: 'RUNNING', suspendedReason: 'PLAN_ENDED' }, NOW);
		expect(suspended?.detail).toContain('has been stopped');
	});

	// Data loss is the real stake of a shut-down trial, and a date is what makes it actionable.
	it('names the deletion date from the server schedule', () => {
		const shutdown = grant({
			isActive: false,
			status: 'EXPIRED',
			expiryPolicy: 'consumer-trial',
			currentStage: 'SHUTDOWN',
			endsAt: daysFromNow(-7),
			timeline: [
				{ stage: 'SHUTDOWN', dueAt: daysFromNow(-7), applied: true },
				{ stage: 'DELETED', dueAt: daysFromNow(7), applied: false },
			],
		});
		const detail = describeGrantExpiry({ grant: shutdown, status: 'STOPPED' }, NOW)?.detail;
		expect(detail).toContain('will be deleted on');
		expect(detail).toContain(
			new Intl.DateTimeFormat(undefined, { month: 'long', day: 'numeric' }).format(new Date(daysFromNow(7))),
		);
		expect(detail).toContain('data');
	});

	// Five stages, not four — most trial grants are on enterprise-grace, so nothing may assume shape.
	it('finds the deletion stage wherever it sits in the policy', () => {
		const enterprise = grant({
			isActive: false,
			expiryPolicy: 'enterprise-grace',
			currentStage: 'SHUTDOWN',
			timeline: [
				{ stage: 'WARNED', dueAt: daysFromNow(-21), applied: true },
				{ stage: 'FINAL_WARNING', dueAt: daysFromNow(-16), applied: true },
				{ stage: 'GRACE', dueAt: daysFromNow(-14), applied: true },
				{ stage: 'SHUTDOWN', dueAt: daysFromNow(-7), applied: true },
				{ stage: 'DELETED', dueAt: daysFromNow(14), applied: false },
			],
		});
		expect(describeGrantExpiry({ grant: enterprise, status: 'STOPPED' }, NOW)?.detail).toContain('will be deleted on');
	});

	// A lapsed purchased grant carries no policy, so nothing deletes it — saying otherwise is a lie.
	it('does not threaten deletion when the schedule has none', () => {
		const lapsed = grant({ source: 'purchased', isActive: false, expiryPolicy: null, currentStage: 'SHUTDOWN' });
		const detail = describeGrantExpiry({ grant: lapsed, status: 'STOPPED' }, NOW)?.detail;
		expect(detail).toContain('has been stopped');
		expect(detail).not.toContain('deleted');
	});

	// Timeline is null for a forever grant or an unparseable endsAt; the copy stays true without it.
	it('falls back to the undated wording when there is no schedule', () => {
		const noSchedule = grant({ isActive: false, currentStage: 'SHUTDOWN', timeline: null });
		expect(describeGrantExpiry({ grant: noSchedule, status: 'STOPPED' }, NOW)?.detail).toBe(
			'The cluster has been stopped. Choose a paid plan to start it again.',
		);
	});

	// B2: nothing ever rewrites expiryPolicy, so a lapsed provisional grant still reads
	// `conversion-pending`. Testing that before isActive rendered a failed conversion as a spinner
	// with no CTA, permanently — not for the four-hour window, forever.
	it('reports a failed conversion as ended, not as still upgrading', () => {
		const failed = grant({
			source: 'purchased',
			isActive: false,
			status: 'EXPIRED',
			expiryPolicy: 'conversion-pending',
			currentStage: 'SHUTDOWN',
			endsAt: daysFromNow(-1),
		});
		const result = describeGrantExpiry({ grant: failed, status: 'STOPPED' }, NOW);
		expect(result?.stage).not.toBe('AWAITING_PLAN');
		expect(result).toMatchObject({ severity: 'critical', needsUpgrade: true });
	});

	it('still shows a live conversion as upgrading', () => {
		const live = grant({ source: 'purchased', isActive: true, expiryPolicy: 'conversion-pending' });
		expect(describeGrantExpiry({ grant: live, status: 'STARTING' }, NOW)?.stage).toBe('AWAITING_PLAN');
	});

	// S8: the mirror of the grace bug already fixed once — asserting a state instead of reading it.
	// It must READ the status without leaving the grace arm: nothing suspended the cluster, so a plain
	// Start still works and the withdrawn copy would be wrong.
	it('reads the status during grace without calling the plan withdrawn', () => {
		const inGrace = grant({ isActive: false, expiryPolicy: 'enterprise-grace', currentStage: 'GRACE' });
		const result = describeGrantExpiry({ grant: inGrace, status: 'STOPPED' }, NOW);
		expect(result).toMatchObject({ stage: 'GRACE', offerUpgrade: true, needsUpgrade: false });
		expect(result?.detail).toBe(
			'Your cluster is stopped. Choose a paid plan to keep it, or contact us about a contract.',
		);
	});

	// A plan change is refused until every member has stopped, so the plan button would answer a 400.
	it('asks for a few minutes, not a plan, while a plan-ended stop is still going through', () => {
		const ended = grant({ isActive: false, status: 'EXPIRED', currentStage: 'SHUTDOWN', endsAt: daysFromNow(-1) });
		for (const status of ['PARTIAL', 'FAILED', 'STOPPING']) {
			const result = describeGrantExpiry({ grant: ended, status, suspendedReason: 'PLAN_ENDED' }, NOW);
			expect(result).toMatchObject({ stage: 'SHUTDOWN', offerUpgrade: false, needsUpgrade: false });
			expect(result?.detail).toBe(
				'We’re still stopping this cluster. Try again in a few minutes to choose a paid plan.',
			);
		}
		const failedUpgrade = describeGrantExpiry(
			{ grant: ended, status: 'PARTIAL', suspendedReason: 'PLAN_ENDED', conversionState: 'FAILED' },
			NOW,
		);
		expect(failedUpgrade).toMatchObject({ stage: 'UPGRADE_FAILED', offerUpgrade: false, needsUpgrade: false });
		const stopped = describeGrantExpiry({ grant: ended, status: 'STOPPED', suspendedReason: 'PLAN_ENDED' }, NOW);
		expect(stopped).toMatchObject({ offerUpgrade: true, needsUpgrade: true });
	});

	// S5: reachable via a revoked forever-grant (endsAt null) and via a future startsAt.
	it('does not claim a past ending when the date is absent or still ahead', () => {
		const forever = grant({ source: 'comped', isActive: false, status: 'REVOKED', endsAt: null });
		expect(describeGrantExpiry({ grant: forever, status: 'STOPPED' }, NOW)?.title).toBe('Complimentary plan has ended');

		const future = grant({ source: 'comped', isActive: false, endsAt: daysFromNow(30) });
		expect(describeGrantExpiry({ grant: future, status: 'STOPPED' }, NOW)?.title).toBe('Complimentary plan has ended');
	});

	// S4: the runner skips revoked grants, so their schedule is never walked.
	it('quotes no deletion date for a revoked grant', () => {
		const revoked = grant({
			isActive: false,
			status: 'REVOKED',
			currentStage: 'SHUTDOWN',
			timeline: [{ stage: 'DELETED', dueAt: daysFromNow(7), applied: false }],
		});
		expect(describeGrantExpiry({ grant: revoked, status: 'STOPPED' }, NOW)?.detail).not.toContain('deleted on');
	});

	// S6: a date already past means the runner is behind; naming it reads as a system losing track.
	it('quotes no deletion date that has already passed', () => {
		const stale = grant({
			isActive: false,
			currentStage: 'SHUTDOWN',
			timeline: [{ stage: 'DELETED', dueAt: daysFromNow(-2), applied: false }],
		});
		expect(describeGrantExpiry({ grant: stale, status: 'STOPPED' }, NOW)?.detail).not.toContain('deleted on');
	});

	// S7: rounding up put two hours before midnight into "tomorrow", inside the window where the
	// next stage stops the cluster.
	it('counts calendar days, so hours left today read as today', () => {
		const hoursLeft = new Date(NOW + 2 * 60 * 60 * 1000);
		const nearlyUp = grant({ currentStage: 'FINAL_WARNING', endsAt: hoursLeft.toISOString() });
		const sameDay = hoursLeft.getDate() === new Date(NOW).getDate();
		expect(describeGrantExpiry({ grant: nearlyUp }, NOW)?.title).toBe(
			sameDay ? 'Trial ends today' : 'Trial ends tomorrow',
		);
	});

	// conversionState is the direct failure signal; it preempts both the progress copy and the
	// plain-expiry copy, and can promise "nothing was charged" because payment is only verified up
	// front while blocks mint inside the plan change itself.
	it('reports a marked-FAILED conversion as failed, not as upgrading or expired', () => {
		const failing = grant({ source: 'purchased', isActive: true, expiryPolicy: 'conversion-pending' });
		const result = describeGrantExpiry({ grant: failing, status: 'RUNNING', conversionState: 'FAILED' }, NOW);
		expect(result).toMatchObject({ stage: 'UPGRADE_FAILED', severity: 'critical', offerUpgrade: true });
		expect(result?.title).toContain('did not go through');
		// Repeated on the working surfaces like any other warning; only an upgrade still applying is exempt.
		expect(isExpiryWarning(result)).toBe(true);
		expect(result?.detail).toContain('Nothing was charged');
	});

	it('routes a failed conversion on a stopped cluster back to the plan editor', () => {
		const failed = grant({ source: 'purchased', isActive: false, expiryPolicy: 'conversion-pending' });
		const result = describeGrantExpiry({ grant: failed, status: 'STOPPED', conversionState: 'FAILED' }, NOW);
		expect(result).toMatchObject({ needsUpgrade: true, offerUpgrade: true });
		expect(result?.detail).toContain('stopped');
	});

	it('trusts an APPLYING marker directly, without needing the provisional grant', () => {
		const converted = grant({ source: 'purchased', expiryPolicy: null });
		expect(describeGrantExpiry({ grant: converted, status: 'STARTING', conversionState: 'APPLYING' }, NOW)?.stage)
			.toBe('AWAITING_PLAN');
	});

	it('survives a malformed date rather than rendering NaN', () => {
		const broken = grant({ currentStage: 'WARNED', endsAt: 'not-a-date' });
		expect(describeGrantExpiry({ grant: broken }, NOW)?.title).toBe('Trial ends soon');
	});

	it('says a payment stopped the cluster although its grant is live', () => {
		const paid = grant({ source: 'purchased', expiryPolicy: null, endsAt: null });
		const result = describeGrantExpiry({
			grant: paid,
			status: 'STOPPED',
			suspendedReason: 'PAYMENT_FAILED',
			lastContainerActionBy: 'unpaid-invoices',
		}, NOW);
		expect(result).toMatchObject({
			stage: 'PAYMENT_FAILED',
			severity: 'critical',
			badgeLabel: 'Payment failed',
			title: 'This cluster was stopped because a payment failed',
			needsUpgrade: false,
			offerUpgrade: false,
		});
		expect(result?.detail).toBe(
			'Its data is kept. Update the payment method, and the cluster starts again automatically once the payment goes through.',
		);
		expect(isExpiryWarning(result)).toBe(true);
		expect(describeGrantReminder({ grant: paid, suspendedReason: 'PAYMENT_FAILED' }, NOW)).toBeNull();
	});

	it('promises no automatic start for a cluster the customer had stopped', () => {
		const result = describeGrantExpiry({
			grant: grant({ source: 'purchased' }),
			status: 'STOPPED',
			suspendedReason: 'PAYMENT_FAILED',
			lastContainerActionBy: 'usr-123',
		}, NOW);
		expect(result?.detail).toBe(
			'Its data is kept. Update the payment method, and you can start the cluster again once the payment goes through.',
		);
	});

	it('says nothing about a payment for a cluster that is gone', () => {
		const paid = grant({ source: 'purchased', expiryPolicy: null, endsAt: null });
		const gone = { grant: paid, suspendedReason: 'PAYMENT_FAILED', lastContainerActionBy: 'unpaid-invoices' };
		expect(describeGrantExpiry({ ...gone, status: 'TERMINATED' }, NOW)).toBeNull();
		expect(describeGrantExpiry({ ...gone, status: 'FAILED', terminatedAt: daysFromNow(-1) }, NOW)).toBeNull();
	});

	it('reports a payment stop ahead of a failed conversion, and without a grant', () => {
		expect(describeGrantExpiry({ grant: null, suspendedReason: 'PAYMENT_FAILED' }, NOW)?.stage).toBe('PAYMENT_FAILED');
		const failing = grant({ source: 'purchased', isActive: false, expiryPolicy: 'conversion-pending' });
		expect(
			describeGrantExpiry({
				grant: failing,
				status: 'STOPPED',
				conversionState: 'FAILED',
				suspendedReason: 'PAYMENT_FAILED',
			}, NOW)
				?.stage,
		).toBe('PAYMENT_FAILED');
	});
});

describe('isStartBlocked', () => {
	it('blocks a plan-ended suspension only while no grant is live', () => {
		expect(isStartBlocked({ suspendedReason: 'PLAN_ENDED', grant: grant({ isActive: false }) })).toBe(true);
		expect(isStartBlocked({ suspendedReason: 'PLAN_ENDED', grant: grant() })).toBe(false);
	});

	it('blocks a payment suspension whatever the grant', () => {
		expect(isStartBlocked({ suspendedReason: 'PAYMENT_FAILED', grant: grant({ source: 'purchased' }) })).toBe(true);
		expect(isStartBlocked({ suspendedReason: 'PAYMENT_FAILED', grant: null })).toBe(true);
	});

	it('never blocks a cluster nothing suspended, even with its grant lapsed', () => {
		expect(isStartBlocked({ suspendedReason: null, grant: grant({ isActive: false }) })).toBe(false);
		expect(isStartBlocked({})).toBe(false);
	});
});

describe('isConversionComplete', () => {
	it('is false while the cluster is still starting', () => {
		expect(isConversionComplete({ status: 'STARTING', grant: grant({ expiryPolicy: 'conversion-pending' }) })).toBe(
			false,
		);
	});

	// The server starts the cluster before applying the plan, so RUNNING alone is reached while the
	// conversion is still in flight. Announcing completion here is what the old /scaling screen did.
	it('is false when the cluster is RUNNING but the plan has not landed yet', () => {
		expect(isConversionComplete({ status: 'RUNNING', grant: grant({ expiryPolicy: 'conversion-pending' }) })).toBe(
			false,
		);
	});

	it('is true once the provisional grant has been replaced', () => {
		expect(isConversionComplete({ status: 'RUNNING', grant: grant({ source: 'purchased', expiryPolicy: null }) })).toBe(
			true,
		);
	});

	it('is true for a normal update on a cluster with no grant', () => {
		expect(isConversionComplete({ status: 'RUNNING', grant: null })).toBe(true);
	});

	// The marker is the direct signal: FAILED is never "complete", and a cleared marker with a
	// replaced grant is.
	it('is false while the marker says FAILED, whatever the grant says', () => {
		expect(isConversionComplete({ status: 'RUNNING', grant: null, conversionState: 'FAILED' })).toBe(false);
	});

	// Nothing clears the marker but a later successful plan change, so once an admin has revoked the
	// provisional grant and comped the cluster the marker has outlived its cause.
	it("is true again once a live grant other than the conversion's own covers the cluster", () => {
		const comped = grant({ source: 'comped', expiryPolicy: 'comped', isActive: true });
		expect(isConversionComplete({ status: 'RUNNING', grant: comped, conversionState: 'FAILED' })).toBe(true);
		expect(isConversionFailed({ grant: comped, conversionState: 'FAILED' })).toBe(false);
	});

	it("stays failed while the conversion's own provisional grant is all that covers the cluster", () => {
		const provisional = grant({ source: 'purchased', expiryPolicy: 'conversion-pending', isActive: true });
		expect(isConversionFailed({ grant: provisional, conversionState: 'FAILED' })).toBe(true);
		expect(isConversionFailed({ grant: null, conversionState: 'FAILED' })).toBe(true);
	});

	// A conversion can fail before the provisional grant replaces the trial; the trial still being
	// live is the state the customer is trying to leave, not a remediation.
	it('stays failed while the trial it started from is still the live grant', () => {
		const trial = grant({ source: 'trial', expiryPolicy: 'consumer-trial', isActive: true });
		expect(isConversionFailed({ grant: trial, conversionState: 'FAILED' })).toBe(true);
		expect(isConversionComplete({ status: 'RUNNING', grant: trial, conversionState: 'FAILED' })).toBe(false);
	});

	it('is false while the marker says APPLYING even after the grant was replaced', () => {
		const replaced = grant({ source: 'purchased', expiryPolicy: null });
		expect(isConversionComplete({ status: 'RUNNING', grant: replaced, conversionState: 'APPLYING' })).toBe(false);
	});
});

describe('isConversionPending', () => {
	it('is false for null, undefined and ordinary grants', () => {
		expect(isConversionPending(null)).toBe(false);
		expect(isConversionPending(undefined)).toBe(false);
		expect(isConversionPending(grant())).toBe(false);
	});
});

describe('isExpiryWarning', () => {
	const at = (overrides: Partial<ClusterGrant>) => describeGrantExpiry({ grant: grant(overrides) }, NOW);

	// Every stage warns, first one included, so nobody reaches the last two days having seen nothing.
	it('warns from the first stage onward', () => {
		expect(isExpiryWarning(at({ currentStage: 'WARNED', endsAt: daysFromNow(6) }))).toBe(true);
		expect(isExpiryWarning(at({ currentStage: 'FINAL_WARNING', endsAt: daysFromNow(2) }))).toBe(true);
		expect(isExpiryWarning(at({ isActive: false, currentStage: 'GRACE', endsAt: daysFromNow(0) }))).toBe(true);
		expect(isExpiryWarning(at({ isActive: false, currentStage: 'SHUTDOWN', endsAt: daysFromNow(-1) }))).toBe(true);
	});

	// A lapsed grant the runner has not staged yet still means service is gone.
	it('warns on an expired grant with no stage stamped', () => {
		expect(isExpiryWarning(at({ isActive: false, currentStage: null, endsAt: daysFromNow(-1) }))).toBe(true);
	});

	// The customer is mid-purchase; an upgrade in progress is not something to warn them about.
	it('stays quiet for a healthy cluster, no grant, or a conversion in flight', () => {
		expect(isExpiryWarning(at({}))).toBe(false);
		expect(isExpiryWarning(describeGrantExpiry({ grant: null }, NOW))).toBe(false);
		expect(isExpiryWarning(at({ expiryPolicy: 'conversion-pending' }))).toBe(false);
	});
});

describe('describeGrantReminder', () => {
	it('names the trial and its end date while nothing louder applies', () => {
		expect(describeGrantReminder({ grant: grant() }, NOW)).toEqual({
			pill: 'Trial',
			label: 'Trial · ends September 24',
			detail: 'Trial ends September 24',
			endsOn: 'Sep 24',
		});
	});

	it('keeps the end date and says the usage ran out after an overage', () => {
		expect(describeGrantReminder({ grant: grant({ overageAt: daysFromNow(-1) }) }, NOW)).toEqual({
			pill: 'Trial',
			label: 'Trial · ends September 24',
			detail: 'Trial usage used up; extra usage runs until September 24',
			endsOn: 'Sep 24',
		});
	});

	it('stays quiet for a cluster with no grant, or a grant that is neither a trial nor a comp', () => {
		expect(describeGrantReminder({ grant: null }, NOW)).toBeNull();
		expect(describeGrantReminder({}, NOW)).toBeNull();
		for (const source of ['purchased', 'contracted', 'free']) {
			expect(describeGrantReminder({ grant: grant({ source }) }, NOW)).toBeNull();
		}
	});

	it('names a comp that ends, the same way, and says nothing for one that does not', () => {
		expect(describeGrantReminder({ grant: grant({ source: 'comped', expiryPolicy: 'comped' }) }, NOW)).toEqual({
			pill: 'Comped',
			label: 'Comped · ends September 24',
			detail: 'Comped ends September 24',
			endsOn: 'Sep 24',
		});
		expect(describeGrantReminder({ grant: grant({ source: 'comped', endsAt: null, expiryPolicy: 'none' }) }, NOW))
			.toBeNull();
	});

	it('says when a kept comp’s paid plan starts', () => {
		const kept = grant({ source: 'comped', expiryPolicy: 'comped', continueAsPaid: { requestedAt: daysFromNow(-1) } });
		expect(describeGrantReminder({ grant: kept }, NOW)).toMatchObject({
			label: 'Comped · paid plan starts September 24',
			detail: 'Paid plan starts September 24',
		});
	});

	// One spot, one message: from WARNED on, the countdown is what shows there.
	it('yields to the expiry countdown once the runner stages the grant', () => {
		expect(describeGrantReminder({ grant: grant({ currentStage: 'WARNED', endsAt: daysFromNow(5) }) }, NOW)).toBeNull();
	});

	it('stays quiet for a trial that has already ended', () => {
		expect(
			describeGrantReminder({ grant: grant({ isActive: false, status: 'EXPIRED', endsAt: daysFromNow(-1) }) }, NOW),
		).toBeNull();
	});

	it('still says Trial when the grant carries no usable end date', () => {
		expect(describeGrantReminder({ grant: grant({ endsAt: null }) }, NOW)).toEqual({
			pill: 'Trial',
			label: 'Trial',
			detail: 'Trial cluster',
			endsOn: null,
		});
	});
});

describe('upgradeSearch', () => {
	// Hobbyist is a smaller plan than a comp runs, so the editor would open on a tier it greys out.
	it('opens the editor on Hobbyist for a trial only, and asks to keep a comp that can be kept', () => {
		expect(upgradeSearch({ grant: grant() })).toEqual({ upgrade: 'hobbyist' });
		expect(upgradeSearch({ grant: grant({ source: 'comped' }) })).toEqual({});
		expect(upgradeSearch({ grant: grant({ source: 'comped', continueAsPaid: null }) })).toEqual({ upgrade: 'keep' });
		expect(upgradeSearch({ grant: null, plans: [{ planId: 'fabric-block-trial' }] as never })).toEqual({
			upgrade: 'hobbyist',
		});
		expect(upgradeSearch({ grant: null, plans: [{ planId: 'fabric-block-level-1' }] as never })).toEqual({});
	});
});

describe('voucherLabel', () => {
	it('names what the grant is and when it lapses', () => {
		expect(voucherLabel(grant({ source: 'comped' }))).toBe('Complimentary plan · ends September 24');
	});

	it('drops the date when there is none', () => {
		expect(voucherLabel(grant({ endsAt: null }))).toBe('Trial');
	});
});
