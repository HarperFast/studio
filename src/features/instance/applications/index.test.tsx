/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApplicationsEditor } from './index';

const browse = vi.hoisted(() => ({ allowed: true as boolean | undefined }));
vi.mock('@/hooks/useInstanceOperationPermission', () => ({
	useInstanceOperationAccess: () => browse.allowed,
	useInstanceOperationPermission: () => false,
}));
vi.mock('./hooks/useEditorView', () => ({ useEditorView: () => ({ openedEntry: undefined }) }));
vi.mock('@/hooks/useSessionToggler', () => ({ useSessionToggler: () => ({ toggle: () => {}, toggled: false }) }));
vi.mock('@tanstack/react-router', () => ({
	Navigate: ({ to }: { to: string }) => <div data-testid="redirect">{to}</div>,
	useParams: () => ({ organizationId: 'org-1', clusterId: 'cl-1' }),
}));
vi.mock('./components/ApplicationsSidebar', () => ({ ApplicationsSidebar: () => null }));
vi.mock('./components/ContentActions', () => ({ ContentActions: () => null }));
vi.mock('./components/ContentViewer', () => ({ ContentViewer: () => null }));
vi.mock('./context/EditorViewProvider', () => ({
	EditorViewProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('./modals/AddDirectoryOrFileModal', () => ({ AddDirectoryOrFileModal: () => null }));
vi.mock('./modals/ApplicationPrivateCopyModal', () => ({ ApplicationPrivateCopyModal: () => null }));
vi.mock('./modals/DeleteDirectoryOrFileModal', () => ({ DeleteDirectoryOrFileModal: () => null }));
vi.mock('./modals/DownloadApplicationModal', () => ({ DownloadApplicationModal: () => null }));
vi.mock('./modals/OverwriteConfirmModal', () => ({ OverwriteConfirmModal: () => null }));
vi.mock('./modals/RedeployApplicationModal', () => ({ RedeployApplicationModal: () => null }));
vi.mock('./modals/RenameFileModal', () => ({ RenameFileModal: () => null }));

describe('ApplicationsEditor below the instance notices', () => {
	afterEach(cleanup);

	it('starts the file tray and the content pane below them', () => {
		const { container } = render(<ApplicationsEditor />);
		for (
			const pane of [
				container.querySelector('#file-explorer-sidebar'),
				container.querySelector('.applications-content'),
			]
		) {
			expect(pane!.className).toContain('top-[calc(--spacing(32)+var(--instance-notices-height,0px))]');
		}
	});
});

describe('ApplicationsEditor sidebar resizing', () => {
	beforeEach(() => localStorage.clear());
	afterEach(cleanup);

	it('moves both the file tray and the content pane while dragging, then saves the width', () => {
		const { container } = render(<ApplicationsEditor />);
		const tray = container.querySelector<HTMLElement>('#file-explorer-sidebar')!;
		const content = container.querySelector<HTMLElement>('.applications-content')!;
		const separator = screen.getByRole('separator', { name: 'Resize sidebar' });
		expect(tray.style.getPropertyValue('--app-sidebar-width')).toBe('224px');
		expect(content.style.getPropertyValue('--app-sidebar-width')).toBe('224px');
		expect(separator.className).toContain('touch-none');

		fireEvent.pointerDown(separator, { button: 0, pointerId: 1, clientX: 222 });
		fireEvent.pointerMove(window, { pointerId: 1, clientX: 302 });
		expect(tray.style.getPropertyValue('--app-sidebar-width')).toBe('304px');
		expect(content.style.getPropertyValue('--app-sidebar-width')).toBe('304px');
		fireEvent.pointerUp(window, { pointerId: 1, clientX: 302 });

		expect(separator.getAttribute('aria-valuenow')).toBe('304');
		expect(localStorage.getItem('ApplicationsSidebarWidth')).toBe('304');
	});

	it('resizes from the keyboard through the focusable separator', () => {
		render(<ApplicationsEditor />);
		const separator = screen.getByRole('separator', { name: 'Resize sidebar' });
		expect(separator.tabIndex).toBe(0);
		expect(separator.getAttribute('aria-valuemin')).toBe('180');
		expect(separator.getAttribute('aria-valuemax')).toBe('512');

		fireEvent.keyDown(separator, { key: 'ArrowRight' });
		expect(separator.getAttribute('aria-valuenow')).toBe('234');
		expect(localStorage.getItem('ApplicationsSidebarWidth')).toBe('234');
	});
});

describe('ApplicationsEditor access', () => {
	afterEach(() => {
		cleanup();
		browse.allowed = true;
	});

	it('waits, rather than leaving, while it cannot yet tell whether the session may list components', () => {
		browse.allowed = undefined;
		render(<ApplicationsEditor />);

		expect(screen.getByText('Loading...')).toBeTruthy();
		expect(screen.queryByTestId('redirect')).toBeNull();
	});

	it('sends a session that cannot list components to Databases', () => {
		browse.allowed = false;
		render(<ApplicationsEditor />);

		expect(screen.getByTestId('redirect').textContent).toBe('/org-1/cl-1/databases');
	});
});
