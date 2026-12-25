import { README } from '@/features/instance/extensions/content/__tests__/markdownSamples';
import {
	deepestLineNesting,
	MAX_MARKDOWN_NESTING,
	parseMarkdown,
	TOO_DEEP,
} from '@/features/instance/extensions/content/markdownParse';
import { describe, expect, it } from 'vitest';

const lines = (count: number, line: (index: number) => string) =>
	Array.from({ length: count }, (_, index) => line(index)).join('\n');

describe('deepestLineNesting', () => {
	it.each<[string, number, string]>([
		['plain text', 0, 'plain text'],
		['a quote', 1, '> quoted'],
		['quotes', 3, '>>> quoted'],
		['quotes and lists', 4, '> - > 1. item'],
		['an indented item', 1, '  - item'],
		['a dash that opens no list', 0, '-not a list'],
		['one deep line of three', 2, 'line one\n> > two\nthree'],
		['lines a bare carriage return breaks', 3, 'x\r>>>'],
		['lines a carriage return and line feed break', 2, 'x\r\n>>\r\ny'],
		['a rule of dashes', 0, '- - - - - - - - - - - - - - - - - - - - - - - - -'],
		['a rule in a quote', 1, '> * * *'],
		['a rule in a list item', 1, '* - - -'],
		['lists that end in text', 3, '- - - a'],
		['a quote after fenced code', 1, '```\n>>>>\n```\n>'],
		['a fence of tildes holding backticks', 2, '~~~\n```\n>>>\n~~~\n> >'],
		['a fence that is inline code', 3, '```a`b\n>>>'],
		['fenced code in a quote', 2, '> ```\n> >>>>>\n> ```\n> > a'],
		['fenced code in a list item', 1, '- ~~~\n  - - - a\n  ~~~'],
		['indented code', 1, `Shell:\n\n    ${'> '.repeat(30)}prompt\n\t>>>>\n\n> after`],
	])('reads %s as %i lists or quotes deep', (_label, depth, markdown) => {
		expect(deepestLineNesting(markdown)).toBe(depth);
	});
});

describe('parseMarkdown', () => {
	// Each of these was refused, or froze a page, before what a body holds was bounded.
	it.each<[string, string, string]>([
		[
			// 101 rows of 50 cells once padded, 5,050; only 150 as written. Just past the limit, as a bigger
			// table takes CI's coverage run past the test timeout to parse.
			'a wide table, padded to its header on every row',
			`|${'a|'.repeat(50)}\n|${'-|'.repeat(50)}\n${'x\n'.repeat(100)}`,
			'Its tables have more than the 5,000 cells Studio draws.',
		],
		['quotes nested on one line', '>'.repeat(19_000), TOO_DEEP],
		['quotes after a bare carriage return', `x\r${'>'.repeat(19_990)}`, TOO_DEEP],
		['lists after a bare carriage return', `x\r${'- '.repeat(6_000)}a`, TOO_DEEP],
		['lists nested on one line', '1. '.repeat(4_000), TOO_DEEP],
		[
			'lists nested by indenting',
			lines(MAX_MARKDOWN_NESTING + 1, (index) => `${'  '.repeat(index)}- item`),
			TOO_DEEP,
		],
		[
			'too many parts, past the characters a manifest may hold',
			'a\n\n'.repeat(10_001),
			'It has more than the 20,000 parts Studio draws.',
		],
	])('refuses %s, saying why', (_label, markdown, reason) => {
		expect(parseMarkdown(markdown)).toEqual({ refused: reason });
	});

	// Each was refused when the text was checked for what parsing might cost.
	it.each<[string, string]>([
		['a README', README],
		['an indented block of C', `Copy loop:\n\n${lines(48, () => '        *dst++ = *src++;')}`],
		[
			'200 lines of Python taking *args',
			`\`\`\`python\n${lines(200, () => 'def f(*args, **kwargs): return g(*args)')}\n\`\`\``,
		],
		['200 lines of C pointers', `\`\`\`c\n${lines(200, (index) => `char *p${index} = *q${index};`)}\n\`\`\``],
		['a list of globs', lines(60, (index) => `- \`src/**/*.ts\` and \`lib/*.js\` for package ${index}`)],
		['a list of bold labels', lines(150, (index) => `- **Label ${index}**: value _${index}_`)],
		['a fenced line of quote markers', `\`\`\`\n${'>'.repeat(30)}\n\`\`\``],
		['a rule of 25 dashes', '- '.repeat(25)],
		['a long rule', '- '.repeat(6_000)],
	])('draws %s', (_label, markdown) => {
		expect(parseMarkdown(markdown)).toMatchObject({ hast: { type: 'root' } });
	});

	it('names each fenced block for its copy button', () => {
		const parsed = parseMarkdown('```sh\nnpm start\n```\n\n```\ncurl localhost\n```', 'Setup');
		const code = 'hast' in parsed
			? parsed.hast.children.flatMap((node) => node.type === 'element' ? node.children : [])
			: [];
		expect(code.map((node) => node.type === 'element' && node.properties.copyLabel)).toEqual([
			'Setup, code block 1 (sh)',
			'Setup, code block 2',
		]);
	});

	it('keeps raw HTML as text, and never as an element, where it is asked to', () => {
		const { hast } = parseMarkdown('Use <port>.\n\n<b onclick="x">bold</b>\n', undefined, true) as { hast: object };
		expect(JSON.stringify(hast)).toContain('{"type":"text","value":"<port>"}');
		expect(JSON.stringify(hast)).toContain('{"type":"text","value":"<b onclick=\\"x\\">"}');
		expect(JSON.stringify(hast)).not.toContain('"tagName":"b"');
	});

	it('drops raw HTML, and every address it can draw, as it reads', () => {
		const parsed = parseMarkdown(
			'<script>alert(1)</script>\n\n[run](javascript:alert(1)) ![x](https://example.com/a.png)',
		);
		expect(JSON.stringify(parsed)).not.toContain('script');
		expect(JSON.stringify(parsed)).not.toContain('position');
		expect(parsed).toMatchObject({
			hast: {
				children: [{
					tagName: 'p',
					children: [
						{ tagName: 'a', properties: { href: '' } },
						{ type: 'text' },
						{ tagName: 'img', properties: { src: 'https://example.com/a.png' } },
					],
				}],
			},
		});
	});
});
