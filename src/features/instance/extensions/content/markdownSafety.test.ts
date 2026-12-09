import {
	MAX_MARKDOWN_URL_LENGTH,
	safeLinkUrl,
	sanitizeMarkdownTree,
} from '@/features/instance/extensions/content/markdownSafety';
import type { Root } from 'hast';
import { describe, expect, it } from 'vitest';

describe('safeLinkUrl', () => {
	it.each([
		['https://example.com/docs?a=1#b', 'https://example.com/docs?a=1#b'],
		['HTTP://Example.com', 'http://example.com/'],
		['mailto:ops@example.com', 'mailto:ops@example.com'],
	])('opens %s', (value, url) => {
		expect(safeLinkUrl(value)).toBe(url);
	});

	it.each([
		'javascript:alert(1)',
		'JaVaScRiPt:alert(1)',
		' javascript:alert(1)',
		'data:text/html,<script>alert(1)</script>',
		'vbscript:msgbox(1)',
		'file:///etc/passwd',
		'/instance/config',
		'../config',
		'#footnote-1',
		'//evil.example.com',
		'',
	])('refuses %j', (value) => {
		expect(safeLinkUrl(value)).toBe('');
	});

	it('refuses an address longer than Studio writes, as given or once escaped', () => {
		const base = 'https://example.com/';
		expect(safeLinkUrl(base + 'a'.repeat(MAX_MARKDOWN_URL_LENGTH - base.length))).toHaveLength(
			MAX_MARKDOWN_URL_LENGTH,
		);
		expect(safeLinkUrl(base + 'a'.repeat(MAX_MARKDOWN_URL_LENGTH - base.length + 1))).toBe('');
		// Each "é" is escaped to six characters.
		expect(safeLinkUrl(base + 'é'.repeat(400))).toBe('');
	});
});

describe('sanitizeMarkdownTree', () => {
	it('checks every address and drops raw HTML, however the tree was made', () => {
		const tree: Root = {
			type: 'root',
			children: [
				{ type: 'raw', value: '<script>alert(1)</script>' } as never,
				{
					type: 'element',
					tagName: 'a',
					properties: { href: 'javascript:alert(1)' },
					children: [{ type: 'element', tagName: 'img', properties: { src: 'data:image/png,x' }, children: [] }],
				},
			],
		};
		expect(sanitizeMarkdownTree(tree)).toEqual({
			type: 'root',
			children: [{
				type: 'element',
				tagName: 'a',
				properties: { href: '' },
				children: [{ type: 'element', tagName: 'img', properties: { src: '' }, children: [] }],
			}],
		});
	});
});
