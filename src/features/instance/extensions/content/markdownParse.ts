import { sanitizeMarkdownTree } from '@/features/instance/extensions/content/markdownSafety';
import type { Root as HastRoot } from 'hast';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import { unified } from 'unified';

/**
 * `markdown`: reading a section's Markdown into the elements Studio draws (MarkdownBody.tsx). It runs in a
 * worker (markdownWorker.ts) that `markdownParser` stops after a time budget, since how long a body takes
 * to parse can't be told from its text: emphasis, strikethrough, links and images each have inputs whose
 * cost grows with the square of their length. What it draws is bounded by what it holds, not its length:
 * 20,000 characters can describe a table of half a million cells, or quotes nested thousands deep.
 *
 * Raw HTML is dropped and every address checked (markdownSafety.ts), so a body can only style text and link
 * out. Kept free of React, so the worker loads no more than it reads with; the page never loads it, but
 * where there are no workers, as in a test DOM.
 */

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

export const TOO_DEEP = `It nests quotes, lists or text deeper than the ${MAX_MARKDOWN_NESTING} levels Studio draws.`;
const UNREADABLE = "Studio couldn't read it.";

/** A body read: what to draw, or why Studio doesn't draw it. */
export type ParsedMarkdown = { hast: HastRoot } | { refused: string };

/** A quote marker, or a list item's, which a space, a tab or the line's end follows. */
const CONTAINER_MARKER = /[ \t]*(?:>|(?:[-*+]|\d{1,9}[.)])(?=[ \t]|$))/y;
/** A code fence: three or more backticks or tildes, indented less than code is. */
const CODE_FENCE = /[ \t]{0,3}(`{3,}|~{3,})/y;
/** Indented as code is, or as the content of a list item nested deeper than markers show. */
const INDENTED = /^(?: {4}| {0,3}\t)/;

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
 * The most quote and list markers a line opens with, a cheap check before parsing: thousands on one line
 * would only be parsed to be refused. Every line break counts, a bare `\r` too. Fenced and indented code
 * aren't counted, nor is a rule (`- - -`) as lists. It only spares parsing what is plainly too deep: the
 * parsed tree is checked whatever this says, and the time budget bounds what it can't foresee.
 */
export function deepestLineNesting(markdown: string): number {
	let deepest = 0;
	let fence: string | undefined;
	for (const line of markdown.split(/\r\n|\r|\n/)) {
		const breakStart = thematicBreakStart(line);
		let markers = 0;
		// Where what the markers hold starts; kept apart, since a sticky regex that fails starts again at 0.
		let content = 0;
		CONTAINER_MARKER.lastIndex = 0;
		while (!(breakStart >= 0 && content >= breakStart) && CONTAINER_MARKER.test(line)) {
			markers++;
			content = CONTAINER_MARKER.lastIndex;
		}
		CODE_FENCE.lastIndex = content;
		const run = CODE_FENCE.exec(line)?.[1];
		const info = run === undefined ? '' : line.slice(CODE_FENCE.lastIndex);
		if (fence !== undefined) {
			if (run?.[0] === fence[0] && run.length >= fence.length && !info.trim()) {
				fence = undefined;
			}
			continue;
		}
		if (run !== undefined && !(run[0] === '`' && info.includes('`'))) {
			fence = run;
		}
		if (!INDENTED.test(line)) {
			deepest = Math.max(deepest, markers);
		}
	}
	return deepest;
}

/** An mdast node, as far as Studio reads one. */
interface MdastNode {
	type: string;
	lang?: string | null;
	align?: unknown[] | null;
	children?: MdastNode[];
	data?: { hProperties?: Record<string, unknown> };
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

/** Names each fenced block for its copy button, in order: "Copy Setup, code block 2 (sh)". */
function labelCodeBlocks(tree: MdastNode, name: string | undefined): void {
	let blocks = 0;
	// Within the limits, so recursing is safe, and keeps the blocks in order.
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
}

/**
 * Reads a body into elements to draw, or why it isn't drawn. Unbounded in time: run it where it can be
 * stopped (markdownParser.ts). `name`, its section's title, names its fenced blocks' copy buttons.
 * `keepHtml` leaves raw HTML in as text, where a body must not lose any of its words.
 */
export function parseMarkdown(markdown: string, name?: string, keepHtml = false): ParsedMarkdown {
	if (deepestLineNesting(markdown) > MAX_MARKDOWN_NESTING) {
		return { refused: TOO_DEEP };
	}
	try {
		const tree = unified().use(remarkParse).use(remarkGfm).parse(markdown) as MdastNode;
		const exceeds = exceedsMarkdownLimits(tree);
		if (exceeds) {
			return { refused: exceeds };
		}
		labelCodeBlocks(tree, name);
		// Without allowDangerousHtml, raw HTML never becomes an element.
		const hast = unified().use(remarkRehype, {
			handlers: keepHtml ? { html: (_state, { value }: { value: string }) => ({ type: 'text', value }) } : {},
		}).runSync(tree as never) as HastRoot;
		return { hast: sanitizeMarkdownTree(hast) };
	} catch {
		// Deep enough nesting the line check can't see overflows the parser's stack.
		return { refused: UNREADABLE };
	}
}
