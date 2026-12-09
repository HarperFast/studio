import type { Root as HastRoot, RootContent as HastContent } from 'hast';
import { urlAttributes } from 'html-url-attributes';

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

/**
 * Makes a body's elements safe to draw, as react-markdown does with `skipHtml` and a `urlTransform`: raw
 * HTML goes, and every address an element names passes {@link safeLinkUrl}. Positions go too, which nothing
 * draws. Without recursion, and in place.
 */
export function sanitizeMarkdownTree(tree: HastRoot): HastRoot {
	const stack: (HastRoot | HastContent)[] = [tree];
	for (let node = stack.pop(); node; node = stack.pop()) {
		delete node.position;
		if (node.type === 'element') {
			for (const [property, elements] of Object.entries(urlAttributes)) {
				if (Object.hasOwn(node.properties, property) && (elements === null || elements.includes(node.tagName))) {
					node.properties[property] = safeLinkUrl(String(node.properties[property] ?? ''));
				}
			}
		}
		if ('children' in node) {
			const children = (node.children as HastContent[]).filter((child) => (child.type as string) !== 'raw');
			node.children = children as typeof node.children;
			stack.push(...children);
		}
	}
	return tree;
}
