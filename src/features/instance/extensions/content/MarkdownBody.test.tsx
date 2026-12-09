/** @vitest-environment jsdom */
import {
	deepestLineNesting,
	MarkdownBody,
	MAX_MARKDOWN_NESTING,
	safeLinkUrl,
} from '@/features/instance/extensions/content/MarkdownBody';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const copyText = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/useCopyToClipboard', () => ({ useCopyTextToClipboard: () => copyText }));

afterEach(cleanup);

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
});

describe('deepestLineNesting', () => {
	it.each<[string, number]>([
		['plain text', 0],
		['> quoted', 1],
		['>>> quoted', 3],
		['> - > 1. item', 4],
		['  - item', 1],
		['-not a list', 0],
		['line one\n> > two\nthree', 2],
	])('reads %j as %i deep', (markdown, depth) => {
		expect(deepestLineNesting(markdown)).toBe(depth);
	});
});

describe('MarkdownBody', () => {
	function draw(markdown: string, name?: string) {
		return render(<MarkdownBody markdown={markdown} name={name} />).container;
	}

	it('draws GitHub-flavoured Markdown with section headings starting at h3', () => {
		const container = draw([
			'# Setup',
			'',
			'Some **bold** and `code`.',
			'',
			'- [x] done',
			'- todo',
			'',
			'| A | B |',
			'| - | - |',
			'| 1 | 2 |',
			'',
			'~~gone~~',
		].join('\n'));
		expect(screen.getByRole('heading', { level: 3, name: 'Setup' })).toBeTruthy();
		expect(container.querySelector('strong')?.textContent).toBe('bold');
		expect(container.querySelector('code')?.textContent).toBe('code');
		expect(screen.getAllByRole('listitem')).toHaveLength(2);
		expect(screen.getByRole('checkbox')).toHaveProperty('checked', true);
		expect(screen.getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['1', '2']);
		expect(container.querySelector('del')?.textContent).toBe('gone');
	});

	it('opens an allowed link in a new tab without handing it Studio', () => {
		draw('[Docs](https://example.com/docs) and [mail](mailto:ops@example.com) and https://example.org');
		// Saying so to a screen reader, as a sighted viewer sees the tab open.
		const docs = screen.getByRole('link', { name: 'Docs (opens in a new tab)' });
		expect(docs.getAttribute('href')).toBe('https://example.com/docs');
		expect(docs.getAttribute('target')).toBe('_blank');
		expect(docs.getAttribute('rel')).toBe('noopener noreferrer');
		// A mail address opens the mail app instead.
		const mail = screen.getByRole('link', { name: 'mail' });
		expect(mail.getAttribute('href')).toBe('mailto:ops@example.com');
		expect(mail.hasAttribute('target')).toBe(false);
		expect(screen.getByRole('link', { name: 'https://example.org (opens in a new tab)' }).getAttribute('href')).toBe(
			'https://example.org/',
		);
	});

	it('draws any other link as its text', () => {
		const container = draw('[run](javascript:alert(1)) [home](/instance) [top](#top) [data](data:text/html,hi)');
		expect(screen.queryAllByRole('link')).toEqual([]);
		expect(container.querySelector('[href]')).toBeNull();
		expect(container.textContent).toBe('run home top data');
	});

	it('drops raw HTML rather than drawing it', () => {
		const container = draw(
			'Before <script>alert(1)</script><img src="x" onerror="alert(1)"> after\n\n<div>block</div>',
		);
		expect(container.querySelector('script, img')).toBeNull();
		// The wrapper and the paragraph only: the block of HTML is gone.
		expect([...container.querySelectorAll('*')].map((element) => element.tagName)).toEqual(['DIV', 'P']);
		expect(container.innerHTML).not.toContain('onerror');
		expect(container.textContent).not.toContain('block');
		expect(container.textContent).toContain('Before');
	});

	it('never loads an image, drawing a link to it named by its alt text', () => {
		const container = draw(
			'![Architecture](https://example.com/a.png) ![](https://example.com/b.png) ![x](javascript:1)',
		);
		expect(container.querySelector('img')).toBeNull();
		expect(screen.getByRole('link', { name: 'Architecture (opens in a new tab)' }).getAttribute('href')).toBe(
			'https://example.com/a.png',
		);
		expect(screen.getByRole('link', { name: 'Image (opens in a new tab)' }).getAttribute('href')).toBe(
			'https://example.com/b.png',
		);
		expect(screen.getAllByRole('link')).toHaveLength(2);
	});

	it('draws a linked image, such as a badge, as its alt text inside the one link', () => {
		const container = draw('[![build passing](https://ci.example.com/badge.svg)](https://ci.example.com/run/1)');
		const link = screen.getByRole('link', { name: 'build passing (opens in a new tab)' });
		expect(link.getAttribute('href')).toBe('https://ci.example.com/run/1');
		expect(container.querySelectorAll('a')).toHaveLength(1);
		expect(container.querySelector('img')).toBeNull();
	});

	it('draws a fenced block as code whose copy button copies it, each button named apart', () => {
		draw('```sh\nnpm run build\nnpm start\n```\n\nThen:\n\n```\ncurl localhost\n```', 'Setup');
		expect(document.querySelector('pre')?.textContent).toBe('npm run build\nnpm start');
		fireEvent.click(screen.getByRole('button', { name: 'Copy Setup, code block 1 (sh)' }));
		expect(copyText).toHaveBeenLastCalledWith('npm run build\nnpm start');
		fireEvent.click(screen.getByRole('button', { name: 'Copy Setup, code block 2' }));
		expect(copyText).toHaveBeenLastCalledWith('curl localhost');
	});

	it('draws a table within the limit on cells', () => {
		const rows = Array.from({ length: 999 }, () => '| a | b | c | d | e |').join('\n');
		const container = draw(`| 1 | 2 | 3 | 4 | 5 |\n| - | - | - | - | - |\n${rows}`);
		expect(container.querySelectorAll('td')).toHaveLength(999 * 5);
		expect(screen.queryByRole('note')).toBeNull();
	});

	// Each but the last fits in the 20,000 characters a body may have, and froze or crashed a page before
	// what a body holds was bounded.
	it.each<[string, string, string]>([
		[
			'a wide table, padded to its header on every row',
			`|${'a|'.repeat(50)}\n|${'-|'.repeat(50)}\n${'x\n'.repeat(9_000)}`,
			'Its tables have more than the 5,000 cells Studio draws.',
		],
		['quotes nested on one line', '>'.repeat(19_000), 'deeper than the 24 levels'],
		['lists nested on one line', '1. '.repeat(4_000), 'deeper than the 24 levels'],
		[
			'lists nested by indenting',
			Array.from({ length: MAX_MARKDOWN_NESTING + 1 }, (_, index) => `${'  '.repeat(index)}- item`).join('\n'),
			'deeper than the 24 levels',
		],
		[
			'too many parts, past the characters a manifest may hold',
			'a\n\n'.repeat(10_001),
			'It has more than the 20,000 parts Studio draws.',
		],
	])('draws why in place of %s', (_label, markdown, reason) => {
		const container = draw(markdown);
		const note = screen.getByRole('note');
		expect(note.textContent).toContain("Studio doesn't draw this Markdown.");
		expect(note.textContent).toContain(reason);
		expect(container.querySelectorAll('td, blockquote, li, p:not([role=note] p)')).toHaveLength(0);
	});
});
