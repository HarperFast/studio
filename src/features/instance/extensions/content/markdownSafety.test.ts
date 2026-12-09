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
	const element = (tagName: string, properties: Record<string, unknown> = {}, children: unknown[] = []) => ({
		type: 'element',
		tagName,
		properties,
		children,
	});
	const sanitize = (...children: unknown[]) => sanitizeMarkdownTree({ type: 'root', children } as Root).children;

	it('keeps what GFM writes', () => {
		const tree = [
			element('h2', { id: 'footnote-label', className: ['sr-only'] }, [{ type: 'text', value: 'Footnotes' }]),
			element('ol', { start: 3 }, [
				element('li', { id: 'user-content-fn-1', className: ['task-list-item'] }, [
					element('input', { type: 'checkbox', checked: true, disabled: true }),
					element('a', {
						href: 'https://example.com/',
						title: 'Docs',
						dataFootnoteBackref: '',
						ariaLabel: 'Back to reference 1',
						className: ['data-footnote-backref'],
					}),
				]),
			]),
			element('sup', {}, [
				element('a', { id: 'user-content-fnref-1', dataFootnoteRef: true, ariaDescribedBy: ['footnote-label'] }),
			]),
			element('table', {}, [element('tbody', {}, [element('tr', {}, [element('td', { align: 'center' })])])]),
			element('pre', {}, [element('code', { className: ['language-sh'], copyLabel: 'Setup, code block 1 (sh)' })]),
			element('img', { src: 'https://example.com/a.png', alt: 'A', title: 'A' }),
		];
		expect(sanitize(...tree)).toEqual(tree);
	});

	it('checks every address', () => {
		expect(sanitize(element('a', { href: 'javascript:alert(1)' }, [element('img', { src: 'data:image/png,x' })])))
			.toEqual([element('a', { href: '' }, [element('img', { src: '' })])]);
	});

	// Markdown can't write any of these. A tree that didn't come from it, as from a broken worker, put each
	// on the page while only raw nodes and addresses were checked.
	it.each<[string, unknown, unknown[]]>([
		['raw HTML', { type: 'raw', value: '<script>alert(1)</script>' }, []],
		['a comment', { type: 'comment', value: 'x' }, []],
		[
			'a script, with what it holds',
			element('script', { async: true, src: 'https://evil.example/x.js' }, [{
				type: 'text',
				value: 'alert(1)',
			}]),
			[],
		],
		['a frame', element('iframe', { srcDoc: '<script>alert(1)</script>' }), []],
		['a style sheet', element('style', {}, [{ type: 'text', value: 'body{display:none}' }]), []],
		['a refresh', element('meta', { httpEquiv: 'refresh', content: '0;url=https://evil.example' }), []],
		['a div', element('div', {}, [{ type: 'text', value: 'x' }]), []],
		['a text input', element('input', { type: 'text', value: 'x' }), []],
		['inner HTML', element('p', { dangerouslySetInnerHTML: { __html: '<img src=x onerror=alert(1)>' } }), [
			element('p'),
		]],
		['a handler', element('p', { onClick: 'alert(1)', onMouseOver: () => {} }), [element('p')]],
		['a style', element('p', { style: 'background:url(https://evil.example/beacon)' }), [element('p')]],
		['a style on a cell beyond alignment', element('td', { style: 'text-align:left;background:url(x)' }), [
			element('td'),
		]],
		["a class from Studio's own styles", element('li', { className: ['fixed', 'inset-0', 'z-50', 'task-list-item'] }), [
			element('li', { className: ['task-list-item'] }),
		]],
		["an id that could stand in for Studio's", element('li', { id: 'root' }), [element('li')]],
		['a value that is no primitive', element('a', { title: { toString: () => 'x' }, href: ['https://e.com'] }), [
			element('a', { href: '' }),
		]],
		['an enabled checkbox', element('input', { type: 'checkbox', checked: 'yes', disabled: false }), [
			element('input', { type: 'checkbox', disabled: true }),
		]],
		['text that is no text', { type: 'text', value: { length: 1 } }, []],
	])('drops %s', (_label, node, kept) => {
		expect(sanitize(node)).toEqual(kept);
	});

	it("keeps an ordered list's start only as a number CommonMark can write", () => {
		const starts = [0, 3, 999_999_999, -1, 2.5, 1_000_000_000, Number.NaN, Infinity, '3', [3], true];
		expect(sanitize(...starts.map((start) => element('ol', { start })))).toEqual([
			element('ol', { start: 0 }),
			element('ol', { start: 3 }),
			element('ol', { start: 999_999_999 }),
			...starts.slice(3).map(() => element('ol')),
		]);
	});

	it('reads a deep tree without recursion', () => {
		let deep: unknown = { type: 'text', value: 'x' };
		for (let index = 0; index < 100_000; index++) {
			deep = element('blockquote', {}, [deep]);
		}
		expect(sanitize(deep)).toHaveLength(1);
	});
});
