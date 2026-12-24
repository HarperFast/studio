import { expect, test } from '@playwright/test';

for (const host of ['browser-intake-datadoghq.com', 'quota.browser-intake-datadoghq.com']) {
	test(`the browser cannot resolve ${host}`, async ({ page }) => {
		await page.goto('/');
		const failed = page.waitForEvent('requestfailed', (request) => new URL(request.url()).host === host);

		await page.evaluate(
			(url) => fetch(url, { mode: 'no-cors' }).then(() => {}, () => {}),
			`https://${host}/`,
		);

		expect((await failed).failure()?.errorText).toBe('net::ERR_NAME_NOT_RESOLVED');
	});
}
