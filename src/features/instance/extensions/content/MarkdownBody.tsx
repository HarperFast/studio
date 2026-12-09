import { CodeBlock } from '@/features/instance/apis/explorer/CodeBlock';
import { cn } from '@/lib/cn';
import { TriangleAlertIcon } from 'lucide-react';
import { createContext, memo, type ReactNode, useContext, useMemo } from 'react';
import Markdown, { type Components, type Options } from 'react-markdown';
import remarkGfm from 'remark-gfm';

/**
 * `markdown`: a section's Markdown, drawn with Studio's own type. Raw HTML is dropped (`skipHtml`), and every
 * address passes {@link safeLinkUrl}, so the only things a body can do are style text and link out. How
 * much it draws is bounded by what it holds, not by its length: 20,000 characters can describe a table of
 * half a million cells, or quotes nested thousands deep.
 */

const LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

/** Quotes and lists nested in one another; deeper, a body is a placeholder. */
export const MAX_MARKDOWN_NESTING = 24;
/**
 * The parts of a body (paragraphs, list items, runs of text, links, cells); more, a placeholder. A backstop:
 * the limits on nesting and cells bound what 20,000 characters can hold to about this already.
 */
export const MAX_MARKDOWN_NODES = 20_000;
/** Table cells, counting those Markdown pads a short row with to its header's width; more, a placeholder. */
export const MAX_MARKDOWN_TABLE_CELLS = 5_000;
/** How deep any part sits, inline ones included, so nothing drawing a body recurses without bound. */
const MAX_MARKDOWN_DEPTH = 4 * MAX_MARKDOWN_NESTING;
/** The longest address a link or image may name; a longer one is drawn as its text. */
export const MAX_MARKDOWN_URL_LENGTH = 2_048;

const TOO_DEEP = `It nests quotes, lists or text deeper than the ${MAX_MARKDOWN_NESTING} levels Studio draws.`;

/**
 * The address a link may open: an absolute `http`, `https` or `mailto` one of at most
 * {@link MAX_MARKDOWN_URL_LENGTH} characters, or '' for anything else. A relative one is refused too, since
 * it would resolve against Studio and open one of its own routes. The length bounds what a body puts on the
 * page: one long address, referenced a thousand times, would otherwise be written into it each time.
 */
export function safeLinkUrl(value: string): string {
	if (value.length > MAX_MARKDOWN_URL_LENGTH) {
		return '';
	}
	try {
		const url = new URL(value);
		// Checked again as written, since escaping can make it longer.
		return LINK_PROTOCOLS.has(url.protocol) && url.href.length <= MAX_MARKDOWN_URL_LENGTH ? url.href : '';
	} catch {
		return '';
	}
}

