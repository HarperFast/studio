/** @vitest-environment jsdom */
import type { PlacedExtensionPage } from '@/features/instance/extensions/useStudioExtensions';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const operations = vi.hoisted(() => ({
	denied: new Set<string>(),
	deploymentsAvailable: false,
	componentPages: [] as PlacedExtensionPage[],
	canManage: true,
}));

vi.mock('@/config/useInstanceClient', () => ({
	useInstanceClientIdParams: () => ({ entityId: 'ins-1', instanceClient: {} }),
}));
vi.mock('@/features/instance/applications/hooks/useEditorView', () => ({
	useEditorView: () => ({
		openedEntry: { name: 'anvils', path: 'anvils', project: 'anvils', entries: [] },
		openedEntryContents: undefined,
		isSavingFile: false,
		isSavingAnyFile: false,
		restrictPackageModification: false,
	}),
}));
vi.mock('@/features/instance/applications/context/editorFileContent', () => ({
	useEditorFileContent: () => ({ content: undefined }),
}));
vi.mock('@/features/instance/applications/hooks/useSupportsDeploymentSSE', () => ({
	useDeploymentsAvailable: () => operations.deploymentsAvailable,
	useStagedDeploymentsAvailable: () => false,
}));
vi.mock('@/hooks/useInstanceOperationPermission', () => ({
	useInstanceOperationPermission: (operation: string) => !operations.denied.has(operation),
}));
vi.mock('@/hooks/useRestartInstanceClick', () => ({
	useRestartInstanceClick: () => ({ onRestartClick: vi.fn(), isRestartPending: false }),
}));
vi.mock('@tanstack/react-router', () => ({
	useNavigate: () => vi.fn(),
	useParams: () => ({ organizationId: 'org', clusterId: 'clu' }),
	Link: ({ to, children, ...props }: { to: string; children: React.ReactNode }) => (
		<a href={to} {...props}>{children}</a>
	),
}));
vi.mock('@/features/instance/extensions/useStudioExtensions', () => ({
	useApplicationExtensionPages: (project: string | undefined) =>
		operations.componentPages.filter((page) => (page.application ?? page.component) === project),
}));
vi.mock('@/hooks/usePermissions', async (importOriginal) => ({
	...await importOriginal<typeof import('@/hooks/usePermissions')>(),
	useInstanceManagePermission: () => operations.canManage,
}));
vi.mock('./PrivateDatabaseCopy/PrivateCopyIndicator', () => ({ PrivateCopyIndicator: () => null }));
vi.mock('@/features/instance/config/previews/usePreviewsAvailable', () => ({ usePreviewsProject: () => undefined }));
vi.mock('@/features/instance/config/deployFromGitHub/useDeployFromGitHubAvailable', () => ({
	useDeployFromGitHubProject: () => undefined,
}));
vi.mock('@/features/instance/applications/hooks/useBranchedDatabases', () => ({
	usePayloadBranchedDatabasesAvailable: () => false,
}));

const { ContentActions } = await import('./ContentActions');

beforeAll(() => {
	Element.prototype.hasPointerCapture ??= () => false;
	Element.prototype.scrollIntoView ??= () => undefined;
});

afterEach(() => {
	cleanup();
	operations.denied.clear();
	operations.deploymentsAvailable = false;
	operations.componentPages = [];
	operations.canManage = true;
});

async function openApplicationMenu() {
	render(<ContentActions toggledSidebar={false} toggleSidebar={() => {}} />);
	await act(async () => {
		// Radix menus open on pointerdown, not click.
		fireEvent.pointerDown(screen.getByTitle('Application'), { button: 0, ctrlKey: false });
	});
}

describe('ContentActions Application menu', () => {
	it('offers Restart to a session that can run restart_service', async () => {
		await openApplicationMenu();

		expect(screen.getByRole('menuitem', { name: /Restart/ })).toBeTruthy();
	});

	it('offers no Restart to a session that cannot', async () => {
		operations.denied.add('restart_service');
		await openApplicationMenu();

		expect(screen.queryByRole('menuitem', { name: /Restart/ })).toBeNull();
		expect(screen.getByRole('menuitem', { name: /Download Application/ })).toBeTruthy();
	});

	it("links to the project's deployments for a session that can list them, manager or not", async () => {
		operations.deploymentsAvailable = true;
		await openApplicationMenu();

		expect(screen.getByRole('menuitem', { name: /View Deployments/ })).toBeTruthy();
	});

	it('offers no deployments link to a session that cannot list them', async () => {
		operations.deploymentsAvailable = true;
		operations.denied.add('list_deployments');
		await openApplicationMenu();

		expect(screen.queryByRole('menuitem', { name: /View Deployments/ })).toBeNull();
	});
});

