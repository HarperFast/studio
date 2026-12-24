/**
 * @vitest-environment jsdom
 */
import { mutationErrorHandler, queryErrorHandler } from '@/react-query/queryClient';
import { MutationCache, onlineManager, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError, AxiosHeaders } from 'axios';
import { ReactNode } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { get, patch, post, del, toastError, toastSuccess } = vi.hoisted(() => ({
	get: vi.fn(),
	patch: vi.fn(),
	post: vi.fn(),
	del: vi.fn(),
	toastError: vi.fn(),
	toastSuccess: vi.fn(),
}));
let granted = new Set<string>();

vi.mock('@/config/apiClient', () => ({ apiClient: { get, patch, post, delete: del } }));
vi.mock('@/hooks/useAuth', () => ({ useStaffPermission: (permission: string) => granted.has(permission) }));
vi.mock('@/hooks/useDebounce', () => ({ useDebounce: <T,>(value: T) => value }));
vi.mock('sonner', () => ({ toast: { error: toastError, success: toastSuccess, dismiss: vi.fn() } }));
vi.mock('@/components/ui/select', () => import('@/features/admin/testing/nativeSelectMock'));
vi.mock('@tanstack/react-router', () => ({
	Link: ({ children, to, params }: { children: ReactNode; to: string; params?: Record<string, string> }) => (
		<a href={to.replace('$organizationId', params?.organizationId ?? '')}>{children}</a>
	),
	useParams: () => ({ organizationId: 'org-1' }),
}));

import { OrganizationDetailPage } from './OrganizationDetail';

function refusal(status: number, title: string) {
	return new AxiosError(`Request failed with status code ${status}`, String(status), undefined, undefined, {
		status,
		statusText: '',
		headers: {},
		config: { headers: new AxiosHeaders() },
		data: { code: 'ClientError', title },
	});
}

const SETTINGS = {
	mode: 'dry-run',
	settings: { windowStartHourUtc: 15, windowEndHourUtc: 23 },
	refusedMode: null,
	invalidSettings: null,
};
const ORGANIZATION = { id: 'org-1', name: 'Acme', type: 'SELF_SERVICE' };
const SLOT = {
	id: 'org-1',
	week: 2,
	weekday: 2,
	startHourUtc: 16,
	offHours: false,
	assignedBy: 'system',
	assignedAt: '2026-11-20T00:00:00.000Z',
	upcoming: [
		{ month: '2026-12', noticeAt: '2026-12-02T16:00:00.000Z', stageAt: '2026-12-08T16:00:00.000Z' },
		{ month: '2027-01', skipReason: 'blackout bl-1 covers the month' },
	],
};
const LINKS = [{
	id: 'org-1:org-2',
	organizationId: 'org-2',
	organizationName: 'Acme EU',
	createdAt: '2026-11-01T00:00:00Z',
}];

const NAMES: Record<string, unknown> = {
	'org-1': {
		id: 'org-1',
		name: 'Acme',
		clusters: [{ id: 'clu-prod', name: 'acme-prod', upgradeAfterClusterId: 'clu-eu-stage' }, {
			id: 'clu-x',
			name: 'x',
		}],
	},
	'org-2': {
		id: 'org-2',
		name: 'Acme EU',
		clusters: [{ id: 'clu-eu-stage', name: 'acme-eu-stage', upgradeBeforeClusterId: 'clu-prod' }],
	},
};

let answers: Record<string, () => Promise<unknown>>;

beforeAll(() => {
	Element.prototype.hasPointerCapture ??= () => false;
	Element.prototype.setPointerCapture ??= () => undefined;
	Element.prototype.releasePointerCapture ??= () => undefined;
	Element.prototype.scrollIntoView ??= () => undefined;
});

