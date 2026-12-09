/** @vitest-environment jsdom */
import { SectionsContent } from '@/features/instance/extensions/content/SectionsContent';
import type { ExtensionDataSource } from '@/features/instance/extensions/dataSource';
import type { ExtensionAction } from '@/features/instance/extensions/manifest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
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

describe('SectionsContent action results, drawn', () => {
	afterEach(() => cleanup());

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
