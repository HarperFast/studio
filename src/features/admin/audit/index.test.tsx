/**
 * @vitest-environment jsdom
 */
import { focusManager, QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { auth, get, navigate, route } = vi.hoisted(() => ({
	auth: { user: null as unknown },
	get: vi.fn(),
	navigate: vi.fn(),
	route: { search: {} as Record<string, unknown> },
}));

const ADMIN = {
	fabricRole: 'fabric_admin',
	staffPermissions: ['audit:read', 'user:status', 'user:read', 'cluster:read', 'workflow:read', 'agent:read'],
};

vi.mock('@/config/apiClient', () => ({ apiClient: { get } }));
vi.mock('@/hooks/useAuth', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/hooks/useAuth')>()),
	useCloudAuth: () => ({ isLoading: false, user: auth.user }),
}));
vi.mock('@tanstack/react-router', () => ({
	Link: ({ to, params, children }: { to: string; params?: Record<string, string>; children: React.ReactNode }) => (
		<a href={Object.entries(params ?? {}).reduce((href, [name, value]) => href.replace(`$${name}`, value), to)}>
			{children}
		</a>
	),
	useNavigate: () => navigate,
	useSearch: () => route.search,
}));

import { AuditAdminIndex } from './index';

const ENTRIES = [
	{
		id: 'aud-update',
		createdAt: '2026-12-20T10:00:00.000Z',
		userId: 'usr-staff',
		apiTokenId: 'sat-1',
		endpoint: 'Admin/Plan',
		action: 'UPDATE',
		table: 'Plan',
		recordId: 'pln-1',
		from: { priceUsd: 10, status: 'ACTIVE' },
		to: { priceUsd: 12, status: 'INACTIVE' },
	},
	{
		id: 'aud-create',
		createdAt: '2026-12-19T10:00:00.000Z',
		userId: 'usr-staff',
		endpoint: 'Admin/Region',
		action: 'CREATE',
		table: 'Region',
		recordId: 'reg-1',
		from: null,
		to: { region: 'us-east', instanceCount: 3 },
	},
	{
		id: 'aud-delete',
		createdAt: '2026-12-18T10:00:00.000Z',
		userId: 'usr-other',
		endpoint: 'Admin/UpgradeBlackout',
		action: 'DELETE',
		table: 'UpgradeBlackout',
		recordId: 'ubo-1',
		from: { reason: 'Holiday freeze' },
		to: null,
	},
	{
		id: 'aud-operation',
		createdAt: '2026-12-17T10:00:00.000Z',
		userId: 'usr-staff',
		endpoint: 'Admin/User',
		action: 'OPERATION',
		table: 'hdb_user',
		recordId: 'usr-target',
		from: { role: 'fabric_readonly' },
		to: { role: 'fabric_staff' },
	},
	{
		id: 'aud-fleet',
		createdAt: '2026-12-16T10:00:00.000Z',
		userId: 'usr-staff',
		endpoint: 'Admin/UpdateClusters',
		action: 'OPERATION',
		table: null,
		recordId: null,
		from: null,
		to: { dryRun: false, clusterIdsToUpdate: ['clu-1', 'clu-2'] },
	},
	{
		id: 'aud-secret',
		createdAt: '2026-12-15T10:00:00.000Z',
		userId: 'usr-staff',
		endpoint: 'Admin/Cluster',
		action: 'UPDATE',
		table: 'Cluster',
		recordId: 'clu-1',
		from: { tempPassword: 'old-hunter2', name: 'a' },
		to: { tempPassword: 'new-hunter2', name: 'b' },
	},
];

let answer: () => Promise<unknown>;

beforeAll(() => {
	Element.prototype.hasPointerCapture ??= () => false;
	Element.prototype.setPointerCapture ??= () => undefined;
	Element.prototype.releasePointerCapture ??= () => undefined;
	Element.prototype.scrollIntoView ??= () => undefined;
});

beforeEach(() => {
	auth.user = ADMIN;
	route.search = {};
	answer = async () => ({ data: ENTRIES });
	get.mockReset();
	navigate.mockReset();
	get.mockImplementation(async (url: string) => {
		if (url.startsWith('/Admin/Audit/?')) { return answer(); }
		throw new Error(`unexpected GET ${url}`);
	});
});
afterEach(cleanup);

function renderPage() {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const view = render(
		<QueryClientProvider client={client}>
			<AuditAdminIndex />
		</QueryClientProvider>,
	);
	const rerender = () =>
		view.rerender(
			<QueryClientProvider client={client}>
				<AuditAdminIndex />
			</QueryClientProvider>,
		);
	return { rerender };
}