beforeEach(() => {
	granted = new Set(['upgrade:read', 'org:read']);
	for (const mock of [get, patch, post, del, toastError, toastSuccess]) { mock.mockReset(); }
	answers = {
		'/Admin/UpgradeSettings/': async () => ({ data: SETTINGS }),
		'/Admin/Organization/org-1': async () => ({ data: ORGANIZATION }),
		'/Admin/UpgradeSchedule/org-1': async () => ({ data: SLOT }),
		'/OrganizationLink/?organizationId=org-1': async () => ({ data: LINKS }),
	};
	get.mockImplementation((url: string) => {
		if (answers[url]) { return answers[url](); }
		const named = /^\/Admin\/Organization\/\?id=([^&]+)&/.exec(url);
		if (named) { return Promise.resolve({ data: NAMES[named[1]] ? [NAMES[named[1]]] : [] }); }
		if (url.startsWith('/Admin/Organization/?')) {
			return Promise.resolve({ data: [{ id: 'org-3', name: 'Other Co' }] });
		}
		return Promise.reject(new Error(`unexpected GET ${url}`));
	});
	vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

function renderPage() {
	const queryClient = new QueryClient({
		queryCache: new QueryCache({ onError: queryErrorHandler }),
		mutationCache: new MutationCache({ onError: mutationErrorHandler }),
		defaultOptions: { queries: { retry: false } },
	});
	render(
		<QueryClientProvider client={queryClient}>
			<OrganizationDetailPage />
		</QueryClientProvider>,
	);
}

const card = async (title: string) => {
	const heading = await screen.findByText(title, { selector: '[data-slot="card-title"], [data-slot="card-title"] *' });
	return heading.closest('[data-slot="card"]') as HTMLElement;
};

describe('OrganizationDetailPage', () => {
	it('says so where central manager does not serve the routes', async () => {
		answers['/Admin/UpgradeSettings/'] = () => Promise.reject(refusal(404, 'Not found'));
		renderPage();
		expect(await screen.findByText(/Automatic upgrades aren't available on this Central Manager yet/)).toBeTruthy();
		expect(screen.queryByText('Upgrade slot')).toBeNull();
		expect(get).not.toHaveBeenCalledWith('/Admin/UpgradeSchedule/org-1', expect.anything());
	});

	it('shows the track, the slot with its next cycles, and the linked organizations', async () => {
		renderPage();
		expect(await screen.findByRole('heading', { name: 'Acme' })).toBeTruthy();
		const slot = await card('Upgrade slot');
		expect(await within(slot).findByText('2nd Tuesday of the month, 16:00 UTC')).toBeTruthy();
		expect(within(slot).getByText('blackout bl-1 covers the month')).toBeTruthy();
		expect(within(await card('Upgrade track')).getByText('standard')).toBeTruthy();
		expect(await screen.findByRole('link', { name: 'Acme EU' })).toBeTruthy();
	});

	it('offers no change without upgradePolicy:manage or org:update', async () => {
		renderPage();
		await screen.findByText('2nd Tuesday of the month, 16:00 UTC');
		expect(screen.queryByRole('button', { name: 'Change slot' })).toBeNull();
		expect(screen.queryByRole('button', { name: /Move to/ })).toBeNull();
		expect(screen.queryByRole('button', { name: 'Link an organization' })).toBeNull();
		expect((screen.getByRole('switch') as HTMLButtonElement).disabled).toBe(true);
		const links = await screen.findByRole('table', { name: 'Linked organizations' });
		expect(within(links).getAllByRole('columnheader').map((header) => header.textContent)).toEqual([
			'Organization',
			'Linked',
		]);
	});

	it('sends only the slot field that changed', async () => {
		granted.add('upgradePolicy:manage');
		patch.mockResolvedValue({ data: SLOT });
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: 'Change slot' }));
		const dialog = await screen.findByRole('dialog');
		expect((within(dialog).getByRole('button', { name: 'No changes to save' }) as HTMLButtonElement).disabled).toBe(
			true,
		);
		fireEvent.change(within(dialog).getByLabelText('Stage weekday'), { target: { value: '4' } });
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Save slot' }));
		});
		expect(patch).toHaveBeenCalledWith('/Admin/UpgradeSchedule/org-1', { weekday: 4 });
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
	});

	it('offers only the window hours, and shows a slot refused as outside the window as sent', async () => {
		granted.add('upgradePolicy:manage');
		answers['/Admin/UpgradeSchedule/org-1'] = () =>
			Promise.reject(refusal(404, 'The organization has no upgrade slot'));
		patch.mockRejectedValue(refusal(400, '"startHourUtc" must be less than or equal to 21'));
		renderPage();
		expect(await screen.findByText(/No slot yet/)).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Set slot' }));
		const dialog = await screen.findByRole('dialog');
		const hours = within(dialog).getByLabelText('Stage start (UTC)') as HTMLSelectElement;
		expect([...hours.options].map((option) => option.value)).toEqual(['15', '16', '17', '18', '19', '20', '21', '22']);
		fireEvent.change(hours, { target: { value: '22' } });
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Save slot' }));
		});
		expect(patch).toHaveBeenCalledWith('/Admin/UpgradeSchedule/org-1', { week: 1, weekday: 1, startHourUtc: 22 });
		expect(await within(dialog).findByText('"startHourUtc" must be less than or equal to 21')).toBeTruthy();
		expect(toastError).not.toHaveBeenCalled();
	});

	it('turns the off-hours option on once confirmed, naming the staffed window it leaves', async () => {
		granted.add('upgradePolicy:manage');
		patch.mockResolvedValue({ data: { ...SLOT, offHours: true } });
		renderPage();
		await screen.findByText('2nd Tuesday of the month, 16:00 UTC');
		expect(screen.getByText('The staffed window is 15:00 UTC to 23:00 UTC.')).toBeTruthy();
		fireEvent.click(screen.getByRole('switch'));
		const dialog = await screen.findByRole('alertdialog', { name: 'Let Acme upgrade outside staffed hours?' });
		expect(within(dialog).getByText(/not only 15:00 UTC to 23:00 UTC/)).toBeTruthy();
		expect(patch).not.toHaveBeenCalled();
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Allow off-hours' }));
		});
		expect(patch).toHaveBeenCalledWith('/Admin/UpgradeSchedule/org-1', { offHours: true });
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
	});

	it('sends nothing when the off-hours confirmation is cancelled', async () => {
		granted.add('upgradePolicy:manage');
		renderPage();
		await screen.findByText('2nd Tuesday of the month, 16:00 UTC');
		fireEvent.click(screen.getByRole('switch'));
		const dialog = await screen.findByRole('alertdialog');
		expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Cancel' }));
		fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		expect(patch).not.toHaveBeenCalled();
	});

	it('labels the next cycles with their horizon and names who assigned the slot', async () => {
		renderPage();
		expect(await screen.findByRole('region', { name: 'Next cycles · the next three months (2)' })).toBeTruthy();
		expect(screen.getByText('Dec 2026')).toBeTruthy();
		expect(screen.getByText('Automatic assignment')).toBeTruthy();
	});

	it('moves a slotted organization to another track with its slot, and shows a week the track refuses', async () => {
		granted.add('upgradePolicy:manage');
		patch.mockRejectedValue(refusal(400, 'The conservative track upgrades in week 4 of the month'));
		renderPage();
		await screen.findByText('2nd Tuesday of the month, 16:00 UTC');
		fireEvent.click(screen.getByRole('button', { name: 'Move to conservative' }));
		const dialog = await screen.findByRole('dialog');
		fireEvent.click(within(dialog).getByRole('radio', { name: 'Name the slot' }));
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Move to conservative' }));
		});
		expect(within(dialog).getByLabelText('Week of the month').querySelectorAll('option')).toHaveLength(1);
		expect(patch).toHaveBeenCalledWith('/Admin/UpgradeSchedule/org-1', {
			track: 'conservative',
			week: 4,
			weekday: 2,
			startHourUtc: 16,
		});
		expect(await within(dialog).findByText('The conservative track upgrades in week 4 of the month')).toBeTruthy();
		expect(toastError).not.toHaveBeenCalled();
	});

	it('lets central manager choose the slot for a move unless one is named', async () => {
		granted.add('upgradePolicy:manage');
		patch.mockResolvedValue({ data: { ...SLOT, week: 4, track: 'conservative' } });
		renderPage();
		await screen.findByText('2nd Tuesday of the month, 16:00 UTC');
		fireEvent.click(screen.getByRole('button', { name: 'Move to conservative' }));
		const dialog = await screen.findByRole('dialog');
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Move to conservative' }));
		});
		expect(patch).toHaveBeenCalledWith('/Admin/UpgradeSchedule/org-1', { track: 'conservative' });
	});

	it('changes only the track of an organization with no slot, and shows a 409 when a slot appeared', async () => {
		granted.add('upgradePolicy:manage');
		answers['/Admin/UpgradeSchedule/org-1'] = () =>
			Promise.reject(refusal(404, 'The organization has no upgrade slot'));
		patch.mockRejectedValue(
			refusal(409, 'This organization has an upgrade slot; move its track with PATCH /Admin/UpgradeSchedule/org-1'),
		);
		renderPage();
		await screen.findByText(/No slot yet/);
		fireEvent.click(screen.getByRole('button', { name: 'Move to conservative' }));
		const dialog = await screen.findByRole('dialog');
		expect(within(dialog).queryByRole('radio')).toBeNull();
		answers['/Admin/UpgradeSchedule/org-1'] = async () => ({ data: SLOT });
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Move to conservative' }));
		});
		expect(patch).toHaveBeenCalledWith('/Admin/Organization/org-1', { upgradeTrack: 'conservative' });
		await screen.findByText('2nd Tuesday of the month, 16:00 UTC');
		expect(within(dialog).getByText(/This organization has an upgrade slot/)).toBeTruthy();
	});

	it('links another organization, and shows a refusal as sent', async () => {
		granted.add('org:update');
		post.mockRejectedValue(refusal(409, 'The organizations are already linked'));
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: 'Link an organization' }));
		const dialog = await screen.findByRole('dialog');
		const picker = within(dialog).getByRole('combobox');
		fireEvent.focus(picker);
		fireEvent.click(await within(dialog).findByRole('option', { name: /Other Co/ }));
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Link' }));
		});
		expect(post).toHaveBeenCalledWith('/OrganizationLink/', { organizationIds: ['org-1', 'org-3'] });
		expect(await within(dialog).findByText('The organizations are already linked')).toBeTruthy();
	});

	it('unlinks an organization and says how many stage links went with it', async () => {
		granted.add('org:update');
		del.mockResolvedValue({ data: { id: 'org-1:org-2', stageLinksCleared: 2 } });
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: 'Unlink Acme EU' }));
		const dialog = await screen.findByRole('alertdialog', { name: 'Unlink Acme EU from Acme?' });
		const cleared = await within(dialog).findByRole('list', { name: 'Stage links cleared' });
		expect(within(cleared).getByText('acme-eu-stage')).toBeTruthy();
		expect(within(cleared).getByText('acme-prod')).toBeTruthy();
		const unlink = within(dialog).getByRole('button', { name: 'Unlink' });
		expect(unlink.className).toMatch(/bg-red-600/);
		expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Cancel' }));
		await act(async () => {
			fireEvent.click(unlink);
		});
		expect(del).toHaveBeenCalledWith('/OrganizationLink/org-1%3Aorg-2');
		await waitFor(() =>
			expect(toastSuccess).toHaveBeenCalledWith('Unlinked Acme EU', { description: '2 stage links cleared.' })
		);
	});
	it('offers a conservative organization only the weeks of its track, keeping a week it already has', async () => {
		granted.add('upgradePolicy:manage');
		answers['/Admin/Organization/org-1'] = async () => ({ data: { ...ORGANIZATION, upgradeTrack: 'conservative' } });
		renderPage();
		await screen.findByText('2nd Tuesday of the month, 16:00 UTC');
		fireEvent.click(screen.getByRole('button', { name: 'Change slot' }));
		const dialog = await screen.findByRole('dialog');
		const weeks = within(dialog).getByLabelText('Week of the month') as HTMLSelectElement;
		expect([...weeks.options].map((option) => option.value)).toEqual(['2', '4']);
	});
	it('refuses a new slot when one was assigned after the dialog opened', async () => {
		granted.add('upgradePolicy:manage');
		answers['/Admin/UpgradeSchedule/org-1'] = () =>
			Promise.reject(refusal(404, 'The organization has no upgrade slot'));
		renderPage();
		await screen.findByText(/No slot yet/);
		fireEvent.click(screen.getByRole('button', { name: 'Set slot' }));
		const dialog = await screen.findByRole('dialog');
		answers['/Admin/UpgradeSchedule/org-1'] = async () => ({ data: SLOT });
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Save slot' }));
		});
		expect(await within(dialog).findByText(/The slot changed since this editor opened/)).toBeTruthy();
		expect(patch).not.toHaveBeenCalled();
	});

	it('names the organization’s track beside its slot, from the organization record', async () => {
		answers['/Admin/Organization/org-1'] = async () => ({ data: { ...ORGANIZATION, upgradeTrack: 'conservative' } });
		renderPage();
		await screen.findByText('2nd Tuesday of the month, 16:00 UTC');
		const slot = screen.getByText('Stage upgrade time').closest('dl')!;
		expect(within(slot).getByText('Track')).toBeTruthy();
		expect(await within(slot).findByText('Conservative: week 4 only')).toBeTruthy();
	});

	it('leaves out an upcoming cycle of the wrong shape, instead of failing the slot', async () => {
		answers['/Admin/UpgradeSchedule/org-1'] = async () => ({
			data: { ...SLOT, upcoming: [SLOT.upcoming[0], null, { month: 202701 }] },
		});
		renderPage();
		expect(await screen.findByRole('region', { name: 'Next cycles · the next three months (1)' })).toBeTruthy();
	});

	it('keeps Unlink off until the stage links it clears are read, or could not be', async () => {
		granted.add('org:update');
		let answer: (value: unknown) => void = () => undefined;
		get.mockImplementation((url: string) => {
			if (answers[url]) { return answers[url](); }
			if (url.startsWith('/Admin/Organization/?id=org-2&')) {
				return new Promise((resolve) => (answer = resolve));
			}
			const named = /^\/Admin\/Organization\/\?id=([^&]+)&/.exec(url);
			if (named) { return Promise.resolve({ data: NAMES[named[1]] ? [NAMES[named[1]]] : [] }); }
			return Promise.reject(new Error(`unexpected GET ${url}`));
		});
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: 'Unlink Acme EU' }));
		const dialog = await screen.findByRole('alertdialog');
		const unlink = within(dialog).getByRole('button', { name: 'Unlink' }) as HTMLButtonElement;
		expect(await within(dialog).findByText('Reading the stage links between them…')).toBeTruthy();
		expect(unlink.disabled).toBe(true);
		await act(async () => answer({ data: [NAMES['org-2']] }));
		expect(await within(dialog).findByRole('list', { name: 'Stage links cleared' })).toBeTruthy();
		expect(unlink.disabled).toBe(false);
	});

	it('keeps Unlink off while its preview waits offline', async () => {
		granted.add('org:update');
		renderPage();
		const open = await screen.findByRole('button', { name: 'Unlink Acme EU' });
		onlineManager.setOnline(false);
		try {
			fireEvent.click(open);
			const dialog = await screen.findByRole('alertdialog');
			expect(within(dialog).getByText('Reading the stage links between them…')).toBeTruthy();
			expect((within(dialog).getByRole('button', { name: 'Unlink' }) as HTMLButtonElement).disabled).toBe(true);
		} finally {
			onlineManager.setOnline(true);
		}
	});

	it('reports an unlink answered with something else as an unknown outcome, not as done', async () => {
		granted.add('org:update');
		del.mockResolvedValue({ data: '<html></html>' });
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: 'Unlink Acme EU' }));
		const dialog = await screen.findByRole('alertdialog');
		const unlink = within(dialog).getByRole('button', { name: 'Unlink' }) as HTMLButtonElement;
		await waitFor(() => expect(unlink.disabled).toBe(false));
		await act(async () => {
			fireEvent.click(unlink);
		});
		expect(await within(dialog).findByText(/answered the unlink with something unexpected/)).toBeTruthy();
		expect(toastSuccess).not.toHaveBeenCalled();
	});
	it('refuses a week when the organization moved to another track after the editor opened', async () => {
		granted.add('upgradePolicy:manage');
		renderPage();
		await screen.findByText('2nd Tuesday of the month, 16:00 UTC');
		fireEvent.click(screen.getByRole('button', { name: 'Change slot' }));
		const dialog = await screen.findByRole('dialog');
		answers['/Admin/Organization/org-1'] = async () => ({ data: { ...ORGANIZATION, upgradeTrack: 'conservative' } });
		fireEvent.change(within(dialog).getByLabelText('Week of the month'), { target: { value: '3' } });
		await act(async () => {
			fireEvent.click(within(dialog).getByRole('button', { name: 'Save slot' }));
		});
		expect(await within(dialog).findByText(/The conservative track does not upgrade in week 3/)).toBeTruthy();
		expect(patch).not.toHaveBeenCalled();
	});

	it('says when it could not read the stage links an unlink clears', async () => {
		granted.add('org:update');
		get.mockImplementation((url: string) => {
			if (answers[url]) { return answers[url](); }
			if (url.startsWith('/Admin/Organization/?id=org-1&')) { return Promise.resolve({ data: [NAMES['org-1']] }); }
			return Promise.reject(new Error(`unexpected GET ${url}`));
		});
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: 'Unlink Acme EU' }));
		const dialog = await screen.findByRole('alertdialog');
		expect(await within(dialog).findByText(/Couldn't read the stage links between them/)).toBeTruthy();
		expect(within(dialog).queryByRole('list', { name: 'Stage links cleared' })).toBeNull();
	});
});
