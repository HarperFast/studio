import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const buildDir = path.join(import.meta.dirname, '../../web');
const npm = createRequire(import.meta.url);

/** Answered by `serveBuiltStudio`, not a server. HTTPS, so the page counts as secure. */
export const builtStudioOrigin = 'https://studio.test';

/** Loads Studio from the `web/` build and reaches nothing else, so a live site can't change a picture. */
export async function serveBuiltStudio(page: Page) {
	await page.routeWebSocket('**/*', () => {});
	await page.route('**/*', route => {
		const url = new URL(route.request().url());
		if (url.origin === builtStudioOrigin) {
			return route.fulfill({ path: path.join(buildDir, url.pathname === '/' ? 'index.html' : url.pathname) });
		}
		// Every page asks for the notices. Refusing it draws an error toast about 6 seconds later.
		if (url.pathname.endsWith('/SystemStatus/')) { return route.fulfill({ json: [] }); }
		if (url.hostname !== 'fonts.googleapis.com') { return route.abort(); }
		return url.searchParams.has('family')
			? route.fulfill({ contentType: 'text/css', body: googleFontsCss(url.searchParams.getAll('family')) })
			: route.fulfill({ path: npm.resolve(`@fontsource${url.pathname}`) });
	});
}

/**
 * Google's font files, from their npm packages. A family is `Ubuntu:ital,wght@0,400;1,700` or `Ubuntu:wght@400;700`.
 * One that isn't installed throws, which fails the test: add its `@fontsource` package.
 */
function googleFontsCss(families: string[]) {
	return families.flatMap(family => {
		const [name, axes = 'wght@400'] = family.split(':');
		const font = name.toLowerCase().replaceAll(' ', '-');
		return axes.split('@')[1].split(';').map(variant => {
			const [weight, italic] = variant.split(',').reverse();
			const css = npm.resolve(`@fontsource/${font}/latin-${weight}${italic === '1' ? '-italic' : ''}.css`);
			return readFileSync(css, 'utf8').replaceAll('./files/', `/${font}/files/`);
		});
	}).join('\n');
}
