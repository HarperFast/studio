import { CodeBlock } from '@/features/instance/apis/explorer/CodeBlock';
import type { ParsedMarkdown } from '@/features/instance/extensions/content/markdownParse';
import { markdownParser, UNAVAILABLE } from '@/features/instance/extensions/content/markdownParser';
import { sanitizeMarkdownTree } from '@/features/instance/extensions/content/markdownSafety';
import { cn } from '@/lib/cn';
import { type Components, toJsxRuntime } from 'hast-util-to-jsx-runtime';
import { TriangleAlertIcon } from 'lucide-react';
import { createContext, memo, type ReactNode, useContext, useEffect, useMemo, useState } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';

/**
 * `markdown`: a section's Markdown, drawn with Studio's own type. It is read off the page's thread within a
 * time budget (markdownParser.ts), and drawn here from the elements that read, with raw HTML dropped and
 * every address checked there and again here (markdownSafety.ts), so a body can only style text and link out.
 */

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
	tagName?: string;
	value?: string;
	properties?: Record<string, unknown>;
	children?: HastNode[];
}

/**
 * An ordered list's numbers sit in its left padding, which `pl-5` sizes for one digit. A list that reaches a
 * longer number gets room for its widest, so a list starting at 1000 doesn't number itself outside its section.
 */
function numberRoom(start: number | undefined, node: HastNode | undefined): { paddingLeft: string } | undefined {
	const items = node?.children?.filter((child) => child.tagName === 'li').length ?? 0;
	const digits = String((start ?? 1) + Math.max(items - 1, 0)).length;
	return digits > 1 ? { paddingLeft: `calc(${digits}ch + 1em)` } : undefined;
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
	ol: ({ children, className, start, node }) => (
		<ol
			start={start}
			className={cn('list-decimal pl-5 grid gap-1', className)}
			style={numberRoom(start, node as HastNode | undefined)}
		>
			{children}
		</ol>
	),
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
} satisfies Components;

/**
 * A body of Markdown; `name`, its section's title, names its fenced blocks' copy buttons. Until it is read
 * the section is empty and busy; read again, it keeps showing what it last read meanwhile. A section that
 * goes, or changes its body, stops waiting, so a read no section needs stops too. `drawAsText` is for a body
 * that must not lose any of its words: it draws one that is refused, and raw HTML stays in as text.
 */
export const MarkdownBody = memo(function MarkdownBody({ markdown, name, drawAsText }: {
	markdown: string;
	name?: string;
	drawAsText?: (markdown: string) => ReactNode;
}) {
	const keepHtml = drawAsText !== undefined;
	const [read, setRead] = useState<{ markdown: string; name?: string; parsed: ParsedMarkdown; serial: number }>();
	useEffect(() => {
		const waiting = new AbortController();
		const show = (parsed: ParsedMarkdown) => {
			if (!waiting.signal.aborted) {
				setRead((last) => ({ markdown, name, parsed, serial: (last?.serial ?? 0) + 1 }));
			}
		};
		void markdownParser.parse(markdown, name, waiting.signal, keepHtml)
			.then(show, () => show({ refused: UNAVAILABLE }));
		return () => waiting.abort();
	}, [markdown, name, keepHtml]);
	const parsed = read?.parsed;
	const drawn = useMemo(
		() =>
			parsed && 'hast' in parsed
				? toJsxRuntime(sanitizeMarkdownTree(parsed.hast), {
					Fragment,
					jsx,
					jsxs,
					components: COMPONENTS,
					ignoreInvalidStyle: true,
					passKeys: true,
					passNode: true,
				})
				: undefined,
		[parsed],
	);
	const busy = read?.markdown !== markdown || read.name !== name;
	// Each read is drawn into an element of its own, keyed to it, so it is added whole. Placed one by one into
	// the section, each block would look past every new block after it for where to go, which for thousands
	// of blocks took hundreds of milliseconds. `contents` leaves the blocks laid out in the section's grid.
	return (
		<div className="grid gap-3 text-sm leading-relaxed" aria-busy={busy || undefined}>
			{read && (
				<div key={read.serial} className="contents">
					{'refused' in read.parsed
						? (
							<>
								<LimitNote reason={read.parsed.refused} />
								{drawAsText?.(read.markdown)}
							</>
						)
						: drawn}
				</div>
			)}
		</div>
	);
});
