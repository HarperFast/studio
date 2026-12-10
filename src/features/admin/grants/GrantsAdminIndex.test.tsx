/**
 * @vitest-environment jsdom
 */
import { AdminClusterGrant } from '@/integrations/api/api.patch';
import { TestProvider } from '@/lib/test/TestProvider';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GrantsAdminIndex } from './index';

let grantRows: AdminClusterGrant[] = [];
let truncated = false;
let matchedTotal: number | null | undefined;
const requestedFilters = vi.fn();
// False stands in for a central-manager that predates server-side search: it ignores the text and
// echoes nothing.
let serverSearches = true;
let failSearches = false;
let failAll = false;
// Off by default, as the rest of the file expects; a test that needs the edit button turns it on.
let canWriteGrants = false;
vi.mock('@/hooks/useAuth', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/hooks/useAuth')>()),
	useStaffPermission: () => canWriteGrants,
}));
vi.mock('./queries/getGrants', () => ({
	getGrantsQueryOptions: (filters: { source?: string; status?: string; order?: string; search?: string } = {}) => ({
		queryKey: [
			'test-grants',
			JSON.stringify(grantRows.map((g) => g.id)),
			filters.source ?? '',
			filters.status ?? '',
			filters.order ?? '',
			filters.search ?? '',
		],
		queryFn: async () => {
			requestedFilters(filters);
			if (failAll || (failSearches && filters.search)) { throw new Error('search failed'); }
			// `matched` is omitted entirely when matchedTotal is null, standing in for a
			// central-manager that predates the field.
			return {
				grants: grantRows,
				returned: grantRows.length,
				...(matchedTotal === null ? {} : { matched: matchedTotal ?? grantRows.length }),
				truncated,
				limit: 500,
				...(serverSearches ? { search: filters.search ?? null } : {}),
			};
		},
		retry: false,
	}),
}));
let orgType: string | undefined;
vi.mock('@/features/admin/regions/queries/getOrganizations', async (importOriginal) => ({
	...(await importOriginal<object>()),
	getOrganizationsQueryOptions: () => ({
		queryKey: ['test-orgs'],
		queryFn: async () => ({ organizations: [{ id: 'org-1', name: 'Acme', type: orgType }], truncated: false }),
		retry: false,
	}),
}));

afterEach(() => {
	cleanup();
	canWriteGrants = false;
	orgType = undefined;
	truncated = false;
	matchedTotal = undefined;
	serverSearches = true;
	failSearches = false;
	failAll = false;
	requestedFilters.mockClear();
});

const DAY_MS = 24 * 60 * 60 * 1000;
const daysFromNow = (days: number) => new Date(Date.now() + days * DAY_MS).toISOString();

function grant(overrides: Partial<AdminClusterGrant>): AdminClusterGrant {
	return {
		id: 'cgr-a',
		organizationId: 'org-1',
		clusterId: 'clu-a',
		source: 'trial',
		status: 'ACTIVE',
		startsAt: daysFromNow(-10),
		endsAt: daysFromNow(20),
		expiryPolicy: 'consumer-trial',
		currentStage: null,
		...overrides,
	};
}

async function mount(rows: AdminClusterGrant[]) {
	grantRows = rows;
	const result = render(
		<TestProvider>
			<GrantsAdminIndex />
		</TestProvider>,
	);
	// Two act passes: one for the router to settle, one for the queries to resolve.
	await act(() => null);
	await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
	return result;
}

