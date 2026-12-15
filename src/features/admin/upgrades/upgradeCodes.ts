/**
 * Central manager's codes for why an upgrade was left out or failed, in words. Written from its lists at
 * central-manager#1280 (`SKIP_CODE` in `src/lib/upgrades/cycles.js`, `FAILURE_CODE` in
 * `src/lib/workflows/failureCodes.js`, the health gate's `CHECK` in `.../upgrade/healthGate.js`). A code missing here is
 * shown as it came.
 */
const SKIP_CODES: Record<string, string> = {
	'no-version': 'No instance reports a version',
	'mixed-majors': 'Instances run two majors',
	'no-build': 'No build ready for it',
	'exception': 'Upgrade exception',
	'up-to-date': 'Already current',
	'ahead': 'An instance is ahead of the build',
	'stay-unavailable': 'Its stay build is unavailable',
	'paused': 'Build paused after the pin',
	'withdrawn': 'Build withdrawn after the pin',
	'held-by-stage': 'Held behind its stage cluster',
	'held-by-failures': 'Held after production failures',
	'late': 'Out of time this month',
	'missed': 'Not started on either day',
	'refused': 'Start refused',
	'superseded': 'Replaced by a newer round',
	'first-batch-failed': "The round's first batch failed",
	'suspended': 'Stopped by billing',
	'plan-changed': 'Left the free tier',
};

const FAILURE_CODES: Record<string, string> = {
	'timeout': 'An instance took too long',
	'instance-missing': 'An instance went missing',
	'instance-failed': 'An instance did not come back',
	'host-degraded': 'A host was unhealthy',
	'host-manager-refused': 'Host Manager refused the update',
	'instance-busy': 'An instance was busy',
	'preflight': 'The preflight refused it',
	'health-gate': 'Health check failed',
	'build-not-started': 'The new build did not start',
	'abandoned': 'Stopped by staff',
};

const HEALTH_CHECKS: Record<string, string> = {
	'running': 'not running the new build',
	'host-manager-result': 'Host Manager reported a failure',
	'public-hostname': 'not answering on its public hostname',
	'replication': 'replication not caught up',
	'failover-ready': 'not ready for failover again',
	'soak': 'passed too late to soak',
	'new-build': 'another build still serving',
	'component-load': 'a component did not load',
	'component-report': 'a component reported a problem',
	'component-unread': 'its components could not be read',
};

const own = (table: Record<string, string>, code: string) => (Object.hasOwn(table, code) ? table[code] : undefined);

export const skipCodeLabel = (code: string) => own(SKIP_CODES, code);

/**
 * A failure in words, `null` when neither part is known; the raw `code: check` stays the caller's secondary text. A
 * known code with an unknown check keeps the check as it came.
 */
export function failureLabel(failureCode?: string | null, failedCheck?: string | null): string | null {
	const failure = failureCode ? own(FAILURE_CODES, failureCode) : undefined;
	const check = failedCheck ? own(HEALTH_CHECKS, failedCheck) ?? failedCheck : undefined;
	if (!failure) { return null; }
	return check ? `${failure}: ${check}` : failure;
}

/** The raw codes of a failure, as central manager records them. */
export const failureCodeText = (failureCode?: string | null, failedCheck?: string | null) =>
	[failureCode, failedCheck].filter(Boolean).join(': ');
