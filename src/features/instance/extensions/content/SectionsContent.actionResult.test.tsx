/** @vitest-environment jsdom */
import { SectionsContent } from '@/features/instance/extensions/content/SectionsContent';
import type { ExtensionDataSource } from '@/features/instance/extensions/dataSource';
import type { ExtensionAction } from '@/features/instance/extensions/manifest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * `action-io` with Studio's real table, not the stand-in SectionsContent's other tests draw: its pagination
 * holds a form, which the action's dialog must not hold one around.
 */

const purge: ExtensionAction = {
	label: 'Purge by tag',
	requires: ['action-io'],
	request: { operation: 'cache_purge', scope: 'tag' },
	inputs: [{ attribute: 'tag', label: 'Tag', input: 'text', required: true }],
	result: { kind: 'table', path: 'purged', columns: [{ attribute: 'url', label: 'URL' }] },
};

/** Draws one actions section whose data source answers every request with `answer`. */
function drawActions(actions: ExtensionAction[], answer: unknown) {
	const send = vi.fn(async () => answer);
	render(
		<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
			<SectionsContent
				sections={[{ type: 'actions', actions }]}
				dataSource={{ id: 'test', send } as unknown as ExtensionDataSource}
				permission={{ super_user: true }}
				access={{ operations: actions.map((action) => action.request.operation) }}
			/>
		</QueryClientProvider>,
	);
	return send;
}

/** Opens an action's dialog and sends it, with its inputs filled. */
async function run(label: string, inputs: Record<string, string> = {}) {
	fireEvent.click(screen.getByRole('button', { name: label }));
	const dialog = screen.getByRole('dialog');
	const before = dialog.className;
	for (const [name, value] of Object.entries(inputs)) {
		fireEvent.change(within(dialog).getByLabelText(new RegExp(name)), { target: { value } });
	}
	fireEvent.click(within(dialog).getByRole('button', { name: label }));
	await within(dialog).findByRole('region', { name: `${label} result` });
	return { before, after: dialog.className };
}

const WIDE = 'lg:max-w-[min(72rem,calc(100%-2rem))]';
const NARROW = 'lg:max-w-[720px]';

describe('SectionsContent action results, drawn', () => {
	afterEach(() => cleanup());

	it('gives a table result the width of a table section, from the moment its dialog opens', async () => {
		drawActions([purge], { purged: [{ id: 'p1', url: '/a' }] });
		const { before, after } = await run('Purge by tag', { Tag: 'product' });
		expect(before).toContain(WIDE);
		expect(after).toContain(WIDE);
	});

	const showConfig: ExtensionAction = {
		label: 'Show config',
		requires: ['action-io'],
		request: { operation: 'show_config' },
		result: { kind: 'code', path: 'text', language: 'yaml' },
	};

	it.each<[string, string, string]>([
		['short lines', 'x'.repeat(80), NARROW],
		['a line too long for it', `${'x'.repeat(40)}\n${'y'.repeat(81)}`, WIDE],
	])('sizes the dialog for a code result with %s once it arrives', async (_label, code, width) => {
		drawActions([showConfig], { text: code });
		const { before, after } = await run('Show config');
		expect(before).toContain(NARROW);
		expect(after).toContain(width);
		expect(after.includes(width === WIDE ? NARROW : WIDE)).toBe(false);
	});

	it('keeps a widened dialog wide while it sends again, so its buttons stay put, until it opens afresh', async () => {
		const wideCode = { text: 'y'.repeat(81) };
		const send = drawActions([showConfig], wideCode);
		expect((await run('Show config')).after).toContain(WIDE);
		const dialog = screen.getByRole('dialog');
		let answer: (value: unknown) => void = () => {};
		send.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
		fireEvent.click(within(dialog).getByRole('button', { name: 'Show config' }));
		// Sending again clears the last answer while the next is on its way.
		await waitFor(() => expect(within(dialog).queryByRole('region', { name: 'Show config result' })).toBeNull());
		expect(dialog.className).toContain(WIDE);
		expect(dialog.className).not.toContain(NARROW);
		answer(wideCode);
		await within(dialog).findByRole('region', { name: 'Show config result' });
		expect(dialog.className).toContain(WIDE);
		// The footer's Close; the dialog's own close button has the same name.
		fireEvent.click(within(dialog).getAllByRole('button', { name: 'Close' })[0]);
		fireEvent.click(screen.getByRole('button', { name: 'Show config' }));
		expect(screen.getByRole('dialog').className).toContain(NARROW);
	});

	it('widens a JSON result whose lines are longer than the dialog holds', async () => {
		const describeThing: ExtensionAction = {
			label: 'Describe',
			requires: ['action-io'],
			request: { operation: 'describe_thing' },
			result: { kind: 'json' },
		};
		drawActions([describeThing], { short: 'ok', long: 'z'.repeat(90) });
		expect((await run('Describe')).after).toContain(WIDE);
	});

	it('holds no form, so a paginated table result never nests one inside another', async () => {
		const dataSource = {
			id: 'test',
			send: vi.fn(async () => ({
				purged: Array.from({ length: 25 }, (_, index) => ({ id: `p${index}`, url: `/page-${index}` })),
			})),
		} as unknown as ExtensionDataSource;
		render(
			<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
				<SectionsContent
					sections={[{ type: 'actions', actions: [purge] }]}
					dataSource={dataSource}
					permission={{ super_user: true }}
					access={{ operations: ['cache_purge'] }}
				/>
			</QueryClientProvider>,
		);
		fireEvent.click(screen.getByRole('button', { name: 'Purge by tag' }));
		const dialog = screen.getByRole('dialog');
		fireEvent.change(within(dialog).getByLabelText(/Tag/), { target: { value: 'product' } });
		fireEvent.click(within(dialog).getByRole('button', { name: 'Purge by tag' }));
		const result = await within(dialog).findByRole('region', { name: 'Purge by tag result' });
		// The real table: its first page of rows, and its pager's form.
		expect(await within(result).findByText('/page-0')).toBeTruthy();
		const forms = [...dialog.querySelectorAll('form')];
		expect(forms.length).toBeGreaterThan(0);
		expect(forms.every((form) => !form.parentElement?.closest('form'))).toBe(true);
		expect(dialog.closest('form')).toBeNull();
	});
});
