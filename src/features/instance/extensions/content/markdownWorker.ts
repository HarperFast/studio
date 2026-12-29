import { parseMarkdown } from '@/features/instance/extensions/content/markdownParse';
import type { MarkdownRequest } from '@/features/instance/extensions/content/markdownParser';

/**
 * The worker `markdownParser` reads Markdown in, so a body that takes too long can be stopped without
 * stopping the page. It says when it starts on a body, so the time budget leaves out loading the worker and
 * waiting its turn. Typed against the page's DOM, whose `postMessage` also takes one argument.
 */
self.addEventListener('message', (event: MessageEvent<MarkdownRequest>) => {
	const { id, markdown, name, keepHtml } = event.data;
	self.postMessage({ id, started: true });
	self.postMessage({ id, result: parseMarkdown(markdown, name, keepHtml) });
});
