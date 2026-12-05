// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { useDeleteTableRecords, useTableDeletePending } from './deleteTableRecords';

describe('useTableDeletePending', () => {
	it("sees a delete on its own table that another view started, until it's answered", async () => {
		const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
		const wrapper = ({ children }: { children: ReactNode }) => (
			<QueryClientProvider client={client}>{children}</QueryClientProvider>
		);
		const sender = renderHook(() => useDeleteTableRecords(), { wrapper });
		let answer!: (value: unknown) => void;
		const post = vi.fn(() => new Promise((resolve) => (answer = resolve)));
		act(() =>
			sender.result.current.mutate({
				entityId: 'ins-1',
				instanceClient: { post } as never,
				databaseName: 'data',
				tableName: 'dog',
				hashValues: ['a'],
			} as never)
		);
		sender.unmount();

		const { result } = renderHook(() => ({
			dog: useTableDeletePending('ins-1', 'data', 'dog'),
			cat: useTableDeletePending('ins-1', 'data', 'cat'),
			otherInstance: useTableDeletePending('ins-2', 'data', 'dog'),
		}), { wrapper });
		await vi.waitFor(() => expect(result.current.dog).toBe(true));
		expect(result.current.cat).toBe(false);
		expect(result.current.otherInstance).toBe(false);

		await act(async () => answer({ data: { deleted_hashes: ['a'], skipped_hashes: [] } }));
		await vi.waitFor(() => expect(result.current.dog).toBe(false));
	});
});
