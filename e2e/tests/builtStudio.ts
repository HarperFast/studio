import type { Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

const buildDir = path.join(import.meta.dirname, '../../web');

/** No server: `serveBuiltStudio` answers every request to it. HTTPS, so the page counts as secure. */
export const builtStudioOrigin = 'https://studio.test';

/**
 * Loads Studio from the `web/` build and lets nothing out to the network, so a picture of a page depends only on this
 * checkout and the container. Google Fonts is answered from the same font files, installed from npm.
 */
export async function serveBuiltStudio(page: Page) {
	const fontDir = path.dirname(createRequire(import.meta.url).resolve('@fontsource/ubuntu/package.json'));
	const fontCss = await Promise.all(
		['400', '500', '700'].map(weight => readFile(path.join(fontDir, `latin-${weight}.css`), 'utf8')),
	);
	await page.route('**/*', route => {
		const { hostname, origin, pathname } = new URL(route.request().url());
		if (origin === builtStudioOrigin) {
			return route.fulfill({ path: path.join(buildDir, pathname === '/' ? 'index.html' : pathname) });
		}
		if (hostname !== 'fonts.googleapis.com') { return route.abort(); }
		return pathname.startsWith('/files/')
			? route.fulfill({ path: path.join(fontDir, pathname) })
			: route.fulfill({ contentType: 'text/css', body: fontCss.join('\n') });
	});
}
