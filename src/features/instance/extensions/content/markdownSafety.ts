import type { Root as HastRoot, RootContent as HastContent } from 'hast';

/**
 * `markdown`: what keeps a section's Markdown to styling text and linking out. Applied where a body is read
 * (markdownParse.ts, in a worker) and again where it is drawn (MarkdownBody.tsx), so neither trusts the
 * other; kept apart from the parser, so the page loads only this.
 */

const LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

/** The longest address a link or image may name; a longer one is drawn as its text. */
export const MAX_MARKDOWN_URL_LENGTH = 2_048;

/**
 * The address a link may open: an absolute `http`, `https` or `mailto` one of at most
 * {@link MAX_MARKDOWN_URL_LENGTH} characters, or '' for anything else. A relative one is refused too, since
 * it would resolve against Studio and open one of its own routes. The length bounds each address, not their
 * total: a body's 20,000 characters can use one reference about 4,500 times, writing some 9 MB of addresses,
 * where without it a 15,000-character address could be written as often.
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

type Element = Extract<HastContent, { type: 'element' }>;
type Properties = Element['properties'];
/** Reads a property's value as Studio would draw it, or undefined to leave the property out. */
type PropertyCheck = (value: unknown) => Properties[string] | undefined;

const ALIGNMENTS = new Set(['left', 'center', 'right']);
/** The class names GFM writes; a class drawn from Studio's own styles could cover the page. */
const CLASS_NAMES = new Set(['contains-task-list', 'task-list-item', 'footnotes', 'sr-only', 'data-footnote-backref']);
/** A fenced block's language, which `code` carries as a class. */
const LANGUAGE_CLASS = /^language-[^\s]{1,64}$/;

const text: PropertyCheck = (value) => (typeof value === 'string' ? value : undefined);
const flag: PropertyCheck = (value) => (typeof value === 'boolean' || value === '' ? value : undefined);
const address: PropertyCheck = (value) => safeLinkUrl(typeof value === 'string' ? value : '');
/** The ids GFM's footnotes write, prefixed so they can't stand in for one of Studio's. */
const isFootnoteId = (value: unknown) =>
	typeof value === 'string' && (value.startsWith('user-content-') || value === 'footnote-label');
const footnoteId: PropertyCheck = (value) => (isFootnoteId(value) ? value as string : undefined);
const footnoteIds: PropertyCheck = (value) =>
	Array.isArray(value) && value.every(isFootnoteId) ? value as string[] : undefined;
const classNames: PropertyCheck = (value) =>
	Array.isArray(value)
		? value.filter((name): name is string =>
			typeof name === 'string' && (CLASS_NAMES.has(name) || LANGUAGE_CLASS.test(name))
		)
		: undefined;
const alignment: PropertyCheck = (value) => (typeof value === 'string' && ALIGNMENTS.has(value) ? value : undefined);
/** Where an ordered list's numbers start: CommonMark writes one to nine digits, so `0.` too. */
const listStart: PropertyCheck = (value) =>
	typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 999_999_999 ? value : undefined;
const textAlign: PropertyCheck = (value) =>
	typeof value === 'string' && /^text-align:\s*(?:left|center|right);?$/.test(value.trim()) ? value : undefined;

const FOOTNOTE_LINK = {
	id: footnoteId,
	dataFootnoteRef: flag,
	dataFootnoteBackref: flag,
	ariaDescribedBy: footnoteIds,
};
const CELL = { align: alignment, style: textAlign };

/**
 * Every element GFM writes, with the properties each may keep: nothing else is drawn, so a tree that didn't
 * come from Markdown, as from a broken worker, still can't hold a script, a frame, a style or raw HTML.
 */
const ELEMENTS: Record<string, Record<string, PropertyCheck>> = {
	a: { href: address, title: text, ariaLabel: text, className: classNames, ...FOOTNOTE_LINK },
	blockquote: {},
	br: {},
	code: { className: classNames, copyLabel: text },
	del: {},
	em: {},
	h1: {},
	h2: { id: footnoteId, className: classNames },
	h3: {},
	h4: {},
	h5: {},
	h6: {},
	hr: {},
	img: { src: address, alt: text, title: text },
	// A task's checkbox, which only shows whether it is done.
	input: { checked: (value) => (typeof value === 'boolean' ? value : undefined) },
	li: { id: footnoteId, className: classNames },
	ol: { start: listStart },
	p: {},
	pre: {},
	section: { dataFootnotes: flag, className: classNames },
	strong: {},
	sup: {},
	table: {},
	tbody: {},
	td: CELL,
	th: CELL,
	thead: {},
	tr: {},
	ul: { className: classNames },
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/** An element as Studio draws it, or undefined if it isn't one GFM writes. Its children are added later. */
function safeElement(node: Record<string, unknown>): Element | undefined {
	const allowed = typeof node.tagName === 'string' && Object.hasOwn(ELEMENTS, node.tagName)
		? ELEMENTS[node.tagName]
		: undefined;
	const given = isRecord(node.properties) ? node.properties : {};
	if (!allowed || (node.tagName === 'input' && given.type !== 'checkbox')) {
		return undefined;
	}
	const properties: Properties = {};
	for (const [property, check] of Object.entries(allowed)) {
		const value = Object.hasOwn(given, property) ? check(given[property]) : undefined;
		if (value !== undefined) {
			properties[property] = value;
		}
	}
	if (node.tagName === 'input') {
		Object.assign(properties, { type: 'checkbox', disabled: true });
	}
	return { type: 'element', tagName: node.tagName as string, properties, children: [] };
}

/**
 * A body's elements made safe to draw, as an allowlist: only the elements GFM writes, each with only the
 * properties it may have, each a string, number, true or false (or a list of class names or ids) of the
 * kind it should be, and text. Every address passes {@link safeLinkUrl}, a `style` may only align a table
 * cell, a class is one GFM writes, and an id one its footnotes write. Anything else goes, with what it holds:
 * raw HTML, other elements, handlers, `dangerouslySetInnerHTML`, positions. Done where a body is read and
 * again where it is drawn, so neither trusts the other. Built anew, without recursion.
 */
export function sanitizeMarkdownTree(tree: HastRoot): HastRoot {
	const root: HastRoot = { type: 'root', children: [] };
	const stack: [from: unknown, into: HastContent[]][] = [[tree.children, root.children]];
	for (let entry = stack.pop(); entry; entry = stack.pop()) {
		const [from, into] = entry;
		for (const node of Array.isArray(from) ? from : []) {
			if (!isRecord(node)) {
				continue;
			}
			if (node.type === 'text' && typeof node.value === 'string') {
				into.push({ type: 'text', value: node.value });
			} else if (node.type === 'element') {
				const element = safeElement(node);
				if (element) {
					into.push(element);
					stack.push([node.children, element.children]);
				}
			}
		}
	}
	return root;
}
