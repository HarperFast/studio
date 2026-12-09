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

const TOO_DEEP = `It nests quotes, lists or text deeper than the ${MAX_MARKDOWN_NESTING} levels Studio draws.`;

/**
 * The address a link may open: an absolute `http`, `https` or `mailto` one, or '' for anything else. A
 * relative one is refused too, since it would resolve against Studio and open one of its own routes.
 */
export function safeLinkUrl(value: string): string {
	try {
		const url = new URL(value);
		return LINK_PROTOCOLS.has(url.protocol) ? url.href : '';
	} catch {
		return '';
	}
}

/** A quote marker, or a list item's, which a space, a tab or the line's end follows. */
const CONTAINER_MARKER = /[ \t]*(?:>|(?:[-*+]|\d{1,9}[.)])(?=[ \t]|$))/y;

/**
 * The most quote and list markers any line opens with. Parsing slows with how deep one line nests
 * (thousands of `>` take seconds) before what a body holds can be counted, so this is read from the text.
 */
export function deepestLineNesting(markdown: string): number {
	let deepest = 0;
	for (const line of markdown.split('\n')) {
		CONTAINER_MARKER.lastIndex = 0;
		let markers = 0;
		while (CONTAINER_MARKER.test(line)) {
			markers++;
		}
		deepest = Math.max(deepest, markers);
	}
	return deepest;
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
	const tooDeep = useMemo(() => deepestLineNesting(markdown) > MAX_MARKDOWN_NESTING, [markdown]);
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
