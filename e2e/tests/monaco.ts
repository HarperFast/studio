import { expect, type Locator } from '@playwright/test';

/** For the first wait on Monaco, the schema editor or the assistant: each is a large chunk of its own. */
export const chunkLoads = { timeout: 30_000 };

/** The Monaco editor inside `scope`. Its text is spread over positioned lines, so assert on it with `toContainText`. */
export function monacoEditor(scope: Locator) {
	return scope.locator('.monaco-editor').first();
}

/** Replaces everything a Monaco editor holds by pasting: typed text would gain the brackets Monaco closes by itself. */
export async function replaceEditorText(editor: Locator, text: string) {
	const { keyboard } = editor.page();
	await editor.click(chunkLoads);
	// Never Meta: Monaco reads the platform from the user agent, and Playwright's Desktop Chrome says Windows on every host.
	await keyboard.press('Control+A');
	await keyboard.press('Delete');
	await expect(editor.locator('.view-lines')).toHaveText('');
	await editor.getByRole('textbox').evaluate((element, pasted) => {
		const clipboardData = new DataTransfer();
		clipboardData.setData('text/plain', pasted);
		element.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
	}, text);
	await expect(editor).toContainText(text.split('\n')[0].trim());
}
