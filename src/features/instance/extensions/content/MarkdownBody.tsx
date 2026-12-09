import { CodeBlock } from '@/features/instance/apis/explorer/CodeBlock';
import { cn } from '@/lib/cn';
import type { ReactNode } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

/**
 * `markdown`: a section's Markdown, drawn with Studio's own type. Raw HTML is dropped (`skipHtml`), and every
 * address passes {@link safeLinkUrl}, so the only things a body can do are style text and link out.
 */

const LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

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

/** Text nodes of a hast element, as a fenced block's code. */
interface HastNode {
	type: string;
	value?: string;
	children?: HastNode[];
}

function textOf(node: HastNode | undefined): string {
	if (!node) {
		return '';
	}
	return node.type === 'text' ? node.value ?? '' : (node.children ?? []).map(textOf).join('');
}

function ExternalLink({ href, children }: { href: string | undefined; children: ReactNode }) {
	// safeLinkUrl turned anything else into '', which is drawn as its text.
	if (!href) {
		return <span>{children}</span>;
	}
	return (
		<a
			href={href}
			{...(href.startsWith('mailto:') ? {} : { target: '_blank' })}
			rel="noopener noreferrer"
			className="underline underline-offset-2 hover:text-primary"
		>
			{children}
		</a>
	);
}

// Section titles are h2, so a body's headings start at h3.
const COMPONENTS: Components = {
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
	pre: ({ node }) => <CodeBlock code={textOf(node).replace(/\n$/, '')} label="code" />,
	a: ({ href, children }) => <ExternalLink href={href}>{children}</ExternalLink>,
	// Never loaded: a link to the image, named by its alt text, so a page can't fetch from elsewhere on view.
	img: ({ src, alt }) => <ExternalLink href={typeof src === 'string' ? src : undefined}>{alt || 'Image'}</ExternalLink>,
	table: ({ children }) => (
		<div className="overflow-x-auto">
			<table className="w-full border-collapse">{children}</table>
		</div>
	),
	th: ({ children, style }) => <th className="border px-2 py-1 text-left font-medium" style={style}>{children}</th>,
	td: ({ children, style }) => <td className="border px-2 py-1" style={style}>{children}</td>,
	hr: () => <hr className="border-border" />,
};

export function MarkdownBody({ markdown }: { markdown: string }) {
	return (
		<div className="grid gap-3 text-sm leading-relaxed">
			<Markdown remarkPlugins={[remarkGfm]} skipHtml urlTransform={safeLinkUrl} components={COMPONENTS}>
				{markdown}
			</Markdown>
		</div>
	);
}
