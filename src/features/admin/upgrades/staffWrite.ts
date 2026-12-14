import { authStore, OverallAppSignIn } from '@/features/auth/store/authStore';
import { errorStatus } from '@/lib/errorStatus';

/** A write refused before anything was sent, so nothing can have changed. */
export class WriteNotSent extends Error {}

interface Session {
	signOutGeneration: number;
	signInRevision: number;
}

const currentSession = (): Session => ({
	signOutGeneration: authStore.getSignOutGeneration(OverallAppSignIn),
	signInRevision: authStore.getSignInRevision(OverallAppSignIn),
});

/** Read when the person asks for the write: a mutation paused offline may run in a later session, or another's. */
export interface SessionBound {
	session: Session;
}

export const withSession = <T>(write: T): T & SessionBound => ({ ...write, session: currentSession() });

export function sessionChangedSince({ signOutGeneration, signInRevision }: Session) {
	const now = currentSession();
	return now.signOutGeneration !== signOutGeneration || now.signInRevision !== signInRevision;
}

export function assertSameSession(session: Session) {
	if (sessionChangedSince(session)) { throw new WriteNotSent('The session changed before the change was sent.'); }
}

/** Whether a failed write certainly changed nothing: refused before sending, or answered with a 4xx. */
export function wasNotApplied(error: unknown) {
	const status = errorStatus(error);
	return error instanceof WriteNotSent || (status !== undefined && status >= 400 && status < 500);
}

// Each write shows its failure in its own dialog, so the global toast stays out; the RUM report stays in.
export const inlineWriteMeta = { skipGlobalErrorToast: true };
// A refusal is an answer the dialog shows, not a failure to report.
export const reportWriteFailure = (error: Error) => {
	if (!wasNotApplied(error)) { console.error(error); }
};