describe('ContentActions component pages', () => {
	const placed = (component: string, id: string, extra: Partial<PlacedExtensionPage> = {}): PlacedExtensionPage => ({
		key: `${component}.${id}`,
		component,
		id,
		name: id,
		icon: 'puzzle',
		placement: 'tab',
		content: { kind: 'sections', sections: [] },
		verdict: { allowed: true, missing: [] },
		...extra,
	});

	async function openComponentPages() {
		await openApplicationMenu();
		await act(async () => {
			fireEvent.keyDown(screen.getByRole('menuitem', { name: /Component Pages/ }), { key: 'ArrowRight' });
		});
	}

	it('lists the pages the open app adds under the app or the plugin declaring each, linking to each', async () => {
		operations.componentPages = [
			placed('anvils', 'catalog', { application: 'anvils' }),
			placed('anvils.@harperfast/redirector', 'rules', {
				application: 'anvils',
				plugins: ['@harperfast/redirector'],
				placement: 'config',
			}),
			placed('anvils.@harperfast/redirector', 'hits', { application: 'anvils', plugins: ['@harperfast/redirector'] }),
			placed('shop', 'orders', { application: 'shop' }),
		];
		await openComponentPages();

		const submenu = screen.getAllByRole('menu').at(-1)!;
		expect([...submenu.children].map((child) => child.getAttribute('aria-label') ?? child.textContent)).toEqual([
			'anvils',
			'catalog',
			'@harperfast/redirector',
			'rules (Config)',
			'hits',
		]);
		const href = (name: string) => screen.getByRole('menuitem', { name }).getAttribute('href');
		expect(href('catalog')).toBe('/org/clu/ext/anvils.catalog');
		expect(href('rules (Config)')).toBe('/org/clu/config/ext/anvils.%40harperfast%2Fredirector.rules');
		expect(screen.queryByRole('menuitem', { name: 'orders' })).toBeNull();
	});

	it("marks a page the viewer's role can't open, and still links to it, since the page says why", async () => {
		operations.componentPages = [
			placed('anvils', 'catalog', { application: 'anvils', verdict: { allowed: false, missing: ['the vault table'] } }),
			placed('anvils', 'sql', {
				application: 'anvils',
				verdict: { allowed: false, missing: [], problem: "It lists sql, one of Harper's own operations." },
			}),
		];
		await openComponentPages();

		expect(screen.getByRole('menuitem', { name: 'catalog (not available to your role)' }).getAttribute('href'))
			.toBe('/org/clu/ext/anvils.catalog');
		expect(screen.getByRole('menuitem', { name: "sql (Studio can't show it)" })).toBeTruthy();
	});

	it("disables a locked Config page for a role that can't manage the instance, since Config would send it away", async () => {
		operations.canManage = false;
		const locked = { allowed: false, missing: ['the vault table'] };
		operations.componentPages = [
			placed('anvils', 'catalog', { application: 'anvils', verdict: locked }),
			placed('anvils', 'rules', { application: 'anvils', placement: 'config', verdict: locked }),
			placed('anvils', 'hits', { application: 'anvils', placement: 'config' }),
		];
		await openComponentPages();

		const rules = screen.getByRole('menuitem', { name: 'rules (Config, not available to your role)' });
		expect(rules.getAttribute('aria-disabled')).toBe('true');
		expect(rules.getAttribute('href')).toBeNull();
		expect(screen.getByRole('menuitem', { name: 'catalog (not available to your role)' }).getAttribute('href'))
			.toBe('/org/clu/ext/anvils.catalog');
		expect(screen.getByRole('menuitem', { name: 'hits (Config)' }).getAttribute('href'))
			.toBe('/org/clu/config/ext/anvils.hits');
	});

	it('offers the Application menu for an app with pages even when nothing else in it applies', async () => {
		for (const operation of ['restart_service', 'list_deployments', 'package_component']) {
			operations.denied.add(operation);
		}
		operations.componentPages = [placed('anvils', 'catalog', { application: 'anvils' })];
		await openComponentPages();

		expect(screen.getByRole('menuitem', { name: 'catalog' })).toBeTruthy();
	});

	it('offers no Component Pages for an app that adds none', async () => {
		operations.componentPages = [placed('shop', 'orders', { application: 'shop' })];
		await openApplicationMenu();

		expect(screen.queryByRole('menuitem', { name: /Component Pages/ })).toBeNull();
	});
});

describe('ContentActions Logs button', () => {
	const renderWithLogs = (logs?: Parameters<typeof ContentActions>[0]['logs']) =>
		render(<ContentActions toggledSidebar={false} toggleSidebar={() => {}} logs={logs} />);

	it('says whether the panel is open, points at it, and toggles it', () => {
		const toggle = vi.fn();
		const logs = { toggle, buttonRef: createRef<HTMLButtonElement>(), panelId: 'log-panel' };
		const { rerender } = renderWithLogs({ ...logs, open: false });
		const button = screen.getByRole('button', { name: 'Logs' });
		expect(logs.buttonRef.current).toBe(button);
		expect(button.getAttribute('aria-expanded')).toBe('false');
		expect(button.getAttribute('aria-controls')).toBeNull();
		fireEvent.click(button);
		expect(toggle).toHaveBeenCalledOnce();

		rerender(<ContentActions toggledSidebar={false} toggleSidebar={() => {}} logs={{ ...logs, open: true }} />);
		expect(button.getAttribute('aria-expanded')).toBe('true');
		expect(button.getAttribute('aria-controls')).toBe('log-panel');
	});

	it('is absent when there is no panel to open', () => {
		renderWithLogs();
		expect(screen.queryByRole('button', { name: 'Logs' })).toBeNull();
	});
});
