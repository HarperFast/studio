/**
 * @vitest-environment jsdom
 */
import { addComponent } from '@/integrations/api/instance/applications/addComponent';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import type { PropsWithChildren } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useCreateFromTemplate } from './useCreateFromTemplate';

const reloadRootEntries = vi.hoisted(() => vi.fn());

vi.mock('sonner', () => ({ toast: { loading: vi.fn(() => 'toast'), success: vi.fn(), error: vi.fn() } }));
vi.mock('@/config/useInstanceClient', () => ({
	useInstanceClientParams: () => ({ entityId: 'ins-1', entityType: 'instance' }),
}));
vi.mock('@/features/instance/applications/hooks/useEditorView', () => ({
	useEditorView: () => ({
		reloadRootEntries,
		setFocusedItem: vi.fn(),
		setExpandedItems: vi.fn(),
		setSelectedItems: vi.fn(),
	}),
}));
vi.mock('@/integrations/api/instance/applications/addComponent', async (importOriginal) => ({
	...await importOriginal<typeof import('@/integrations/api/instance/applications/addComponent')>(),
	addComponent: vi.fn(),
}));

afterEach(() => {
	vi.clearAllMocks();
});

describe('useCreateFromTemplate', () => {
	it("marks Browse's schemas stale when the add fails, since the template may still have been installed", async () => {
		vi.mocked(addComponent).mockRejectedValue(new Error('timeout of 300000ms exceeded'));
		const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
		queryClient.setQueryData(['ins-1', 'component-schemas'], []);
		const wrapper = ({ children }: PropsWithChildren) => (
			<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
		);
		const { result } = renderHook(() => useCreateFromTemplate(vi.fn()), { wrapper });

		result.current.createFromTemplate(
			{ contents: { id: 'vanilla' }, project: 'shop' } as Parameters<
				typeof result.current.createFromTemplate
			>[0],
		);

		await vi.waitFor(() => expect(queryClient.getQueryState(['ins-1', 'component-schemas'])?.isInvalidated).toBe(true));
		expect(reloadRootEntries).not.toHaveBeenCalled();
	});
});
