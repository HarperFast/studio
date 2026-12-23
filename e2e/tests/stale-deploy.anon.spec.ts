import { expect, type Page, test } from '@playwright/test';
import { mockSignedInStudio, organization } from './mockStudio';

// The next deploy takes every file of this build off the server. This is the one that a search needs.
const searchDialog = /\/assets\/SearchDialog-[^/]+\.js$/;
const search = (page: Page) => page.getByRole('button', { name: 'Search Studio' });
/** A reload is a page load, which gets as long as any other. */
const reloads = { timeout: 30_000 };

async function openTab(page: Page) {
	const tab = { loads: 0 };
	page.on('load', () => tab.loads++);
	await mockSignedInStudio(page);
	return tab;
}

test.beforeEach(async ({ request }) => {
	const studio = await (await request.get('/')).text();
	test.skip(studio.includes('/@vite/client'), 'A dev server names no file by its hash, so no deploy takes one away.');
});

test('a tab left open across a deploy reloads itself, and carries on where it was', async ({ page }) => {
	const tab = await openTab(page);
	await page.route(searchDialog, route => tab.loads > 1 ? route.fallback() : route.fulfill({ status: 404 }));
	await page.goto(`/#/${organization.id}/users`);
	await search(page).click();
	await expect.poll(() => tab.loads, reloads).toBe(2);
	await expect(page).toHaveURL(new RegExp(`/#/${organization.id}/users$`));
	await search(page).click();
	await expect(page.getByRole('combobox', { name: 'Search organizations and clusters' })).toBeVisible();
	expect(tab.loads).toBe(2);
});

test('a tab that has just reloaded and still lacks a file says so, rather than reload again', async ({ page }) => {
	const tab = await openTab(page);
	await page.route(searchDialog, route => route.fulfill({ status: 404 }));
	await page.goto(`/#/${organization.id}`);
	await search(page).click();
	await expect.poll(() => tab.loads, reloads).toBe(2);
	await search(page).click();
	await expect(page.getByRole('alert')).toContainText('Search couldn’t load');
	expect(tab.loads).toBe(2);
});