const requested = () => get.mock.calls.map(([url]) => url as string);

function expand(id: string) {
	fireEvent.click(screen.getByRole('button', { name: `Show changes for ${id}` }));
	return screen.getByRole('region', { name: `Changes for ${id}` });
}

const headers = (changes: HTMLElement) => within(changes).getAllByRole('columnheader').map((th) => th.textContent);

describe('AuditAdminIndex — list', () => {
	it('lists entries as central manager orders them, with who, where, what and which record', async () => {
		renderPage();
		expect(await screen.findByText('Admin/Plan')).toBeTruthy();
		expect(requested()).toEqual(['/Admin/Audit/?limit(0,101)']);
		const rows = screen.getAllByRole('button', { name: /^Show changes for / }).map((button) =>
			button.getAttribute('aria-label')
		);
		expect(rows).toEqual(ENTRIES.map((entry) => `Show changes for ${entry.id}`));
		expect(screen.getByText('sat-1').parentElement?.textContent).toBe('via API token sat-1');
		expect(within(screen.getByRole('table')).getAllByText('OPERATION')).toHaveLength(2);
	});

	it('links a record id to its admin page where one exists', async () => {
		renderPage();
		await screen.findByText('Admin/Plan');
		expect(screen.getByRole('link', { name: 'usr-target' }).getAttribute('href')).toBe('/admin/users/usr-target');
		expect(screen.queryByRole('link', { name: 'pln-1' })).toBeNull();
		expect(screen.getByText('pln-1')).toBeTruthy();
	});

	it('leaves a record id unlinked when the viewer cannot open its page', async () => {
		auth.user = { fabricRole: 'fabric_readonly', staffPermissions: ['audit:read'] };
		renderPage();
		await screen.findByText('Admin/Plan');
		expect(screen.queryByRole('link', { name: 'usr-target' })).toBeNull();
		expect(screen.getByText('usr-target')).toBeTruthy();
	});

	it('names the missing permission when central manager refuses', async () => {
		answer = async () => Promise.reject(Object.assign(new Error('Forbidden'), { response: { status: 403 } }));
		renderPage();
		expect(await screen.findByText(/This needs audit:read\./)).toBeTruthy();
	});

	it('says so when nothing matches', async () => {
		answer = async () => ({ data: [] });
		renderPage();
		expect(await screen.findByText('No entry matches these filters.')).toBeTruthy();
	});
});

describe('AuditAdminIndex — changes', () => {
	it('shows an update as before → after', async () => {
		renderPage();
		await screen.findByText('Admin/Plan');
		const changes = expand('aud-update');
		expect(headers(changes)).toEqual(['Attribute', 'Before', 'After']);
		const price = within(changes).getByText('priceUsd').closest('tr')!;
		expect([...price.querySelectorAll('td')].map((td) => td.textContent)).toEqual(['priceUsd', '10', '12']);
	});

	it('shows a created record only as written, and a deleted one only as it was', async () => {
		renderPage();
		await screen.findByText('Admin/Plan');
		const created = expand('aud-create');
		expect(headers(created)).toEqual(['Attribute', 'Value']);
		expect(within(created).getByText('"us-east"')).toBeTruthy();
		const deleted = expand('aud-delete');
		expect(headers(deleted)).toEqual(['Attribute', 'Value']);
		expect(within(deleted).getByText('"Holiday freeze"')).toBeTruthy();
		expect(within(deleted).getByText('The record as it was deleted')).toBeTruthy();
	});

	it('shows an operation as the request it was started with, beside what it replaced when recorded', async () => {
		renderPage();
		await screen.findByText('Admin/Plan');
		const fleet = expand('aud-fleet');
		expect(headers(fleet)).toEqual(['Attribute', 'Requested']);
		expect(within(fleet).getByText('Started with this request')).toBeTruthy();
		expect(within(fleet).getByText(/"clu-2"/)).toBeTruthy();
		const role = expand('aud-operation');
		expect(headers(role)).toEqual(['Attribute', 'Before', 'Requested']);
		expect(within(role).getByText('"fabric_staff"')).toBeTruthy();
	});

	it('shows what an operation replaced when that is not an object of attributes', async () => {
		answer = async () => ({ data: [{ ...ENTRIES[4], from: ['clu-1'], to: ['clu-2'] }] });
		renderPage();
		await screen.findByText('Admin/UpdateClusters');
		const changes = expand('aud-fleet');
		expect(headers(changes)).toEqual(['Attribute', 'Before', 'Requested']);
		expect(within(changes).getByText(/"clu-1"/)).toBeTruthy();
		expect(within(changes).getByText(/"clu-2"/)).toBeTruthy();
	});

	it("shows a change of type alone, and tells text from the page's own words", async () => {
		answer = async () => ({
			data: [{
				...ENTRIES[0],
				from: { value: 10, on: false, note: null, text: '' },
				to: { value: '10', on: 'false', note: 'null', text: ' ' },
			}],
		});
		renderPage();
		await screen.findByText('Admin/Plan');
		const cells = within(expand('aud-update')).getAllByRole('row').slice(1).map((row) =>
			[...row.querySelectorAll('td')].map((td) => td.textContent)
		);
		expect(cells).toEqual([
			['value', '10', '"10"'],
			['on', 'false', '"false"'],
			['note', 'null', '"null"'],
			['text', '""', '" "'],
		]);
	});

	it('never renders a credential-named value', async () => {
		renderPage();
		await screen.findByText('Admin/Plan');
		const changes = expand('aud-secret');
		expect(within(changes).getAllByText('hidden')).toHaveLength(2);
		expect(document.body.textContent).not.toContain('hunter2');
	});

	it('collapses an entry again', async () => {
		renderPage();
		await screen.findByText('Admin/Plan');
		expand('aud-update');
		fireEvent.click(screen.getByRole('button', { name: 'Hide changes for aud-update' }));
		expect(screen.queryByRole('region', { name: 'Changes for aud-update' })).toBeNull();
	});
});

