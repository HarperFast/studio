import { expect, test } from '@playwright/test';

test('the browser cannot reach the Datadog RUM intake', async ({ page }) => {
	await page.goto('/');

	const outcome = await page.evaluate(() =>
		fetch('https://browser-intake-datadoghq.com/', { mode: 'no-cors' }).then(() => 'reached', () => 'blocked')
	);

	expect(outcome).toBe('blocked');
});
