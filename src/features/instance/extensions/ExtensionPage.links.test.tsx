/**
 * @vitest-environment jsdom
 */
import { checkExtensionAccess } from '@/features/instance/extensions/access';
import type { ExtensionDataSource, ExtensionRecord } from '@/features/instance/extensions/dataSource';
import { ExtensionPage } from '@/features/instance/extensions/ExtensionPage';
import { parseStudioConfiguration } from '@/features/instance/extensions/parseStudioConfiguration';
import type { PlacedExtensionPage } from '@/features/instance/extensions/useStudioExtensions';
import type { LocalRolePermission } from '@/integrations/api/api.patch';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	Outlet,
	RouterProvider,
} from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const superUser: LocalRolePermission = { super_user: true };
const read = { read: true, insert: false, update: false, delete: false, attribute_permissions: [] };
const reader: LocalRolePermission = { super_user: false, shop: { tables: { Rule: read } } };

const mocks = vi.hoisted(() => ({
	permission: {} as LocalRolePermission,
	pages: [] as PlacedExtensionPage[],
	records: [] as ExtensionRecord[],
	isLarge: false,
}));
const dataSource: ExtensionDataSource = {
	id: 'test',
	list: async () => ({ records: mocks.records, truncated: false }),
	exceedsRowLimit: async () => mocks.isLarge,
	listPage: async () => ({ records: mocks.records, hasMore: false }) as never,
	describeAttributes: async () => [] as never,
	count: vi.fn(),
	get: vi.fn(),
	insert: vi.fn(),
	update: vi.fn(),
	remove: vi.fn(),
	send: async () => ({ rules: mocks.records }),
	readOperation: async () => mocks.records,
};
vi.mock('@/features/instance/applications/useApplicationsEditorPath', () => ({
	useApplicationsEditorPath: () => undefined,
}));
vi.mock('@/hooks/useInstanceOperationPermission', () => ({ useInstanceOperationVersion: () => '5.4.6' }));
vi.mock('@/features/instance/extensions/useStudioExtensions', () => ({
	useExtensionPages: () => mocks.pages,
	useExtensionDataSource: () => dataSource,
	useExtensionPermission: () => mocks.permission,
}));

beforeEach(() => {
	mocks.permission = superUser;
	mocks.isLarge = false;
	mocks.records = [{ id: '1', source: '/old', owner: 'shop_editor' }, { id: '2', source: '/older', owner: null }];
});
afterEach(cleanup);

/** A page's sections on the cluster's route, as `get_studio_configuration` answers with them. */
function open(sections: unknown[], page: Record<string, unknown> = {}) {
	mocks.pages = parseStudioConfiguration({
		pages: [{
			component: 'shop-admin',
			application: 'shop-admin',
			id: 'links',
			name: 'Shop admin',
			placement: 'tab',
			access: {
				tables: [{ database: 'shop', table: 'Rule', actions: ['read'] }],
				optional: {
					tables: [{ database: 'shop', table: 'Rule', actions: ['update'] }],
					operations: ['shop_rules'],
					reads: ['shop_rules_list'],
				},
			},
			content: { kind: 'sections', requires: ['link', 'operation-data', 'action-io'], sections },
			...page,
		}],
	}).pages.map((parsed) => ({ ...parsed, verdict: checkExtensionAccess(mocks.permission, parsed.access) }));
	const root = createRootRoute({ component: Outlet });
	const cluster = createRoute({ getParentRoute: () => root, path: '$organizationId/$clusterId', component: Outlet });
	const router = createRouter({
		routeTree: root.addChildren([cluster.addChildren([
			createRoute({
				getParentRoute: () => cluster,
				path: 'x/$extensionKey',
				component: () => <ExtensionPage placement="tab" />,
			}),
			...['databases/{-$databaseName}/{-$tableName}', 'logs', 'config/roles', 'config/secrets'].map((path) =>
				createRoute({ getParentRoute: () => cluster, path, component: () => <h1>Opened</h1> })
			),
		])]),
		history: createMemoryHistory({
			initialEntries: [`/org-a/clu-b/x/${encodeURIComponent(mocks.pages[0].key)}`],
		}),
	});
	render(
		<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
			<RouterProvider router={router as never} />
		</QueryClientProvider>,
	);
	return router;
}

const table = (overrides: Record<string, unknown> = {}) => ({
	type: 'table',
	title: 'Redirects',
	database: 'shop',
	table: 'Rule',
	columns: [
		{ attribute: 'source', label: 'From' },
		{ attribute: 'owner', label: 'Owner', format: 'link', link: { page: 'roles' } },
	],
	...overrides,
});

