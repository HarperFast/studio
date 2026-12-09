/** @vitest-environment jsdom */
import { README } from '@/features/instance/extensions/content/__tests__/markdownSamples';
import { MarkdownBody } from '@/features/instance/extensions/content/MarkdownBody';
import { TOO_DEEP } from '@/features/instance/extensions/content/markdownParse';
import {
	BoundedMarkdownParser,
	markdownParser,
	TOO_SLOW,
	UNAVAILABLE,
} from '@/features/instance/extensions/content/markdownParser';
import { MAX_MARKDOWN_URL_LENGTH } from '@/features/instance/extensions/content/markdownSafety';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Root } from 'hast';
import { StrictMode } from 'react';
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
		// The section, what it read, and the paragraph only: the block of HTML is gone.
		expect([...container.querySelectorAll('*')].map((element) => element.tagName)).toEqual(['DIV', 'DIV', 'P']);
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

	it('numbers an ordered list from where it starts', async () => {
		const container = await draw('3. three\n4. four\n\ntext\n\n0. zero\n\ntext\n\n1. one');
		expect([...container.querySelectorAll('ol')].map((list) => list.getAttribute('start'))).toEqual(['3', '0', null]);
	});

	it('gives an ordered list room for its widest number, which would otherwise sit outside the section', async () => {
		const container = await draw('9. nine\n10. ten\n\ntext\n\n999999999. last\n\ntext\n\n1. one\n2. two');
		expect([...container.querySelectorAll('ol')].map((list) => list.style.paddingLeft)).toEqual([
			'calc(2ch + 1em)',
			'calc(9ch + 1em)',
			'',
		]);
	});

	// Drawing 5,000 cells takes about 7 s in CI's coverage run, past the default 5 s.
	it('draws a table within the limit on cells', { timeout: 30_000 }, async () => {
		const rows = Array.from({ length: 999 }, () => '| a | b | c | d | e |').join('\n');
		const container = await draw(`| 1 | 2 | 3 | 4 | 5 |\n| - | - | - | - | - |\n${rows}`);
		expect(container.querySelectorAll('td')).toHaveLength(999 * 5);
		expect(screen.queryByRole('note')).toBeNull();
	});

	it.each<[string, string, string]>([
		[
			// 101 rows of 50 cells once padded, 5,050; only 150 as written. Just past the limit, as a bigger
			// table takes CI's coverage run past the test timeout to parse.
			'a wide table, padded to its header on every row',
			`|${'a|'.repeat(50)}\n|${'-|'.repeat(50)}\n${'x\n'.repeat(100)}`,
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

	it('adds what it read to the section in one go, however many blocks it holds', async () => {
		// Placed one at a time, each block looked past every new one after it, so thousands took a long task.
		const { container, rerender } = render(<MarkdownBody markdown={'# a\n\n'.repeat(2_000)} />);
		const section = container.firstElementChild!;
		let records: MutationRecord[] = [];
		const changes = new MutationObserver((delivered) => records.push(...delivered));
		changes.observe(section, { childList: true });
		/** What the section gained and lost since last asked. */
		const taken = () => {
			const all = [...records, ...changes.takeRecords()];
			records = [];
			return [all.flatMap((record) => [...record.addedNodes]), all.flatMap((record) => [...record.removedNodes])];
		};
		await waitFor(() => expect(section.hasAttribute('aria-busy')).toBe(false));
		expect(taken().map((nodes) => nodes.length)).toEqual([1, 0]);
		expect(container.querySelectorAll('h3')).toHaveLength(2_000);
		rerender(<MarkdownBody markdown={'b\n\n'.repeat(2_000)} />);
		await waitFor(() => expect(container.querySelectorAll('p')).toHaveLength(2_000));
		expect(taken().map((nodes) => nodes.length)).toEqual([1, 1]);
		changes.disconnect();
	});

	it("says it couldn't read a body whose read fails, rather than staying busy", async () => {
		vi.spyOn(markdownParser, 'parse').mockRejectedValue(new Error('Worker failed'));
		await draw('# One');
		expect(screen.getByRole('note').textContent).toBe(`Studio doesn't draw this Markdown. ${UNAVAILABLE}`);
	});

	it('stops waiting for a body it no longer shows', async () => {
		const parse = vi.spyOn(markdownParser, 'parse').mockImplementation(() => new Promise(() => {}));
		const { rerender, unmount } = render(<MarkdownBody markdown="# One" />);
		rerender(<MarkdownBody markdown="# Two" />);
		unmount();
		expect(parse.mock.calls.map(([markdown, , signal]) => [markdown, signal?.aborted])).toEqual([
			['# One', true],
			['# Two', true],
		]);
	});

	it('starts no worker for the bodies of sections that go before their turn', async () => {
		/** A worker that never answers, so every body but the first waits its turn. */
		class SilentWorker extends EventTarget {
			readonly sent: string[] = [];
			terminated = false;
			postMessage({ markdown }: { markdown: string }) {
				this.sent.push(markdown);
			}
			terminate() {
				this.terminated = true;
			}
		}
		const made: SilentWorker[] = [];
		const withWorkers = new BoundedMarkdownParser({
			create: () => {
				made.push(new SilentWorker());
				return made.at(-1) as unknown as Worker;
			},
			failed: () => {},
		});
		vi.spyOn(markdownParser, 'parse').mockImplementation((...asked) => withWorkers.parse(...asked));
		const bodies = Array.from({ length: 50 }, (_, index) => `# Body ${index}`);
		const { unmount } = render(
			<StrictMode>{bodies.map((body) => <MarkdownBody key={body} markdown={body} />)}</StrictMode>,
		);
		await new Promise((resolve) => setTimeout(resolve));
		// Strict Mode stopped and started every section at once, and each kept its place.
		expect(made).toHaveLength(1);
		expect(made[0].sent).toEqual(['# Body 0']);
		expect(made[0].terminated).toBe(false);
		unmount();
		await new Promise((resolve) => setTimeout(resolve));
		expect(made).toHaveLength(1);
		expect(made[0].terminated).toBe(true);
	});

	it('draws only what GFM writes, whatever tree it is handed', async () => {
		const element = (tagName: string, properties: Record<string, unknown>, children: unknown[] = []) => ({
			type: 'element',
			tagName,
			properties,
			children,
		});
		const hast = {
			type: 'root',
			children: [
				element('p', { dangerouslySetInnerHTML: { __html: '<img src=x onerror=alert(1)>' } }),
				element('iframe', { srcDoc: '<script>alert(1)</script>' }),
				element('style', {}, [{ type: 'text', value: 'body{display:none}' }]),
				element('p', { style: 'background:url(https://evil.example/beacon)', className: ['fixed', 'inset-0'] }, [
					{ type: 'text', value: 'Kept' },
				]),
				element('script', { async: true, src: 'https://evil.example/x.js' }),
				element('meta', { httpEquiv: 'refresh', content: '0;url=https://evil.example' }),
				{ type: 'raw', value: '<b>raw</b>' },
			],
		} as unknown as Root;
		vi.spyOn(markdownParser, 'parse').mockResolvedValue({ hast });
		const container = await draw('# Crafted');
		expect(container.querySelector('iframe, style, script, meta, img, b')).toBeNull();
		expect(container.querySelector('[style], [srcdoc], [class~="fixed"]')).toBeNull();
		expect(document.head.querySelector('script[src], meta[http-equiv]')).toBeNull();
		expect(container.innerHTML).not.toContain('onerror');
		expect(container.textContent).toBe('Kept');
	});
});
