import type { Page } from '@playwright/test';

/** Must match `signInMarkerKey(OverallAppSignIn)` in `src/features/auth/store/signInMarkers.ts`, which e2e can't import. */
export const appSignInMarker = 'Studio:PotentiallyAuthenticated:OverallAppSignIn';

/**
 * Marks the app signed in before the page loads, so it checks the mocked session instead of showing sign-in. Only in
 * the top frame: an init script also runs in each same-origin `about:blank` frame the page opens after it loads, and
 * writing the marker again there would hide what the app itself did with it.
 */
export function rememberAppSignIn(page: Page) {
	return page.addInitScript((key) => {
		if (window === window.top) {
			localStorage.setItem(key, 'fixture');
		}
	}, appSignInMarker);
}
