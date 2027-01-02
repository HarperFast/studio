/** @vitest-environment jsdom */
import { authStore } from '@/features/auth/store/authStore';
import { dropComponent } from '@/integrations/api/instance/applications/dropComponent';
import { getComponentFile } from '@/integrations/api/instance/applications/getComponentFile';
import { setComponentFile } from '@/integrations/api/instance/applications/setComponentFile';
import { rejectReplicationFailures } from '@/integrations/api/replication';
import { OUTCOME_UNKNOWN_TITLE, UNANSWERED_WRITE_MESSAGE } from '@/integrations/api/unansweredWrite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useRenameFiles } from './useRenameFiles';

vi.mock('@/config/useInstanceClient', () => ({
	useInstanceClientIdParams: () => ({ entityId: 'ins-1', entityType: 'instance' }),
}));
vi.mock('@/features/instance/applications/hooks/useEditorView', () => ({
	useEditorView: () => ({ reloadRootEntries: vi.fn(), setFocusedItem: vi.fn(), setSelectedItems: vi.fn() }),
}));
vi.mock('@/integrations/api/instance/applications/getComponentFile', async importOriginal => ({
	...await importOriginal(),
	getComponentFile: vi.fn().mockResolvedValue({ message: 'Y29udGVudHM=' }),
}));
vi.mock('@/integrations/api/instance/applications/setComponentFile', () => ({
	setComponentFile: vi.fn().mockResolvedValue({}),
}));
vi.mock('@/integrations/api/instance/applications/dropComponent', () => ({ dropComponent: vi.fn() }));
vi.mock(
	'sonner',
	() => ({ toast: { loading: vi.fn(() => 'rename-toast'), error: vi.fn(), success: vi.fn(), warning: vi.fn() } }),
);

const replicationTimedOut = {
	message: 'Successfully deleted: app/old.js',
	replicated: [{ node: 'node-2', reason: 'timed out', status: 'failed' as const }],
};

const dropSent = {
	method: 'post',
	data: JSON.stringify({ operation: 'drop_component' }),
} as InternalAxiosRequestConfig;

