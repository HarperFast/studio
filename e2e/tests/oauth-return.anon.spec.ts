import { expect, type Page, test } from '@playwright/test';
import { centralManager, instances, instancesPath } from './mockCentralManager';

/** Goes to Google and back, which loads Studio anew. */
async function signInWithGoogle(page: Page) {
	const back = page.waitForURL(({ hash }) => hash.startsWith('#/check-oauth'));
	await page.getByRole('link', { name: 'Sign in with Google' }).click();
	await back;
}

test('a cancelled Google sign-in says so, and trying again opens the page first asked for', async ({ page }) => {
	const server = centralManager();
	await server.serve(page);
	let cancelled = true;
	// Central manager's OAuth plugin sends the browser back to `redirect`, with what went wrong before its hash.
	await page.route('**/oauth/google/login?*', route => {
		const back = new URL(new URL(route.request().url()).searchParams.get('redirect')!);
		if (cancelled) {
			back.searchParams.set('error', 'oauth_failed');
			back.searchParams.set('reason', 'access_denied');
		} else {
			server.signedIn = true;
		}
		return route.fulfill({ status: 302, headers: { location: back.href } });
	});
	await page.goto(`/#${instancesPath}`);
	await signInWithGoogle(page);
	await expect(page.getByText('Sign-in was cancelled.')).toBeVisible();
	cancelled = false;
	await signInWithGoogle(page);
	await expect(instances(page)).toContainText('ins-one');
});
