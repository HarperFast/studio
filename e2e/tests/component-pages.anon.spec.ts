import { expect, test } from '@playwright/test';
import { clusterPath, connectToCluster, mockSignedInStudio } from './mockStudio';

// Wide enough for the section bar to list every page rather than fold into a menu.
test.use({ viewport: { width: 1920, height: 1080 } });

test.beforeEach(({ page }) => mockSignedInStudio(page));

/** A page that `@acme/cache`, a plugin of the shop application, declares in its config, as Harper passes it on. */
const cachePage = {
	component: 'shop.@acme/cache',
	application: 'shop',
	plugins: ['@acme/cache'],
	id: 'overview',
	name: 'Cache',
	placement: 'tab',
	icon: 'database-zap',
	access: { operations: ['purge_cache'], reads: ['cache_stats'] },
	content: {
		kind: 'sections',
		sections: [
			{
				type: 'stats',
				items: [{ label: 'Entries', value: { kind: 'operation', operation: 'cache_stats', path: 'entries' } }],
			},
			{
				type: 'actions',
				actions: [{
					label: 'Purge products',
					confirm: 'Shoppers wait while the cache fills again.',
					request: { operation: 'purge_cache', tag: 'products' },
					successMessage: 'Purged the products tag',
				}],
			},
		],
	},
};

test("a plugin's page opens from the section bar, and runs its action only once the request is confirmed", async ({ page }) => {
	let entries = 128;
	const operations = await connectToCluster(page, {
		get_studio_configuration: { pages: [cachePage] },
		cache_stats: () => ({ entries }),
		purge_cache: () => {
			entries = 31;
			return { message: 'Purged 97 entries' };
		},
	});
	const purges = () => operations.filter(({ operation }) => operation === 'purge_cache');

	await page.goto(`${clusterPath}/databases`);
	await page.getByRole('navigation', { name: 'Studio sections' }).getByRole('link', { name: 'Cache' }).click();
	await expect(page.getByRole('heading', { name: 'Cache', exact: true })).toBeVisible();
	await expect(page.getByText('128', { exact: true })).toBeVisible();

	const dialog = page.getByRole('alertdialog', { name: 'Purge products?' });
	await page.getByRole('button', { name: 'Purge products' }).click();
	await expect(dialog).toContainText('Shoppers wait while the cache fills again.');
	await expect(dialog.getByLabel('Request')).toContainText('"tag": "products"');
	await dialog.getByRole('button', { name: 'Cancel' }).click();
	await expect(dialog).toBeHidden();
	expect(purges()).toEqual([]);

	await page.getByRole('button', { name: 'Purge products' }).click();
	await dialog.getByRole('button', { name: 'Purge products' }).click();
	await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Purged the products tag' })).toBeVisible();
	await expect(page.getByText('31', { exact: true })).toBeVisible();
	expect(purges()).toEqual([{ operation: 'purge_cache', tag: 'products' }]);
});
