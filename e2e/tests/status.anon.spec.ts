import { expect, test } from '@playwright/test';
import { clusterPath, connectToCluster, mockSignedInStudio } from './mockStudio';

const hour = 3_600_000;

test('the range and resolution picked on Status are what the charts ask for, also after a reload and after Back', async ({ page }) => {
	await mockSignedInStudio(page);
	const operations = await connectToCluster(page, { get_analytics: [] });
	const range = page.getByRole('combobox', { name: 'Time range' });
	const resolution = page.getByRole('combobox', { name: 'Resolution' });
	const expectDayByTheHour = async (metric: string) => {
		await expect(range).toContainText('Last 24 hours');
		await expect(resolution).toContainText('1 hour');
		await expect.poll(() => {
			const asked = operations.filter(sent => sent.metric === metric).at(-1);
			return asked && { window: Number(asked.end_time) - Number(asked.start_time), bucket: asked.bucket_ms };
		}).toEqual({ window: 24 * hour, bucket: hour });
		operations.length = 0;
	};

	await page.goto(`${clusterPath}/status`);
	await range.click();
	await page.getByRole('option', { name: 'Last 24 hours' }).click();
	await resolution.click();
	await page.getByRole('option', { name: /^1 hour/ }).click();
	await expectDayByTheHour('memory');

	await page.getByRole('tab', { name: 'Storage' }).click();
	await expectDayByTheHour('table-size');
	await page.reload();
	await expectDayByTheHour('table-size');

	await page.goto(`${clusterPath}/databases`);
	await expect(range).toBeHidden();
	await page.goBack();
	await expectDayByTheHour('table-size');
});