describe('AuditAdminIndex — filters', () => {
	it('reads its filters from the URL and sends each to central manager', async () => {
		route.search = { table: 'Plan', recordId: 'pln-1', action: 'UPDATE', from: '2026-12-01', to: '2026-12-20' };
		renderPage();
		await screen.findByText('Admin/Plan');
		expect(requested()).toEqual([
			'/Admin/Audit/?table=Plan&recordId=pln-1&action=UPDATE&createdAt=ge=2026-12-01&createdAt=lt=2026-12-21&limit(0,101)',
		]);
		expect((screen.getByLabelText('Record id') as HTMLInputElement).value).toBe('pln-1');
	});

	it('sends nothing it cannot filter on, though the router passes unknown params through', async () => {
		route.search = { action: 'update', sort: 'createdAt', from: 'yesterday', limit: 500 };
		renderPage();
		await screen.findByText('Admin/Plan');
		expect(requested()).toEqual(['/Admin/Audit/?limit(0,101)']);
	});

	it('puts applied filters in the URL, not in the request until the URL changes', async () => {
		renderPage();
		await screen.findByText('Admin/Plan');
		fireEvent.change(screen.getByLabelText('Staff member'), { target: { value: ' usr-staff ' } });
		fireEvent.change(screen.getByLabelText('From (UTC)'), { target: { value: '2026-12-01' } });
		expect(navigate).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
		expect(navigate).toHaveBeenCalledWith({ to: '.', search: { userId: 'usr-staff', from: '2026-12-01' } });
		expect(requested()).toHaveLength(1);
	});

	it('keeps an id the URL carried exact when another filter is applied, and tidies one typed over it', async () => {
		route.search = { recordId: ' 1e5 ' };
		renderPage();
		await screen.findByText('Admin/Plan');
		expect(requested()).toEqual(['/Admin/Audit/?recordId=%201e5%20&limit(0,101)']);
		fireEvent.change(screen.getByLabelText('Table'), { target: { value: ' Plan ' } });
		fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
		expect(navigate).toHaveBeenLastCalledWith({ to: '.', search: { table: 'Plan', recordId: ' 1e5 ' } });
		fireEvent.change(screen.getByLabelText('Record id'), { target: { value: ' pln-1 ' } });
		fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
		expect(navigate).toHaveBeenLastCalledWith({ to: '.', search: { table: 'Plan', recordId: 'pln-1' } });
	});

	it('picks an action', async () => {
		renderPage();
		await screen.findByText('Admin/Plan');
		fireEvent.keyDown(screen.getByLabelText('Action'), { key: 'ArrowDown' });
		await act(() => null);
		fireEvent.click(screen.getByRole('option', { name: 'DELETE' }));
		await act(() => null);
		fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
		expect(navigate).toHaveBeenCalledWith({ to: '.', search: { action: 'DELETE' } });
	});

	it('refuses an e-mail address, which would land in the page URL', async () => {
		renderPage();
		await screen.findByText('Admin/Plan');
		fireEvent.change(screen.getByLabelText('Staff member'), { target: { value: 'someone@example.com' } });
		fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
		expect(screen.getByRole('alert').textContent).toBe('Filter by ids, not e-mail addresses.');
		expect(navigate).not.toHaveBeenCalled();
	});

	it('refuses a range that ends before it starts', async () => {
		renderPage();
		await screen.findByText('Admin/Plan');
		fireEvent.change(screen.getByLabelText('From (UTC)'), { target: { value: '2026-12-10' } });
		fireEvent.change(screen.getByLabelText('To (UTC, included)'), { target: { value: '2026-12-01' } });
		fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
		expect(screen.getByRole('alert').textContent).toBe('The first day is after the last.');
		expect(navigate).not.toHaveBeenCalled();
	});

	it.each(['From (UTC)', 'To (UTC, included)'])(
		'refuses a day past 9999 in %s rather than dropping it',
		async (label) => {
			renderPage();
			await screen.findByText('Admin/Plan');
			fireEvent.change(screen.getByLabelText(label), { target: { value: '20266-12-01' } });
			const form = screen.getByRole('form', { name: 'Filters' }) as HTMLFormElement;
			// The browser's own check stops Apply first; the page's check covers a submit that skips it.
			expect(form.checkValidity()).toBe(false);
			fireEvent.submit(form);
			expect(screen.getByRole('alert').textContent).toBe('Pick days up to 9999-12-31.');
			expect(navigate).not.toHaveBeenCalled();
		},
	);

	it('clears every filter', async () => {
		route.search = { table: 'Plan' };
		renderPage();
		await screen.findByText('Admin/Plan');
		fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
		expect(navigate).toHaveBeenCalledWith({ to: '.', search: {} });
	});

	it('clears what was typed and its alert on a page with no filters applied', async () => {
		renderPage();
		await screen.findByText('Admin/Plan');
		fireEvent.change(screen.getByLabelText('Staff member'), { target: { value: 'someone@example.com' } });
		fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
		expect(screen.getByRole('alert')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
		expect((screen.getByLabelText('Staff member') as HTMLInputElement).value).toBe('');
		expect(screen.queryByRole('alert')).toBeNull();
	});

	it('shows filters that arrive by a link while the page is open', async () => {
		const { rerender } = renderPage();
		await screen.findByText('Admin/Plan');
		route.search = { recordId: 'usr-target' };
		rerender();
		expect((screen.getByLabelText('Record id') as HTMLInputElement).value).toBe('usr-target');
		await waitFor(() => expect(requested().at(-1)).toBe('/Admin/Audit/?recordId=usr-target&limit(0,101)'));
	});
});

describe('AuditAdminIndex — paging', () => {
	const page = (start: number, length: number) =>
		Array.from({ length }, (_, n) => ({ ...ENTRIES[0], id: `aud-${start + n}` }));

	it('pages older and newer by the endpoint limits, and starts over when the filters change', async () => {
		answer = async () => {
			const url = requested().at(-1)!;
			return { data: url.includes('limit(0,101)') ? page(0, 101) : page(100, 3) };
		};
		const { rerender } = renderPage();
		expect(await screen.findByText('Entries 1–100')).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Show changes for aud-100' })).toBeNull();
		expect((screen.getByRole('button', { name: 'Newer' }) as HTMLButtonElement).disabled).toBe(true);

		fireEvent.click(screen.getByRole('button', { name: 'Older' }));
		expect(await screen.findByText('Entries 101–103')).toBeTruthy();
		expect(requested().at(-1)).toBe('/Admin/Audit/?limit(100,201)');
		expect((screen.getByRole('button', { name: 'Older' }) as HTMLButtonElement).disabled).toBe(true);

		route.search = { table: 'Plan' };
		rerender();
		await waitFor(() => expect(requested().at(-1)).toBe('/Admin/Audit/?table=Plan&limit(0,101)'));
		expect(await screen.findByText('Entries 1–100')).toBeTruthy();
	});

	it('never pairs a fresh first page with an older page cached by an earlier visit', async () => {
		answer = async () => {
			const url = requested().at(-1)!;
			return { data: url.includes('limit(0,101)') ? page(0, 101) : page(100, 3) };
		};
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		const tree = () => (
			<QueryClientProvider client={client}>
				<AuditAdminIndex />
			</QueryClientProvider>
		);
		const pageOlder = async () => {
			expect(await screen.findByText('Entries 1–100')).toBeTruthy();
			fireEvent.click(screen.getByRole('button', { name: 'Older' }));
			expect(await screen.findByText('Entries 101–103')).toBeTruthy();
		};
		const firstVisit = render(tree());
		await pageOlder();
		firstVisit.unmount();
		await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
		render(tree());
		await pageOlder();
		expect(requested()).toEqual([
			'/Admin/Audit/?limit(0,101)',
			'/Admin/Audit/?limit(100,201)',
			'/Admin/Audit/?limit(0,101)',
			'/Admin/Audit/?limit(100,201)',
		]);
	});

	it('keeps the pages it read for as long as it is open, then drops them', async () => {
		answer = async () => {
			const url = requested().at(-1)!;
			return { data: url.includes('limit(0,101)') ? page(0, 101) : page(100, 101) };
		};
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		const view = render(
			<QueryClientProvider client={client}>
				<AuditAdminIndex />
			</QueryClientProvider>,
		);
		expect(await screen.findByText('Entries 1–100')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Older' }));
		expect(await screen.findByText('Entries 101–200')).toBeTruthy();
		await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
		fireEvent.click(screen.getByRole('button', { name: 'Newer' }));
		expect(await screen.findByText('Entries 1–100')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Older' }));
		expect(await screen.findByText('Entries 101–200')).toBeTruthy();
		expect(requested()).toHaveLength(2);
		view.unmount();
		await waitFor(() => expect(client.getQueryCache().getAll()).toEqual([]));
	});

	it('says so when an older page fails, holds the pages already read, and asks for that one again', async () => {
		let fail = true;
		answer = async () => {
			if (requested().at(-1)!.includes('limit(0,101)')) { return { data: page(0, 101) }; }
			if (fail) { throw new Error('older page failed'); }
			return { data: page(100, 3) };
		};
		renderPage();
		expect(await screen.findByText('Entries 1–100')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Older' }));
		expect(await screen.findByText(/older page failed/)).toBeTruthy();
		act(() => {
			focusManager.setFocused(false);
			focusManager.setFocused(true);
		});
		focusManager.setFocused(undefined);
		fireEvent.click(screen.getByRole('button', { name: 'Newer' }));
		expect(await screen.findByText('Entries 1–100')).toBeTruthy();
		expect(screen.queryByText(/older page failed/)).toBeNull();
		expect(requested()).toHaveLength(2);
		fail = false;
		fireEvent.click(screen.getByRole('button', { name: 'Older' }));
		expect(screen.getByText('Loading the audit history…')).toBeTruthy();
		expect(await screen.findByText('Entries 101–103')).toBeTruthy();
		expect(requested()).toEqual([
			'/Admin/Audit/?limit(0,101)',
			'/Admin/Audit/?limit(100,201)',
			'/Admin/Audit/?limit(100,201)',
		]);
	});

	it('reads afresh when the filters return to an earlier choice, and drops the pages it left', async () => {
		answer = async () => ({
			data: requested().length === 3 ? [{ ...ENTRIES[0], id: 'aud-new' }, ...ENTRIES] : ENTRIES,
		});
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		const tree = () => (
			<QueryClientProvider client={client}>
				<AuditAdminIndex />
			</QueryClientProvider>
		);
		const view = render(tree());
		await screen.findByText('Admin/Plan');
		route.search = { table: 'Plan' };
		view.rerender(tree());
		await waitFor(() => expect(requested()).toHaveLength(2));
		await screen.findByText('Admin/Plan');
		route.search = {};
		view.rerender(tree());
		expect(await screen.findByRole('button', { name: 'Show changes for aud-new' })).toBeTruthy();
		expect(requested()).toEqual([
			'/Admin/Audit/?limit(0,101)',
			'/Admin/Audit/?table=Plan&limit(0,101)',
			'/Admin/Audit/?limit(0,101)',
		]);
		await waitFor(() => expect(client.getQueryCache().getAll()).toHaveLength(1));
	});

	it('holds an open page still when the window regains focus, and reads afresh when reopened', async () => {
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		const other = vi.fn(async () => 'other');
		// Proves a focus refetch fires in this setup at all.
		function Other() {
			useQuery({ queryKey: ['other'], queryFn: other });
			return null;
		}
		const tree = () => (
			<QueryClientProvider client={client}>
				<Other />
				<AuditAdminIndex />
			</QueryClientProvider>
		);
		const view = render(tree());
		await screen.findByText('Admin/Plan');
		await waitFor(() => expect(other).toHaveBeenCalledTimes(1));
		act(() => {
			focusManager.setFocused(false);
			focusManager.setFocused(true);
		});
		await waitFor(() => expect(other).toHaveBeenCalledTimes(2));
		expect(requested()).toHaveLength(1);
		focusManager.setFocused(undefined);

		view.unmount();
		await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
		render(tree());
		await waitFor(() => expect(requested()).toHaveLength(2));
	});
});
