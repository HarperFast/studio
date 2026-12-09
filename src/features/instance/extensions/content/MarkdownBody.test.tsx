/** @vitest-environment jsdom */
import { MarkdownBody, safeLinkUrl } from '@/features/instance/extensions/content/MarkdownBody';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/hooks/useCopyToClipboard', () => ({ useCopyTextToClipboard: () => vi.fn() }));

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

describe('MarkdownBody', () => {
	function draw(markdown: string) {
		return render(<MarkdownBody markdown={markdown} />).container;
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
		const docs = screen.getByRole('link', { name: 'Docs' });
		expect(docs.getAttribute('href')).toBe('https://example.com/docs');
		expect(docs.getAttribute('target')).toBe('_blank');
		expect(docs.getAttribute('rel')).toBe('noopener noreferrer');
		const mail = screen.getByRole('link', { name: 'mail' });
		expect(mail.getAttribute('href')).toBe('mailto:ops@example.com');
		expect(mail.hasAttribute('target')).toBe(false);
		expect(screen.getByRole('link', { name: 'https://example.org' }).getAttribute('href')).toBe(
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
		expect(screen.getByRole('link', { name: 'Architecture' }).getAttribute('href')).toBe(
			'https://example.com/a.png',
		);
		expect(screen.getByRole('link', { name: 'Image' }).getAttribute('href')).toBe('https://example.com/b.png');
		expect(screen.getAllByRole('link')).toHaveLength(2);
	});

	it('draws a fenced block as code with a copy button', () => {
		draw('```sh\nnpm run build\nnpm start\n```');
		expect(screen.getByRole('button', { name: 'Copy code' })).toBeTruthy();
		expect(document.querySelector('pre')?.textContent).toBe('npm run build\nnpm start');
	});
});
