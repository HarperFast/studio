import { expect, test } from '@playwright/test';
import { blockedDomains } from '../blockedDomains';

const subdomains = ['quota.browser-intake-datadoghq.com', 'www.googletagmanager.com', 'static.reo.dev'];

for (const host of [...blockedDomains, ...subdomains]) {
	test(`the browser cannot resolve ${host}`, async ({ page }) => {
		await page.goto('/');
		const probeUrl = `https://${host}/`;
		const errors: (string | undefined)[] = [];
		page.on('requestfailed', (request) => {
			if (request.url() === probeUrl) { errors.push(request.failure()?.errorText); }
		});

		const outcome = await page.evaluate(
			(url) => fetch(url, { mode: 'no-cors' }).then(() => 'reached', () => 'failed'),
			probeUrl,
		);

		expect(outcome).toBe('failed');
		await expect.poll(() => errors.length).toBeGreaterThan(0);
		expect(errors).toEqual(['net::ERR_NAME_NOT_RESOLVED']);
	});
}
