import { authStore, OverallAppSignIn } from '@/features/auth/store/authStore';
import { errorStatus } from '@/lib/errorStatus';

/** A write refused before anything was sent, so nothing can have changed. */
export class WriteNotSent extends Error {}

/** Read when the person asks for the write: a mutation paused offline may run in a later session. */
export interface SessionBound {
	signOutGeneration: number;
}

export const withSession = <T>(write: T): T & SessionBound => ({
	...write,
	signOutGeneration: authStore.getSignOutGeneration(OverallAppSignIn),
});

export const signedOutSince = (generation: number) => authStore.getSignOutGeneration(OverallAppSignIn) !== generation;

export function assertSameSession(generation: number) {
	if (signedOutSince(generation)) { throw new WriteNotSent('The session ended before the change was sent.'); }
}

/** Whether a failed write certainly changed nothing: refused before sending, or answered with a 4xx. */
export function wasNotApplied(error: unknown) {
	const status = errorStatus(error);
	return error instanceof WriteNotSent || (status !== undefined && status >= 400 && status < 500);
}

// Each write shows its failure in its own dialog, so the global toast stays out; the RUM report stays in.
export const inlineWriteMeta = { skipGlobalErrorToast: true };
export const reportWriteFailure = (error: Error) => console.error(error);