describe("a component page's links", () => {
	it.each([
		[{ page: 'databases' }, '/org-a/clu-b/databases'],
		[
			{ page: 'databases', database: 'shop', table: '100% #1? & rules' },
			'/org-a/clu-b/databases/shop/100%25%20%231%3F%20%26%20rules',
		],
		[{ page: 'logs' }, '/org-a/clu-b/logs?application=shop-admin'],
		[{ page: 'roles' }, '/org-a/clu-b/config/roles'],
		[{ page: 'secrets' }, '/org-a/clu-b/config/secrets'],
	])('open the page they name from a section and from an action: %o', async (link, href) => {
		for (
			const section of [
				{ type: 'link', title: 'Look closer', description: 'Why to go there.', label: 'Go there', link },
				{ type: 'actions', actions: [{ label: 'Go there', link }] },
			]
		) {
			const router = open([section]);
			const opener = await screen.findByRole('link', { name: 'Go there' });
			expect(opener.getAttribute('href')).toBe(href);
			fireEvent.click(opener);
			expect(await screen.findByRole('heading', { name: 'Opened' })).toBeTruthy();
			expect(router.state.location.href).toBe(href);
			cleanup();
		}
	});

	it("search the log for the application a plugin's page belongs to, which is what Harper names on its lines", async () => {
		open([{ type: 'link', label: 'View logs', link: { page: 'logs' } }], {
			component: 'shop-admin.@shop/audit',
			plugins: ['@shop/audit'],
		});
		const opener = await screen.findByRole('link', { name: 'View logs' });
		expect(opener.getAttribute('href')).toBe('/org-a/clu-b/logs?application=shop-admin');
	});

	it.each([['a small table', false], ['a table Harper pages', true]])(
		"open from a column's values in %s",
		async (_, isLarge) => {
			mocks.isLarge = isLarge;
			const router = open([table()]);
			const opener = await screen.findByRole('link', { name: 'shop_editor' });
			// The row without an owner has nothing to open.
			expect(screen.getAllByRole('row').at(-1)!.textContent).toBe('/older—');
			expect(screen.getAllByRole('link')).toHaveLength(1);
			fireEvent.click(opener);
			await waitFor(() => expect(router.state.location.href).toBe('/org-a/clu-b/config/roles'));
		},
	);

	it.each([['a small table', false], ['a table Harper pages', true]])(
		"don't open the row's editor in %s",
		async (_, isLarge) => {
			mocks.isLarge = isLarge;
			open([table({ fields: [{ attribute: 'source', label: 'From path', input: 'text' }] })]);
			// Opens a new tab in a browser, so the page stays, and a click the row also took would show its editor.
			fireEvent.click(await screen.findByRole('link', { name: 'shop_editor' }), { metaKey: true });
			expect(screen.queryByRole('dialog')).toBeNull();
			fireEvent.click(screen.getByText('/old'));
			expect(await screen.findByRole('dialog')).toBeTruthy();
		},
	);

	it("open from an operation's table and from an action's result", async () => {
		const { columns } = table();
		open([
			{ type: 'table', source: { operation: 'shop_rules_list' }, columns },
			{
				type: 'actions',
				actions: [{
					label: 'List them',
					request: { operation: 'shop_rules' },
					result: { kind: 'table', path: 'rules', columns },
				}],
			},
		]);
		const fromOperation = await screen.findByRole('link', { name: 'shop_editor' });
		expect(fromOperation.getAttribute('href')).toBe('/org-a/clu-b/config/roles');
		fireEvent.click(screen.getByRole('button', { name: 'List them' }));
		const dialog = within(await screen.findByRole('dialog'));
		fireEvent.click(dialog.getByRole('button', { name: 'List them' }));
		expect((await dialog.findByRole('link', { name: 'shop_editor' })).getAttribute('href'))
			.toBe('/org-a/clu-b/config/roles');
	});

	it("are off, saying why, for a role that can't open the page, and plain text in a table", async () => {
		mocks.permission = reader;
		open([
			{ type: 'link', label: 'See secrets', link: { page: 'secrets' } },
			{ type: 'actions', actions: [{ label: 'View logs', link: { page: 'logs' } }] },
			table(),
		]);
		const secrets = await screen.findByRole('button', {
			name: 'See secrets',
			description: 'Only super users can open Secrets.',
		});
		expect(secrets.hasAttribute('disabled')).toBe(true);
		expect(
			screen.getByRole('button', { name: 'View logs', description: "Your role can't open Logs." }).hasAttribute(
				'disabled',
			),
		)
			.toBe(true);
		expect(await screen.findByText('shop_editor')).toBeTruthy();
		expect(screen.queryByRole('link')).toBeNull();
		expect(screen.queryByText('Links unavailable')).toBeNull();
	});

	it("say why when they can't be read, whoever is looking, and never lead anywhere", async () => {
		const link = { page: 'https://example.com' };
		const columns = [{ attribute: 'owner', label: 'Owner', format: 'link', link }];
		open([
			{ type: 'link', title: 'Billing', label: 'Pay', link },
			{ type: 'actions', actions: [{ label: 'Pay now', link }] },
			table({ columns }),
			{ type: 'table', title: 'From an operation', source: { operation: 'shop_rules_list' }, columns },
		]);
		expect((await screen.findByRole('note')).textContent).toContain("Its link's page can't be read.");
		expect(
			screen.getByRole('button', { name: 'Pay now', description: "Its link's page can't be read." }).hasAttribute(
				'disabled',
			),
		)
			.toBe(true);
		await waitFor(() => expect(screen.getAllByText('shop_editor')).toHaveLength(2));
		expect(screen.getAllByText('Links unavailable')).toHaveLength(2);
		expect(screen.queryByRole('link')).toBeNull();
	});

	it("name each column's mistake above the table", async () => {
		open([table({
			columns: [
				{ attribute: 'source', label: 'From', format: 'link', link: { page: 'billing' } },
				{ attribute: 'owner', label: 'Owner', format: 'link', link: 'roles' },
			],
		})]);
		const badge = await screen.findByText('Links unavailable');
		expect(badge.textContent).toContain('page "billing" isn\'t one this version of Studio knows.');
		expect(badge.textContent).toContain("Its link isn't a map naming one of Studio's pages.");
	});
});
