/** @vitest-environment jsdom */
import { README } from '@/features/instance/extensions/content/__tests__/markdownSamples';
import { MarkdownBody } from '@/features/instance/extensions/content/MarkdownBody';
import { TOO_DEEP } from '@/features/instance/extensions/content/markdownParse';
import { markdownParser, TOO_SLOW } from '@/features/instance/extensions/content/markdownParser';
import { MAX_MARKDOWN_URL_LENGTH } from '@/features/instance/extensions/content/markdownSafety';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const copyText = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/useCopyToClipboard', () => ({ useCopyTextToClipboard: () => copyText }));

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe('MarkdownBody', () => {
	/** Draws a body once it has been read: here in place, as a test DOM has no workers. */
	async function draw(markdown: string, name?: string) {
		const { container } = render(<MarkdownBody markdown={markdown} name={name} />);
		await waitFor(() => expect(container.querySelector('[aria-busy]')).toBeNull());
		return container;
	}

	it('draws GitHub-flavoured Markdown with section headings starting at h3', async () => {
		const container = await draw([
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

	it('opens an allowed link in a new tab without handing it Studio', async () => {
		await draw('[Docs](https://example.com/docs) and [mail](mailto:ops@example.com) and https://example.org');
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

	it('draws any other link as its text', async () => {
		const container = await draw('[run](javascript:alert(1)) [home](/instance) [top](#top) [data](data:text/html,hi)');
		expect(screen.queryAllByRole('link')).toEqual([]);
		expect(container.querySelector('[href]')).toBeNull();
		expect(container.textContent).toBe('run home top data');
	});

	it('drops raw HTML rather than drawing it', async () => {
		const container = await draw(
			'Before <script>alert(1)</script><img src="x" onerror="alert(1)"> after\n\n<div>block</div>',
		);
		expect(container.querySelector('script, img')).toBeNull();
		// The wrapper and the paragraph only: the block of HTML is gone.
		expect([...container.querySelectorAll('*')].map((element) => element.tagName)).toEqual(['DIV', 'P']);
		expect(container.innerHTML).not.toContain('onerror');
		expect(container.textContent).not.toContain('block');
		expect(container.textContent).toContain('Before');
	});

	it('never loads an image, drawing a link to it named by its alt text', async () => {
		const container = await draw(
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

	it('draws a linked image, such as a badge, as its alt text inside the one link', async () => {
		const container = await draw('[![build passing](https://ci.example.com/badge.svg)](https://ci.example.com/run/1)');
		const link = screen.getByRole('link', { name: 'build passing (opens in a new tab)' });
		expect(link.getAttribute('href')).toBe('https://ci.example.com/run/1');
		expect(container.querySelectorAll('a')).toHaveLength(1);
		expect(container.querySelector('img')).toBeNull();
	});

	it('draws a fenced block as code whose copy button copies it, each button named apart', async () => {
		await draw('```sh\nnpm run build\nnpm start\n```\n\nThen:\n\n```\ncurl localhost\n```', 'Setup');
		expect(document.querySelector('pre')?.textContent).toBe('npm run build\nnpm start');
		fireEvent.click(screen.getByRole('button', { name: 'Copy Setup, code block 1 (sh)' }));
		expect(copyText).toHaveBeenLastCalledWith('npm run build\nnpm start');
		fireEvent.click(screen.getByRole('button', { name: 'Copy Setup, code block 2' }));
		expect(copyText).toHaveBeenLastCalledWith('curl localhost');
	});

	it('draws a link to an address longer than Studio writes as its text', async () => {
		const url = `https://example.com/${'a'.repeat(MAX_MARKDOWN_URL_LENGTH)}`;
		const container = await draw(`[Docs][1] and [Docs][1]\n\n[1]: ${url}`);
		expect(container.querySelector('a')).toBeNull();
		expect(container.textContent).not.toContain('aaaa');
		expect(container.textContent).toBe('Docs and Docs');
	});

	it('draws a table within the limit on cells', async () => {
		const rows = Array.from({ length: 999 }, () => '| a | b | c | d | e |').join('\n');
		const container = await draw(`| 1 | 2 | 3 | 4 | 5 |\n| - | - | - | - | - |\n${rows}`);
		expect(container.querySelectorAll('td')).toHaveLength(999 * 5);
		expect(screen.queryByRole('note')).toBeNull();
	});

	it.each<[string, string, string]>([
		[
			'a wide table, padded to its header on every row',
			`|${'a|'.repeat(50)}\n|${'-|'.repeat(50)}\n${'x\n'.repeat(9_000)}`,
			'Its tables have more than the 5,000 cells Studio draws.',
		],
		['quotes nested on one line', '>'.repeat(19_000), TOO_DEEP],
	])('draws why in place of %s', async (_label, markdown, reason) => {
		const container = await draw(markdown);
		const note = screen.getByRole('note');
		expect(note.textContent).toBe(`Studio doesn't draw this Markdown. ${reason}`);
		expect(container.querySelectorAll('td, blockquote, li, p:not([role=note] p)')).toHaveLength(0);
	});

	it('draws why in place of a body that took too long to read, rather than freezing the page', async () => {
		vi.spyOn(markdownParser, 'parse').mockResolvedValue({ refused: TOO_SLOW });
		await draw(`${'*_'.repeat(4_999)}a${'_*'.repeat(4_999)}`);
		expect(screen.getByRole('note').textContent).toBe(`Studio doesn't draw this Markdown. ${TOO_SLOW}`);
	});

	it('is busy and empty until its body is read, then keeps what it drew while it reads a new one', async () => {
		let answer: (parsed: Awaited<ReturnType<typeof markdownParser.parse>>) => void = () => {};
		const parse = vi.spyOn(markdownParser, 'parse');
		parse.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
		const { container, rerender } = render(<MarkdownBody markdown="# One" />);
		expect(container.querySelector('[aria-busy=true]')?.textContent).toBe('');
		answer({
			hast: {
				type: 'root',
				children: [{ type: 'element', tagName: 'h1', properties: {}, children: [{ type: 'text', value: 'One' }] }],
			},
		});
		expect(await screen.findByRole('heading', { name: 'One' })).toBeTruthy();
		parse.mockImplementationOnce(() => new Promise(() => {}));
		rerender(<MarkdownBody markdown="# Two" />);
		expect(container.querySelector('[aria-busy=true]')).toBeTruthy();
		expect(screen.getByRole('heading', { name: 'One' })).toBeTruthy();
	});

	it('draws an ordinary README', async () => {
		const container = await draw(README, 'About');
		expect(screen.queryByRole('note')).toBeNull();
		expect(screen.getByRole('heading', { level: 3, name: 'Client Insights' })).toBeTruthy();
		expect(screen.getAllByRole('link').length).toBeGreaterThan(30);
		expect(container.querySelectorAll('li')).toHaveLength(34);
		expect(screen.getByRole('button', { name: 'Copy About, code block 1 (python)' })).toBeTruthy();
	});
});
