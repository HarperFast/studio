/**
 * @vitest-environment jsdom
 */
import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { ReactNode } from 'react';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { post } = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock('@/config/apiClient', () => ({ apiClient: { post } }));

import { mutationErrorHandler } from '@/react-query/queryClient';
import { useCreateNewClusterMutation } from './useCreateNewCluster';

afterEach(() => {
	vi.restoreAllMocks();
	post.mockReset();
});

function refusal(title: string) {
	return { isAxiosError: true, message: 'Request failed', response: { status: 409, data: { title, status: 409 } } };
}

function wrapper({ children }: { children: ReactNode }) {
	const client = new QueryClient({ mutationCache: new MutationCache({ onError: mutationErrorHandler }) });
	return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe('useCreateNewClusterMutation', () => {
	it('leaves a refusal to the form while it is there to show it', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const toastError = vi.spyOn(toast, 'error');
		post.mockRejectedValueOnce(refusal('Taken'));
		const { result } = renderHook(() => useCreateNewClusterMutation(), { wrapper });
		act(() => result.current.mutate({ name: 'c', organizationId: 'org-1', regionPlans: [] }));
		await waitFor(() => expect(result.current.isError).toBe(true));
		expect(toastError).not.toHaveBeenCalled();
	});

	it('toasts a refusal that lands after the form has gone', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const toastError = vi.spyOn(toast, 'error');
		let reject: (reason: unknown) => void = () => {};
		post.mockReturnValueOnce(new Promise((_resolve, rejectWith) => (reject = rejectWith)));
		const { result, unmount } = renderHook(() => useCreateNewClusterMutation(), { wrapper });
		act(() => result.current.mutate({ name: 'c', organizationId: 'org-1', regionPlans: [] }));
		unmount();
		await act(async () => reject(refusal('Taken')));
		await waitFor(() =>
			expect(toastError).toHaveBeenCalledWith('Error', expect.objectContaining({ description: 'Taken' }))
		);
	});
});