describe('GrantsAdminIndex', () => {
	// The name is what a reader scans; the opaque org id would eat the column, so it moves to the
	// cell's tooltip.
	it('shows the org name, keeping the full id on hover', async () => {
		await mount([grant({})]);
		expect(screen.getByText('cgr-a')).toBeTruthy();
		const orgCell = screen.getByText('Acme');
		expect(orgCell.getAttribute('title')).toBe('org-1 (Acme)');
	});

	it('marks a calendar cadence beside the source', async () => {
		await mount([grant({ source: 'contracted', cadence: 'calendar' })]);
		expect(screen.getByText(/· calendar/)).toBeTruthy();
	});

	it('falls back to the org id when no name is known', async () => {
		await mount([grant({ organizationId: 'org-unknown' })]);
		expect(screen.getByText('org-unknown')).toBeTruthy();
	});

	// Both ids are the reader's jumping-off point from a grant into what it authorizes.
	it('links the organization and the cluster to their own pages', async () => {
		await mount([grant({})]);
		expect(screen.getByRole('link', { name: 'Acme' }).getAttribute('href')).toContain('/org-1');
		expect(screen.getByRole('link', { name: 'clu-a' }).getAttribute('href')).toContain('/org-1/clu-a');
	});

	// A renewal boundary, not a bill: a comp renews like anything else, it is just never invoiced.
	// Trials and unbound vouchers have nothing to renew and central-manager sends null for them.
	it('shows the renewal date the server computed, and nothing when there is none', async () => {
		await mount([
			grant({ id: 'cgr-paid', source: 'purchased', nextCycleAt: '2026-09-28T18:57:06.812Z' }),
			grant({ id: 'cgr-trial', source: 'trial', nextCycleAt: null }),
		]);
		// Found by its header, not a fixed index, so the column order can change without breaking this.
		const renews = [...screen.getByText('Renews').closest('tr')!.children].findIndex((th) =>
			th.textContent === 'Renews'
		);
		const renewsCell = (id: string) => screen.getByText(id).closest('tr')!.children[renews].textContent;
		expect(renewsCell('cgr-paid')).toBe('Sep 28, 2026');
		expect(renewsCell('cgr-trial')).toBe('—');
	});

	it('puts the edit button in the first column, where it cannot scroll out of sight', async () => {
		canWriteGrants = true;
		await mount([grant({ id: 'cgr-live' })]);
		const row = screen.getByText('cgr-live').closest('tr')!;
		expect(row.children[0].contains(screen.getByLabelText('Edit cgr-live'))).toBe(true);
	});

	it('marks an unbound voucher instead of linking a cluster', async () => {
		await mount([grant({ id: 'cgr-voucher', clusterId: null })]);
		expect(screen.getByText('Unbound')).toBeTruthy();
	});

	// Server-computed liveness beats stored status: an ACTIVE row past endsAt is not live until the
	// runner stamps it — the same rule every customer surface applies.
	it('flags an ACTIVE row the server says has lapsed', async () => {
		await mount([grant({ isActive: false })]);
		expect(screen.getByText('Lapsed')).toBeTruthy();
	});

	// Not live yet is not lapsed: a scheduled voucher wants no attention, and "Lapsed" invites an
	// admin to revoke or re-mint a perfectly good grant.
	it('shows a future-start grant as scheduled, not lapsed', async () => {
		await mount([grant({ isActive: false, startsAt: daysFromNow(2) })]);
		expect(screen.getByText('Scheduled')).toBeTruthy();
		expect(screen.queryByText('Lapsed')).toBeNull();
	});

	// The runner skips revoked grants and never walks an unbound voucher, so a timeline the server
	// still computes for them would name actions that will not happen.
	it('shows no next-due for a revoked grant or an unbound voucher', async () => {
		const timeline = [{ stage: 'WARNED' as const, dueAt: daysFromNow(3), applied: false }];
		await mount([
			grant({ id: 'cgr-revoked', status: 'REVOKED', timeline }),
			grant({ id: 'cgr-voucher', clusterId: null, timeline }),
		]);
		expect(screen.queryByText(/WARNED/)).toBeNull();
		for (const id of ['cgr-revoked', 'cgr-voucher']) {
			expect(screen.getByText(id).closest('tr')?.textContent).toContain('—');
		}
	});

	// Studio holds no expiry offsets, so without a server timeline the column must not guess.
	it('shows next-due only when the server sent a timeline', async () => {
		await mount([
			grant({
				id: 'cgr-timed',
				timeline: [
					{ stage: 'WARNED', dueAt: daysFromNow(-1), applied: true },
					{ stage: 'SHUTDOWN', dueAt: daysFromNow(6), applied: false },
				],
			}),
			grant({ id: 'cgr-bare', clusterId: 'clu-b' }),
		]);
		expect(screen.getByText(/SHUTDOWN/)).toBeTruthy();
		// The bare row's next-due cell is a dash, not a locally-derived date.
		const bareRow = screen.getByText('cgr-bare').closest('tr');
		expect(bareRow?.textContent).toContain('—');
	});

	// The server orders the whole filtered set before capping, so the page must render its order
	// verbatim — re-sorting here by endsAt would silently undo a next-due request.
	it('renders the server ordering rather than re-sorting', async () => {
		await mount([
			grant({ id: 'cgr-forever', clusterId: 'clu-f', endsAt: null }),
			grant({ id: 'cgr-soon', clusterId: 'clu-s', endsAt: daysFromNow(2) }),
			grant({ id: 'cgr-later', clusterId: 'clu-l', endsAt: daysFromNow(30) }),
		]);
		const ids = screen.getAllByText(/^cgr-/).map((node) => node.textContent);
		expect(ids).toEqual(['cgr-forever', 'cgr-soon', 'cgr-later']);
	});

	// The two orderings the server offers are these two columns, so the header is the control.
	it('asks the server for next-due ordering when that column header is clicked', async () => {
		await mount([grant({})]);
		expect(requestedFilters).toHaveBeenLastCalledWith({ source: undefined, status: 'ACTIVE', order: 'ends-at' });

		const { fireEvent } = await import('@testing-library/react');
		fireEvent.click(screen.getByRole('button', { name: /Next due/ }));
		await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
		expect(requestedFilters).toHaveBeenLastCalledWith({ source: undefined, status: 'ACTIVE', order: 'next-due' });
	});

	it('counts what the server returned', async () => {
		await mount([grant({}), grant({ id: 'cgr-b', clusterId: 'clu-b' })]);
		expect(screen.getByText('2 grants')).toBeTruthy();
	});

	it('singularises a lone result', async () => {
		await mount([grant({})]);
		expect(screen.getByText('1 grant')).toBeTruthy();
	});

	// Against an older server free text narrows client-side, so the count has to say both numbers
	// or it looks like the server returned fewer rows than it did.
	it('shows both numbers when the text filter narrows the server result', async () => {
		serverSearches = false;
		await mount([
			grant({ id: 'cgr-one', reason: 'conference comp' }),
			grant({ id: 'cgr-two', clusterId: 'clu-t' }),
		]);
		const { fireEvent } = await import('@testing-library/react');
		fireEvent.change(screen.getByLabelText('Filter grants'), { target: { value: 'conference' } });
		await act(() => null);
		expect(screen.getByText('1 of 2 grants')).toBeTruthy();
	});

	it('marks which column the server ordered by', async () => {
		await mount([grant({})]);
		expect(screen.getByRole('button', { name: /Ends/ }).getAttribute('aria-pressed')).toBe('true');
		expect(screen.getByRole('button', { name: /Next due/ }).getAttribute('aria-pressed')).toBe('false');
	});

	// Settled grants are permanent history and grow without bound; live ones are what anyone acts on.
	it('opens on live grants rather than the whole history', async () => {
		await mount([grant({})]);
		expect(requestedFilters).toHaveBeenLastCalledWith({ source: undefined, status: 'ACTIVE', order: 'ends-at' });
	});

	// central-manager orders the whole filtered set before capping, so the notice can name the
	// shortfall exactly rather than gesturing at it.
	it('names how many matched when the server capped the result', async () => {
		truncated = true;
		matchedTotal = 3412;
		await mount([grant({})]);
		expect(screen.getByRole('alert').textContent).toContain('of 3412 matching grants');
		// The page can be sorted other ways, so the notice doesn't say which grants these are.
		expect(screen.getByRole('alert').textContent).not.toContain('soonest-ending');
	});

	// An older central-manager omits `matched`; the notice must still be true without it.
	it('falls back to a true statement when the server sends no match count', async () => {
		truncated = true;
		matchedTotal = null;
		await mount([grant({})]);
		const notice = screen.getByRole('alert').textContent ?? '';
		expect(notice).toContain('This list is incomplete');
		expect(notice).not.toContain('matching grants');
	});

	// "No grants match" reads as "no such grant exists" when the row simply fell past the cap.
	it('says a match may exist past the limit when the result was truncated', async () => {
		serverSearches = false;
		truncated = true;
		await mount([grant({ id: 'cgr-one' })]);
		const { fireEvent } = await import('@testing-library/react');
		fireEvent.change(screen.getByLabelText('Filter grants'), { target: { value: 'nothing-matches-this' } });
		await act(() => null);
		expect(screen.getByText(/may exist past the server/)).toBeTruthy();
	});

	// A silently-capped list reads as "nothing else is due" — the worst lie a billing view can tell.
	it('says so when the server truncated the result', async () => {
		truncated = true;
		await mount([grant({})]);
		expect(screen.getByRole('alert').textContent).toContain('This list is incomplete');
		expect(screen.getByRole('alert').textContent).not.toContain('only searches the ones that loaded');
		// The wording must not promise an ordered prefix — the server caps before it sorts.
		expect(screen.getByRole('alert').textContent).not.toContain('the first');
	});

	it('shows no truncation warning on a complete result', async () => {
		await mount([grant({})]);
		expect(screen.queryByRole('alert')).toBeNull();
	});

	// Source/status narrow on the server; the mock captures what the query was asked for. The select
	// must actually be driven — asserting only the default call passes whether or not the filter is
	// wired (the vacuous-assertion trap in AGENTS.md).
	it('passes a picked source to the server rather than filtering locally', async () => {
		await mount([grant({})]);
		expect(requestedFilters).toHaveBeenLastCalledWith({ source: undefined, status: 'ACTIVE', order: 'ends-at' });

		const { fireEvent } = await import('@testing-library/react');
		fireEvent.keyDown(screen.getByLabelText('Filter by source'), { key: 'ArrowDown' });
		await act(() => null);
		fireEvent.click(screen.getByRole('option', { name: 'trial' }));
		await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
		expect(requestedFilters).toHaveBeenLastCalledWith({ source: 'trial', status: 'ACTIVE', order: 'ends-at' });
	});

	const typeFilter = async (text: string) => {
		fireEvent.change(screen.getByLabelText('Filter grants'), { target: { value: text } });
		await act(() => new Promise((resolve) => setTimeout(resolve, 350)));
		await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
	};

	it('sends the typed text to the server, trimmed and lowercased', async () => {
		await mount([grant({})]);
		await typeFilter('  Harper Documentation ');
		expect(requestedFilters).toHaveBeenLastCalledWith({
			source: undefined,
			status: 'ACTIVE',
			order: 'ends-at',
			search: 'harper documentation',
		});
	});

	// The server can match on something the page cannot see, such as the name of a deleted
	// organization; filtering its answer again would hide a real match.
	it('shows what the server matched without filtering it again', async () => {
		await mount([grant({ id: 'cgr-one' }), grant({ id: 'cgr-two' })]);
		await typeFilter('matched-on-the-server-only');
		expect(screen.getByText('cgr-one')).toBeTruthy();
		expect(screen.getByText('cgr-two')).toBeTruthy();
		expect(screen.getByText('2 grants')).toBeTruthy();
	});

	// The rows on screen are the previous answer until the server replies; "no grants match" would
	// be a claim about a search that has not run.
	it('says it is searching, not that nothing matches, until the server answers', async () => {
		await mount([grant({ id: 'cgr-one' })]);
		fireEvent.change(screen.getByLabelText('Filter grants'), { target: { value: 'past-the-limit' } });
		await act(() => null);
		expect(screen.getByText('Searching…')).toBeTruthy();
		expect(screen.queryByText(/No grants match/)).toBeNull();
	});

	it('keeps the filters while a search made after a failed one loads', async () => {
		await mount([grant({})]);
		const box = screen.getByLabelText('Filter grants');
		failSearches = true;
		await typeFilter('acme');
		failSearches = false;
		fireEvent.change(box, { target: { value: 'acm' } });
		await act(() => new Promise((resolve) => setTimeout(resolve, 310)));
		expect(screen.getByLabelText('Filter grants')).toBe(box);
		await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
		expect(screen.getByText('cgr-a')).toBeTruthy();
	});

	it('offers no filters when the page itself could not load', async () => {
		failAll = true;
		await mount([grant({})]);
		expect(screen.queryByLabelText('Filter grants')).toBeNull();
	});

	it('keeps the filters on the page when a search fails', async () => {
		await mount([grant({})]);
		const box = screen.getByLabelText('Filter grants');
		failSearches = true;
		await typeFilter('acme');
		expect(screen.queryByText('cgr-a')).toBeNull();
		expect(screen.getByLabelText('Filter grants')).toBe(box);
		expect(screen.getByLabelText('Filter by source')).toBeTruthy();
	});

	it('tells an older server apart and says its search covers only the loaded rows', async () => {
		serverSearches = false;
		truncated = true;
		await mount([grant({})]);
		expect(screen.getByRole('alert').textContent).toContain('only searches the ones that loaded');
	});

	it('filters by free text across id, cluster, org and reason against an older server', async () => {
		serverSearches = false;
		await mount([
			grant({ id: 'cgr-one', reason: 'conference comp' }),
			grant({ id: 'cgr-two', clusterId: 'clu-other' }),
		]);
		const search = screen.getByLabelText('Filter grants');
		await act(async () => {
			const { fireEvent } = await import('@testing-library/react');
			fireEvent.change(search, { target: { value: 'conference' } });
		});
		expect(screen.getByText('cgr-one')).toBeTruthy();
		expect(screen.queryByText('cgr-two')).toBeNull();
	});
});