function rename(from = 'app/old.js', to = 'app/new.js') {
	const queryClient = new QueryClient();
	const { result } = renderHook(() => useRenameFiles(), {
		wrapper: ({ children }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
	});
	return result.current([{ from, to }]);
}

describe('useRenameFiles', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(getComponentFile).mockResolvedValue({
			project: 'app',
			file: 'old.js',
			birthtime: '',
			size: 8,
			message: 'Y29udGVudHM=',
		});
	});

	it('says a rename whose last write got no answer may have gone through', async () => {
		vi.mocked(dropComponent).mockRejectedValue(
			new AxiosError('timeout of 60000ms exceeded', AxiosError.ECONNABORTED, dropSent),
		);

		await expect(rename()).resolves.toBe(false);

		expect(toast.error).toHaveBeenCalledWith(
			OUTCOME_UNKNOWN_TITLE,
			expect.objectContaining({ id: 'rename-toast', description: UNANSWERED_WRITE_MESSAGE }),
		);
	});

	it('still says a refused rename failed', async () => {
		vi.mocked(dropComponent).mockRejectedValue(new Error('Unable to locate project'));

		await expect(rename()).resolves.toBe(false);

		expect(toast.error).toHaveBeenCalledWith(
			'Rename Failed',
			expect.objectContaining({ id: 'rename-toast', description: 'Unable to locate project' }),
		);
	});

	it('names the peer a rename failed to reach, not an unexpected error', async () => {
		vi.mocked(dropComponent).mockImplementation(() =>
			Promise.resolve(rejectReplicationFailures({ data: replicationTimedOut })) as never
		);

		await expect(rename()).resolves.toBe(false);

		expect(toast.error).toHaveBeenCalledWith(
			'Rename Failed',
			expect.objectContaining({
				id: 'rename-toast',
				description: 'Failed to replicate to the peer node:\nnode-2: timed out',
			}),
		);
	});

	it('stops at any file Harper answers protected, even one whose name the batch check skips', async () => {
		vi.mocked(getComponentFile).mockResolvedValue({
			project: 'app',
			file: 'secrets.env',
			birthtime: '',
			size: 20,
			protected: true,
			keys: ['API_KEY'],
			message: 'API_KEY=********\n',
		});

		await expect(rename('app/secrets.env', 'app/old.env')).resolves.toBe(false);

		expect(getComponentFile).toHaveBeenCalledTimes(1);
		expect(setComponentFile).not.toHaveBeenCalled();
		expect(dropComponent).not.toHaveBeenCalled();
	});

	it('stops at a protected .env, before writing the copy or dropping the original', async () => {
		vi.mocked(getComponentFile).mockResolvedValueOnce({
			project: 'app',
			file: '.env',
			birthtime: '',
			size: 20,
			protected: true,
			keys: ['API_KEY'],
			message: 'API_KEY=********\n',
		});

		await expect(rename('app/.env', 'app/.env.old')).resolves.toBe(false);

		expect(setComponentFile).not.toHaveBeenCalled();
		expect(dropComponent).not.toHaveBeenCalled();
		expect(toast.error).toHaveBeenCalledWith(
			'Rename Failed',
			expect.objectContaining({
				id: 'rename-toast',
				description: expect.stringContaining('app/.env is a protected .env file.'),
			}),
		);
	});

	it('moves nothing in a batch whose later .env turns out protected', async () => {
		vi.mocked(getComponentFile).mockImplementation(async ({ file }) => ({
			project: 'app',
			file: file!,
			birthtime: '',
			size: 20,
			...(file === '.env'
				? { protected: true, keys: ['API_KEY'], message: 'API_KEY=********\n' }
				: { message: 'Y29udGVudHM=' }),
		}));
		const queryClient = new QueryClient();
		const { result } = renderHook(() => useRenameFiles(), {
			wrapper: ({ children }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
		});

		await expect(result.current([
			{ from: 'app/index.js', to: 'other/index.js' },
			{ from: 'app/.env', to: 'other/.env' },
		])).resolves.toBe(false);

		expect(setComponentFile).not.toHaveBeenCalled();
		expect(dropComponent).not.toHaveBeenCalled();
		expect(toast.error).toHaveBeenCalledWith(
			'Rename Failed',
			expect.objectContaining({ description: expect.stringContaining('app/.env is a protected .env file.') }),
		);
	});

	it.each([
		['the rename is given up', (giveUp: () => void) => giveUp()],
		['the instance is signed out of', () => vi.spyOn(authStore, 'getSignOutGeneration').mockReturnValue(99)],
	])('writes nothing when %s while the batch reads its .env files', async (_, interrupt) => {
		let finishRead!: () => void;
		vi.mocked(getComponentFile).mockImplementationOnce(() =>
			new Promise(resolve => {
				finishRead = () =>
					resolve({ project: 'app', file: '.env', birthtime: '', size: 12, message: 'QVBJX0tFWT1yZWFs' });
			})
		);
		const queryClient = new QueryClient();
		const { result } = renderHook(() => useRenameFiles(), {
			wrapper: ({ children }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
		});
		const giveUp = new AbortController();

		try {
			const renaming = result.current([
				{ from: 'app/.env', to: 'other/.env' },
				{ from: 'app/config/.env.production', to: 'other/config/.env.production' },
			], { signal: giveUp.signal });
			await vi.waitFor(() => expect(getComponentFile).toHaveBeenCalledTimes(1));
			interrupt(() => giveUp.abort());
			finishRead();

			await expect(renaming).resolves.toBe(false);
		} finally {
			vi.restoreAllMocks();
		}
		expect(getComponentFile).toHaveBeenCalledTimes(1);
		expect(setComponentFile).not.toHaveBeenCalled();
		expect(dropComponent).not.toHaveBeenCalled();
		expect(toast.warning).toHaveBeenCalledWith(
			'Rename Cancelled',
			expect.objectContaining({ id: 'rename-toast', description: 'Nothing was renamed.' }),
		);
	});

	it('still copies and drops an .env file Harper returned in full, as before 5.2', async () => {
		vi.mocked(getComponentFile).mockResolvedValue({
			project: 'app',
			file: '.env',
			birthtime: '',
			size: 12,
			message: 'QVBJX0tFWT1yZWFs',
		});
		vi.mocked(dropComponent).mockResolvedValue({ message: 'dropped' });

		await expect(rename('app/.env', 'app/.env.old')).resolves.toBe(true);

		expect(setComponentFile).toHaveBeenCalledWith(
			expect.objectContaining({ project: 'app', file: '.env.old', payload: 'QVBJX0tFWT1yZWFs' }),
		);
		expect(dropComponent).toHaveBeenCalledWith(expect.objectContaining({ project: 'app', file: '.env' }));
	});
});
