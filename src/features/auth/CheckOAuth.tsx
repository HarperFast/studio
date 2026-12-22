import { fetchCurrentUser } from '@/features/auth/queries/getCurrentUser';
import { authStore, OverallAppSignIn } from '@/features/auth/store/authStore';
import { clearOAuthErrorParamsFromUrl } from '@/lib/urls/clearOAuthErrorParams';
import { clearOAuthHandoffCodeFromUrl, readOAuthHandoffCodeFromUrl } from '@/lib/urls/oauthHandoff';
import { redirectFromFragment, redirectSearch } from '@/lib/urls/postSignInRedirect';
import { Link, useNavigate } from '@tanstack/react-router';
import { LoaderCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { AuthHeading } from './components/AuthHeading';
import { getOAuthErrorMessage, OAUTH_GENERIC_ERROR_MESSAGE } from './getOAuthErrorMessage';
import { useCompleteCloudSignIn } from './hooks/useCloudSignIn';
import { redeemOAuthHandoff } from './redeemOAuthHandoff';

type Check = { mounts: number };

/**
 * StrictMode remounts within one commit, so its second effect holds the first one's check instead of starting another.
 * A page gone past that releases its check for good: no mount can hold it again, so it never acts again, and a later
 * visit starts its own.
 */
let checking: Check | null = null;

function hold(check: Check) {
	check.mounts++;
	return () => {
		check.mounts--;
		queueMicrotask(() => {
			if (check.mounts === 0 && checking === check) {
				checking = null;
			}
		});
	};
}

export function CheckOAuth() {
	const navigate = useNavigate();
	const [redirect] = useState(() => redirectFromFragment(window.location.hash));
	const signInSearch = redirectSearch(redirect);
	const completeSignIn = useCompleteCloudSignIn({ redirect });

	useEffect(() => {
		if (checking) {
			return hold(checking);
		}
		const check: Check = { mounts: 0 };
		checking = check;
		const stillCurrent = () => check.mounts > 0;
		// Promise.resolve().then(...), not a plain async IIFE: the body must not run before `hold` below counts this mount.
		void Promise.resolve().then(async () => {
			try {
				if (!stillCurrent()) {
					return;
				}
				// Hash router: `useSearch` only sees the hash's own query string, so the
				// plugin's pre-hash error/reason params need `window.location.search` directly.
				const params = new URLSearchParams(window.location.search);
				const oauthErrorMessage = getOAuthErrorMessage(params.get('error'), params.get('reason'));
				// Isolated: a throw here (e.g. a throttled history.replaceState) must not
				// skip the toast/navigate below, which is the one thing a failed sign-in
				// redirect needs to show.
				try {
					clearOAuthErrorParamsFromUrl();
				} catch (error) {
					console.debug('Failed to clear OAuth error params from the URL, carrying on:', error);
				}

				if (oauthErrorMessage) {
					toast.error(oauthErrorMessage, { duration: 10_000 });
					await navigate({ to: '/sign-in', search: signInSearch });
					return;
				}

				// Read before the session is picked up: a sign-out or another sign-in in this tab meanwhile supersedes
				// this callback, which must then neither publish its user nor continue to `redirect`. These counters are
				// this tab's own; another tab's sign-in only reaches this one through the session cookie.
				const signOutGeneration = authStore.getSignOutGeneration(OverallAppSignIn);
				const signInRevision = authStore.getSignInRevision(OverallAppSignIn);

				// A sign-in the CM hands to this origin (a Studio PR preview) arrives as a single-use code,
				// cleared before the redeem so a reload cannot present it again. A failed redeem still
				// checks for a session, which an earlier redeem on this page may have made.
				const handoffCode = readOAuthHandoffCodeFromUrl();
				if (handoffCode) {
					try {
						clearOAuthHandoffCodeFromUrl();
					} catch (error) {
						console.debug('Failed to clear the OAuth handoff code from the URL, carrying on:', error);
					}
					await redeemOAuthHandoff(handoffCode).catch((error) => {
						console.debug('OAuth sign-in handoff failed, checking for a session anyway:', error);
					});
					if (!stillCurrent()) {
						return;
					}
				}

				const user = await fetchCurrentUser().catch(() => null);
				if (!stillCurrent()) {
					return;
				}
				if (!user) {
					toast.error(OAUTH_GENERIC_ERROR_MESSAGE, {
						duration: 10_000,
					});
					await navigate({ to: '/sign-in', search: signInSearch });
					return;
				}
				const superseded = authStore.getSignOutGeneration(OverallAppSignIn) !== signOutGeneration
					|| authStore.getSignInRevision(OverallAppSignIn) !== signInRevision;
				const entered = !superseded && await completeSignIn(user, { stillCurrent });
				if (!entered && stillCurrent()) {
					// Without `redirect`: whoever this tab belongs to now never resumes this callback's authorization.
					await navigate({ to: '/sign-in' });
				}
			} finally {
				if (checking === check) {
					checking = null;
				}
			}
		}).catch((error) => {
			// console.debug, not console.error: the RUM SDK promotes console.error to an
			// Error Tracking event (authStore.ts's reportLogoutFailure, #1658, same reason).
			console.debug('OAuth sign-in check failed, carrying on:', error);
		});
		return hold(check);
		// We only want this to fire once.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	return (
		<div role="status" aria-live="polite" className="auth-form flex flex-col gap-4">
			<AuthHeading icon={LoaderCircle} title="Checking..." subtitle="We’re confirming your sign-in." loading />

			<div className="auth-links">
				<Link
					className="text-sm"
					to="/sign-in"
					search={signInSearch}
				>
					Try signing in again
				</Link>
			</div>
		</div>
	);
}