describe('GrantsAdminIndex — switchover', () => {
	const contract = () => grant({ source: 'contracted', expiryPolicy: 'none', endsAt: null });
	const openEdit = async () => {
		fireEvent.click(screen.getByRole('button', { name: 'Edit cgr-a' }));
		await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
	};

	it('Replace with comp closes the edit dialog and opens the comp form on that grant, reason carried over', async () => {
		canWriteGrants = true;
		await mount([contract()]);
		await openEdit();
		fireEvent.change(screen.getByPlaceholderText(/Why these terms/), { target: { value: 'sales agreed a comp' } });
		await act(() => null);
		fireEvent.click(screen.getByRole('button', { name: 'Replace with comp' }));
		await act(() => new Promise((resolve) => setTimeout(resolve, 0)));

		expect(screen.queryByRole('heading', { name: 'Edit grant' })).toBeNull();
		expect(screen.getByRole('heading', { name: 'Replace with comp' })).toBeTruthy();
		expect(screen.getByPlaceholderText(/Why this grant exists/)).toHaveProperty('value', 'sales agreed a comp');
	});

	it('a cluster of an unrestricted organization is offered a switch to paid like any other', async () => {
		canWriteGrants = true;
		orgType = 'UNRESTRICTED';
		await mount([contract()]);
		await openEdit();
		expect(screen.getByRole('button', { name: 'Switch to paid' })).toBeTruthy();
	});
});
