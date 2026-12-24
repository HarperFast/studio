/** @vitest-environment jsdom */
import { useEditorView } from '@/features/instance/applications/hooks/useEditorView';
import { emitToListeners } from '@/lib/events/listener';
import { clearSessionStorage } from '@/lib/storage/clearSessionStorage';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, renderHook } from '@testing-library/react';
import type { AxiosInstance } from 'axios';
import type { PropsWithChildren } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const route = vi.hoisted(() => ({ navigate: vi.fn(), search: {} as { open?: string } }));

vi.mock('@/lib/events/listener', { spy: true });
vi.mock('@/config/useInstanceClient', () => {
	const instanceClient = { post: async () => ({ data: { name: 'components', entries: [] } }) };
	const params = { entityId: 'instance-1', entityType: 'instance', instanceClient };
	return { useInstanceClientIdParams: () => params as typeof params & { instanceClient: AxiosInstance } };
});
vi.mock('@/config/useEntityRestURL', () => ({ useEntityRestURL: () => 'https://instance.example.com:9925' }));
vi.mock('@tanstack/react-router', () => ({
	useNavigate: () => route.navigate,
	useSearch: () => route.search,
	useParams: () => ({ instanceId: 'instance-1' }),
}));

import { EditorViewProvider } from './EditorViewProvider';

function followLink(open: string) {
	route.search = { open };
	const queryClient = new QueryClient();
	function wrapper({ children }: PropsWithChildren) {
		return (
			<QueryClientProvider client={queryClient}>
				<EditorViewProvider>{children}</EditorViewProvider>
			</QueryClientProvider>
		);
	}
	return renderHook(useEditorView, { wrapper }).result.current;
}

afterEach(() => {
	cleanup();
	clearSessionStorage();
	vi.clearAllMocks();
});

describe('EditorViewProvider open links', () => {
	it('opens the file inside its folders, then clears the link', () => {
		const view = followLink('blog/schemas/posts.graphql');

		expect(view.selectedItems).toEqual(['blog/schemas/posts.graphql']);
		expect(view.focusedItem).toBe('blog/schemas/posts.graphql');
		expect(view.expandedItems).toEqual(['blog', 'blog/schemas']);
		expect(route.navigate).toHaveBeenCalledWith({ search: undefined });
		expect(emitToListeners).not.toHaveBeenCalled();
	});

	it('opens the file and asks for a new table for ?AddSchemaTable=true', () => {
		const view = followLink('blog/schema.graphql?AddSchemaTable=true');

		expect(view.selectedItems).toEqual(['blog/schema.graphql']);
		expect(route.navigate).toHaveBeenCalledWith({ search: undefined });
		expect(vi.mocked(emitToListeners).mock.calls).toEqual([['AddSchemaTable', true, undefined]]);
	});

	it('opens the folder and the Add file dialog for ?ShowAddDirectoryOrFileModalType=file', () => {
		const view = followLink('blog/schemas?ShowAddDirectoryOrFileModalType=file');

		expect(view.selectedItems).toEqual(['blog/schemas']);
		expect(route.navigate).toHaveBeenCalledWith({ search: undefined });
		expect(vi.mocked(emitToListeners).mock.calls).toEqual([['ShowAddDirectoryOrFileModalType', 'file', undefined]]);
	});

	it.each([
		'AddSchemaTable',
		'AddSchemaTable=',
		'AddSchemaTable=false',
		'AddSchemaTable=1',
		'AddSchemaTable=file',
		'AddSchemaTable=true?',
		'AddSchemaTable=true&x=1',
		'AddSchemaTable=true?x=1',
		'x=1?AddSchemaTable=true',
		'ShowAddDirectoryOrFileModalType',
		'ShowAddDirectoryOrFileModalType=true',
		'ShowAddDirectoryOrFileModalType=directory',
		'ShowAddDirectoryOrFileModalType=file&x=1',
		'ShowAddDirectoryOrFileModalType=file?x=1',
		'AddSchemaTable=true?ShowAddDirectoryOrFileModalType=file',
		'FocusFileTree=true',
		'NavigateBack=true',
		'ShowDownloadApplicationModal=true',
		'ShowRenameFileModal=true',
	])('only opens the file for ?%s', (rest) => {
		const view = followLink(`blog/schema.graphql?${rest}`);

		expect(view.selectedItems).toEqual(['blog/schema.graphql']);
		expect(route.navigate).toHaveBeenCalledWith({ search: undefined });
		expect(emitToListeners).not.toHaveBeenCalled();
	});
});
