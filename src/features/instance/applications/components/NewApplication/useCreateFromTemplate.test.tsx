/**
 * @vitest-environment jsdom
 */
import { addComponent } from '@/integrations/api/instance/applications/addComponent';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { PropsWithChildren } from 'react';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useCreateFromTemplate } from './useCreateFromTemplate';

const reloadRootEntries = vi.hoisted(() => vi.fn());

vi.mock('sonner', () => ({
	toast: { loading: vi.fn(() => 'toast'), success: vi.fn(), error: vi.fn(), dismiss: vi.fn() },
}));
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
vi.mock('@/integrations/api/instance/applications/addComponent', async () => {
	const { useMutation } = await import('@tanstack/react-query');
	const addComponent = vi.fn();
	return { addComponent, useAddComponentMutation: () => useMutation({ mutationFn: addComponent }) };
});

type Added = Awaited<ReturnType<typeof addComponent>>;
interface Install {
	resolve: (added: Added) => void;
	reject: (error: Error) => void;
}

afterEach(() => {
	vi.clearAllMocks();
});

describe('useCreateFromTemplate', () => {
	it.each([
		['answered', (install: Install) => install.resolve({ message: 'Successfully added project: shop' }), []],
		['failed', (install: Install) => install.reject(new Error('timeout of 300000ms exceeded')), [['toast']]],
	])(
		"marks Browse's schemas stale once an install is %s, though the form is gone by then",
		async (_, settle, dismissed) => {
			const install = {} as Install;
			vi.mocked(addComponent).mockReturnValue(
				new Promise<Added>((resolve, reject) => Object.assign(install, { resolve, reject })),
			);
			const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
			queryClient.setQueryData(['ins-1', 'component-schemas'], []);
			const wrapper = ({ children }: PropsWithChildren) => (
				<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
			);
			const { result, unmount } = renderHook(() => useCreateFromTemplate(vi.fn()), { wrapper });
			act(() => {
				result.current.createFromTemplate(
					{ contents: { id: 'vanilla' }, project: 'shop' } as Parameters<typeof result.current.createFromTemplate>[0],
				);
			});
			await vi.waitFor(() => expect(addComponent).toHaveBeenCalled());

			unmount();
			settle(install);

			await vi.waitFor(() =>
				expect(queryClient.getQueryState(['ins-1', 'component-schemas'])?.isInvalidated).toBe(true)
			);
			expect(reloadRootEntries).not.toHaveBeenCalled();
			// The global handler says why it failed, and nothing else would take the spinner down.
			expect(vi.mocked(toast.dismiss).mock.calls).toEqual(dismissed);
		},
	);
});
