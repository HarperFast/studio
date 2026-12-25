/** @vitest-environment jsdom */
import { OFFLINE_TITLE, OfflineError } from '@/integrations/api/offlineError';
import { queryClient } from '@/react-query/queryClient';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { PropsWithChildren } from 'react';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { put } = vi.hoisted(() => ({ put: vi.fn() }));
vi.mock('@/config/apiClient', () => ({ apiClient: { put } }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() } }));

import { useProcessStripePaymentMethod } from './useProcessStripePaymentMethod';

const wrapper = ({ children }: PropsWithChildren) => (
	<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
);

afterEach(() => {
	queryClient.clear();
	vi.restoreAllMocks();
});

describe('useProcessStripePaymentMethod', () => {
	it('does not blame the card for a save tried offline', async () => {
		vi.spyOn(console, 'debug').mockImplementation(() => {});
		put.mockRejectedValue(new OfflineError(undefined));
		const onFinished = vi.fn();
		const { result } = renderHook(() => useProcessStripePaymentMethod('org-1'), { wrapper });

		act(() => result.current('pm_card', onFinished));

		await waitFor(() => expect(onFinished).toHaveBeenCalledWith(false));
		expect(vi.mocked(toast.error).mock.calls.map(([title]) => title)).toEqual([OFFLINE_TITLE]);
	});
});