/** A quote marker, or a list item's, which a space, a tab or the line's end follows. */
const CONTAINER_MARKER = /[ \t]*(?:>|(?:[-*+]|\d{1,9}[.)])(?=[ \t]|$))/y;
/** A code fence: three or more backticks or tildes, indented less than code is. */
const CODE_FENCE = /[ \t]{0,3}(`{3,}|~{3,})/y;
const PUNCTUATION = /[\p{P}\p{S}]/u;
const SPACE = /\s/u;
/**
 * How many emphasis delimiters or link brackets may be open at once in fenced code, counted in case the
 * text holds what only looks like a fence (inside raw HTML, say, or a list item that ends): enough for any
 * code, and still far short of where parsing slows.
 */
const MAX_FENCED_INLINE = 4 * MAX_MARKDOWN_DEPTH;

/** How deep a body's text nests, before it's parsed. */
export interface TextNesting {
	/** The most quote and list markers one line opens with. */
	containers: number;
	/** The most emphasis delimiters of one kind (`*` or `_`), or link brackets, open at once in a paragraph. */
	inline: number;
}

/**
 * What emphasis delimiters and link brackets a paragraph has opened, read as CommonMark reads them: a run of
 * `*` or `_` opens when it starts a word and closes when it ends one, so `snake_case` and `2 * 3` do neither.
 */
class OpenInline {
	private stars = 0;
	private underscores = 0;
	private brackets = 0;

	get deepest(): number {
		return Math.max(this.stars, this.underscores, this.brackets);
	}

	reset(): void {
		this.stars = this.underscores = this.brackets = 0;
	}

	/** Reads one line of a paragraph from `from`, returning the most that were open at once. */
	read(line: string, from: number): number {
		let deepest = this.deepest;
		for (let index = from; index < line.length; index++) {
			const char = line[index];
			if (char === '\\') {
				// An escaped character is text.
				index++;
			} else if (char === '[') {
				deepest = Math.max(deepest, ++this.brackets);
			} else if (char === ']') {
				this.brackets = Math.max(0, this.brackets - 1);
			} else if (char === '*' || char === '_') {
				let end = index + 1;
				while (line[end] === char) {
					end++;
				}
				// A line's ends are whitespace, as the line breaks around it are.
				const before = line[index - 1] ?? ' ';
				const after = line[end] ?? ' ';
				const spaceBefore = SPACE.test(before);
				const spaceAfter = SPACE.test(after);
				const punctuationBefore = PUNCTUATION.test(before);
				const punctuationAfter = PUNCTUATION.test(after);
				const startsWord = !spaceAfter && (!punctuationAfter || spaceBefore || punctuationBefore);
				const endsWord = !spaceBefore && (!punctuationBefore || spaceAfter || punctuationAfter);
				const opens = char === '*' ? startsWord : startsWord && (!endsWord || punctuationBefore);
				const closes = char === '*' ? endsWord : endsWord && (!startsWord || punctuationAfter);
				const open = char === '*' ? this.stars : this.underscores;
				// A run that can do either closes what's open, as CommonMark's does.
				const now = closes && open > 0 ? Math.max(0, open - (end - index)) : opens ? open + end - index : open;
				if (char === '*') {
					this.stars = now;
				} else {
					this.underscores = now;
				}
				deepest = Math.max(deepest, now);
				index = end - 1;
			}
		}
		return deepest;
	}
}

/**
 * Where a line's thematic break (`- - -`, `***`) starts, if it ends in one, or -1: from there it holds only
 * spaces, tabs and three or more of one of `-`, `*` or `_`. Such a line is a rule, however many list markers
 * it seems to open.
 */
function thematicBreakStart(line: string): number {
	let start = -1;
	let mark: string | undefined;
	let marks = 0;
	for (let index = line.length - 1; index >= 0; index--) {
		const char = line[index];
		if ((char === '-' || char === '*' || char === '_') && (mark === undefined || char === mark)) {
			mark = char;
			marks++;
		} else if (char !== ' ' && char !== '\t') {
			break;
		}
		start = index;
	}
	return marks >= 3 ? start : -1;
}

/**
 * How deep a body nests, as far as its text shows. Parsing slows with nesting (thousands of `>`, or of `*`
 * opening emphasis, take seconds) before what a body holds can be counted, so this is read from the text
 * first, in one pass. Every line break counts, a bare `\r` too. A thematic break isn't counted as lists,
 * and `outsideCode` leaves out fenced code, where nothing nests; `anywhere` counts it too, held to higher
 * limits, in case something only looks like a fence.
 */
export function readTextNesting(markdown: string): { outsideCode: TextNesting; anywhere: TextNesting } {
	const outsideCode: TextNesting = { containers: 0, inline: 0 };
	const anywhere: TextNesting = { containers: 0, inline: 0 };
	const paragraph = new OpenInline();
	const paragraphAnywhere = new OpenInline();
	let fence: string | undefined;
	for (const line of markdown.split(/\r\n|\r|\n/)) {
		if (!line.trim()) {
			// A blank line ends a paragraph, and with it whatever it had open.
			paragraph.reset();
			paragraphAnywhere.reset();
			continue;
		}
		const breakStart = thematicBreakStart(line);
		let containers = 0;
		// Where what the markers hold starts; kept apart, since a sticky regex that fails starts again at 0.
		let content = 0;
		CONTAINER_MARKER.lastIndex = 0;
		while (!(breakStart >= 0 && content >= breakStart) && CONTAINER_MARKER.test(line)) {
			containers++;
			content = CONTAINER_MARKER.lastIndex;
		}
		CODE_FENCE.lastIndex = content;
		const run = CODE_FENCE.exec(line)?.[1];
		const info = run === undefined ? '' : line.slice(CODE_FENCE.lastIndex);
		// The markers before a fence that opens are drawn, and what follows them is code until one closes it.
		const inFence = fence !== undefined;
		const opensFence = !inFence && run !== undefined && !(run[0] === '`' && info.includes('`'));
		if (opensFence) {
			fence = run;
			paragraph.reset();
		} else if (fence && run?.[0] === fence[0] && run.length >= fence.length && !info.trim()) {
			fence = undefined;
			paragraph.reset();
		}
		const isBreak = breakStart >= 0 && content >= breakStart;
		anywhere.containers = Math.max(anywhere.containers, containers);
		anywhere.inline = Math.max(anywhere.inline, isBreak ? 0 : paragraphAnywhere.read(line, content));
		if (!inFence) {
			outsideCode.containers = Math.max(outsideCode.containers, containers);
			if (!opensFence && !isBreak) {
				outsideCode.inline = Math.max(outsideCode.inline, paragraph.read(line, content));
			}
		}
	}
	return { outsideCode, anywhere };
}

/** Whether a body's text alone shows it nests deeper than Studio draws: see {@link readTextNesting}. */
export function textNestsTooDeep(markdown: string): boolean {
	const { outsideCode, anywhere } = readTextNesting(markdown);
	return outsideCode.containers > MAX_MARKDOWN_NESTING || outsideCode.inline > MAX_MARKDOWN_DEPTH
		|| anywhere.containers > MAX_MARKDOWN_DEPTH || anywhere.inline > MAX_FENCED_INLINE;
}

/** An mdast node, as far as {@link remarkLimits} reads one. */
interface MdastNode {
	type: string;
	lang?: string | null;
	align?: unknown[] | null;
	children?: MdastNode[];
	data?: { hName?: string; hProperties?: Record<string, unknown> };
}

/** Why a parsed body is more than Studio draws, or undefined. Read without recursion, so no depth overflows. */
export function exceedsMarkdownLimits(tree: MdastNode): string | undefined {
	let nodes = 0;
	let cells = 0;
	const stack: [node: MdastNode, depth: number, outerNesting: number][] = [[tree, 0, 0]];
	for (let entry = stack.pop(); entry; entry = stack.pop()) {
		const [node, depth, outerNesting] = entry;
		const nesting = outerNesting + (node.type === 'blockquote' || node.type === 'list' ? 1 : 0);
		if (nesting > MAX_MARKDOWN_NESTING || depth > MAX_MARKDOWN_DEPTH) {
			return TOO_DEEP;
		}
		if (++nodes > MAX_MARKDOWN_NODES) {
			return `It has more than the ${MAX_MARKDOWN_NODES.toLocaleString('en-US')} parts Studio draws.`;
		}
		if (node.type === 'table') {
			// Drawn padded to the header's width, however few cells a row writes.
			const rows = node.children ?? [];
			cells += rows.length * (node.align?.length ?? rows[0]?.children?.length ?? 0);
			if (cells > MAX_MARKDOWN_TABLE_CELLS) {
				return `Its tables have more than the ${MAX_MARKDOWN_TABLE_CELLS.toLocaleString('en-US')} cells Studio draws.`;
			}
		}
		for (const child of node.children ?? []) {
			stack.push([child, depth + 1, nesting]);
		}
	}
	return undefined;
}

/**
 * Checks a parsed body against the limits above, drawing why in its place when it's over one, and names
 * each fenced block for its copy button, in order: "Copy Setup, code block 2 (sh)".
 */
function remarkLimits({ name }: { name?: string }) {
	return (tree: MdastNode) => {
		const reason = exceedsMarkdownLimits(tree);
		if (reason) {
			tree.children = [{ type: 'markdownLimit', data: { hName: 'markdown-limit', hProperties: { reason } } }];
			return;
		}
		// Within the limits, so recursing is safe, and keeps the blocks in order.
		let blocks = 0;
		const label = (node: MdastNode) => {
			if (node.type === 'code') {
				const language = node.lang?.slice(0, 32);
				const block = `code block ${++blocks}${language ? ` (${language})` : ''}`;
				node.data = {
					...node.data,
					hProperties: { ...node.data?.hProperties, copyLabel: name ? `${name}, ${block}` : block },
				};
			}
			node.children?.forEach(label);
		};
		label(tree);
	};
}

function LimitNote({ reason }: { reason: string }) {
	return (
		<div role="note" className="flex items-start gap-2 rounded-md border border-dashed p-3 text-muted-foreground">
			<TriangleAlertIcon className="size-4 shrink-0 mt-0.5" aria-hidden />
			<p>Studio doesn't draw this Markdown. {reason}</p>
		</div>
	);
}

/** Text nodes of a hast element, as a fenced block's code. */
interface HastNode {
	type: string;
	value?: string;
	properties?: Record<string, unknown>;
	children?: HastNode[];
}

function textOf(node: HastNode | undefined): string {
	if (!node) {
		return '';
	}
	return node.type === 'text' ? node.value ?? '' : (node.children ?? []).map(textOf).join('');
}

/** Whether a part is drawn inside a link, where another link can't go. */
const InsideLink = createContext(false);

function ExternalLink({ href, children }: { href: string | undefined; children: ReactNode }) {
	const inside = useContext(InsideLink);
	// safeLinkUrl turned anything else into '', which is drawn as its text.
	if (!href || inside) {
		return <span>{children}</span>;
	}
	// A mail address opens the viewer's mail app, not a tab.
	const newTab = !href.startsWith('mailto:');
	return (
		<a
			href={href}
			{...(newTab ? { target: '_blank' } : {})}
			rel="noopener noreferrer"
			className="underline underline-offset-2 hover:text-primary"
		>
			<InsideLink.Provider value>{children}</InsideLink.Provider>
			{newTab && (
				<>
					{' '}
					<span className="sr-only">(opens in a new tab)</span>
				</>
			)}
		</a>
	);
}

/**
 * Never loaded, so a page can't fetch from elsewhere on view: a link to the image named by its alt text, or,
 * inside a link (a badge linking to its build, say), the alt text alone.
 */
function ImageLink({ src, alt }: { src: unknown; alt: string | undefined }) {
	const name = alt || 'Image';
	return useContext(InsideLink)
		? <>{name}</>
		: <ExternalLink href={typeof src === 'string' ? src : undefined}>{name}</ExternalLink>;
}

// Section titles are h2, so a body's headings start at h3.
const COMPONENTS = {
	h1: ({ children, className }) => <h3 className={cn('text-base font-semibold', className)}>{children}</h3>,
	h2: ({ children, className }) => <h4 className={cn('text-sm font-semibold', className)}>{children}</h4>,
	h3: ({ children, className }) => <h5 className={cn('text-sm font-medium', className)}>{children}</h5>,
	h4: ({ children, className }) => <h6 className={cn('text-sm font-medium', className)}>{children}</h6>,
	h5: ({ children, className }) => <h6 className={cn('text-sm font-medium', className)}>{children}</h6>,
	h6: ({ children, className }) => <h6 className={cn('text-sm font-medium', className)}>{children}</h6>,
	p: ({ children }) => <p>{children}</p>,
	ul: ({ children, className }) => <ul className={cn('list-disc pl-5 grid gap-1', className)}>{children}</ul>,
	ol: ({ children, className }) => <ol className={cn('list-decimal pl-5 grid gap-1', className)}>{children}</ol>,
	blockquote: ({ children }) => (
		<blockquote className="border-l-2 pl-3 text-muted-foreground grid gap-2">{children}</blockquote>
	),
	code: ({ children }) => <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs">{children}</code>,
	pre: ({ node }) => {
		const code = (node as HastNode | undefined)?.children?.[0];
		const label = code?.properties?.copyLabel;
		return <CodeBlock code={textOf(code).replace(/\n$/, '')} label={typeof label === 'string' ? label : 'code'} />;
	},
	a: ({ href, children }) => <ExternalLink href={href}>{children}</ExternalLink>,
	img: ({ src, alt }) => <ImageLink src={src} alt={alt} />,
	table: ({ children }) => (
		<div className="overflow-x-auto">
			<table className="w-full border-collapse">{children}</table>
		</div>
	),
	th: ({ children, style }) => <th className="border px-2 py-1 text-left font-medium" style={style}>{children}</th>,
	td: ({ children, style }) => <td className="border px-2 py-1" style={style}>{children}</td>,
	hr: () => <hr className="border-border" />,
	// What remarkLimits draws in a body's place: no Markdown can write this element, since raw HTML is dropped.
	'markdown-limit': ({ reason }: { reason?: unknown }) => <LimitNote reason={String(reason ?? '')} />,
} as Components;

/**
 * A body of Markdown; `name`, its section's title, names its fenced blocks' copy buttons. Memoized, since
 * each draw parses the body again.
 */
export const MarkdownBody = memo(function MarkdownBody({ markdown, name }: { markdown: string; name?: string }) {
	const tooDeep = useMemo(() => textNestsTooDeep(markdown), [markdown]);
	const remarkPlugins = useMemo<NonNullable<Options['remarkPlugins']>>(() => [remarkGfm, [remarkLimits, { name }]], [
		name,
	]);
	return (
		<div className="grid gap-3 text-sm leading-relaxed">
			{tooDeep
				? <LimitNote reason={TOO_DEEP} />
				: (
					<Markdown remarkPlugins={remarkPlugins} skipHtml urlTransform={safeLinkUrl} components={COMPONENTS}>
						{markdown}
					</Markdown>
				)}
		</div>
	);
});
