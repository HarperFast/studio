/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AxiosError, AxiosHeaders } from 'axios';
import { ReactNode } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { get, put, del } = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), del: vi.fn() }));
vi.mock('@/config/apiClient', () => ({ apiClient: { get, put, delete: del, post: vi.fn() } }));
const params = vi.hoisted(() => ({ organizationId: 'org-1', clusterId: 'clu-1' }));
vi.mock('@tanstack/react-router', () => ({ useParams: () => params }));
const permissions = vi.hoisted(() => ({ update: true }));
vi.mock('@/hooks/usePermissions', () => ({ useOrganizationClusterPermissions: () => permissions }));
vi.mock('@/features/cluster/components/ClusterContentWithSubNavMenu', () => ({
	ClusterContentWithSubNavMenu: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { AlertsPage } from './AlertsPage';
import type { ClusterAlertPolicyView } from './clusterAlertPolicy';

beforeAll(() => {
	Object.assign(Element.prototype, {
		hasPointerCapture: () => false,
		setPointerCapture: () => {},
		releasePointerCapture: () => {},
		scrollIntoView: () => {},
	});
	window.PointerEvent = class extends MouseEvent {} as typeof PointerEvent;
});

const DEFAULTS: ClusterAlertPolicyView = {
	clusterId: 'clu-1',
	organizationId: 'org-1',
	holdMinutes: 5,
	application: { warning: 'warning', error: 'critical' },
	healthChecks: { warning: 'warning', error: 'critical' },
	drained: 'critical',
	isDefault: true,
	updatedBy: null,
	updatedAt: null,
};
const customized = (changes: Partial<ClusterAlertPolicyView>, updatedAt = '2026-12-14T00:00:00Z') => ({
	...DEFAULTS,
	isDefault: false,
	updatedAt,
	...changes,
});
const POLICY_KEY = ['clusterAlertPolicy', 'clu-1'];
const refused = (status: number, message: string) =>
	new AxiosError(message, AxiosError.ERR_BAD_REQUEST, undefined, undefined, {
		status,
		statusText: message,
		data: { message },
		headers: {},
		config: { headers: new AxiosHeaders() },
	});

let cluster: object;
let policyRead: () => Promise<{ data: ClusterAlertPolicyView }>;

function renderPage() {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
	render(
		<QueryClientProvider client={client}>
			<AlertsPage />
		</QueryClientProvider>,
	);
	return client;
}

const holdInput = () => screen.getByLabelText('Hold time, in minutes') as HTMLInputElement;
const saveButton = () => screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
const select = (name: string) => screen.getByRole('combobox', { name });

let consoleError: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
	consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
	permissions.update = true;
	cluster = { id: 'clu-1', organizationId: 'org-1', status: 'RUNNING', instances: [], plans: [{ planId: 'pro' }] };
	policyRead = async () => ({ data: DEFAULTS });
	get.mockImplementation((path: string) =>
		path.startsWith('/ClusterAlertPolicy/') ? policyRead() : Promise.resolve({ data: cluster })
	);
});
afterEach(() => {
	cleanup();
	consoleError.mockRestore();
	vi.resetAllMocks();
});

describe('AlertsPage', () => {
	it("reads the cluster's policy and shows the defaults it pages on", async () => {
		renderPage();
		expect(await screen.findByText('Defaults')).toBeTruthy();
		expect(get).toHaveBeenCalledWith('/ClusterAlertPolicy/clu-1');
		expect(holdInput().value).toBe('5');
		expect(select("Your applications' statuses: error").textContent).toContain('Critical alert');
		expect(screen.queryByRole('button', { name: 'Use the defaults' })).toBeNull();
		expect(saveButton().disabled).toBe(true);
	});

	it('saves the whole policy, and only once something changed and the hold is valid', async () => {
		put.mockResolvedValue({ data: customized({ holdMinutes: 10 }) });
		renderPage();
		await screen.findByText('Defaults');
		fireEvent.change(holdInput(), { target: { value: '61' } });
		expect(saveButton().disabled).toBe(true);
		expect(screen.getByText(/whole number of minutes from 1 to 60/)).toBeTruthy();
		fireEvent.change(holdInput(), { target: { value: '10' } });
		expect(saveButton().disabled).toBe(false);
		fireEvent.click(saveButton());
		await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
		expect(put).toHaveBeenCalledWith('/ClusterAlertPolicy/clu-1', {
			holdMinutes: 10,
			application: { warning: 'warning', error: 'critical' },
			healthChecks: { warning: 'warning', error: 'critical' },
			drained: 'critical',
		});
		expect(await screen.findByText('Customized')).toBeTruthy();
		expect(holdInput().value).toBe('10');
		expect(saveButton().disabled).toBe(true);
	});

	it('keeps the saved policy when a read sent before the save answers after it', async () => {
		put.mockResolvedValue({ data: customized({ holdMinutes: 10 }) });
		const client = renderPage();
		await screen.findByText('Defaults');
		let answerOldRead: ((value: { data: ClusterAlertPolicyView }) => void) | undefined;
		policyRead = () => new Promise((resolve) => (answerOldRead = resolve));
		void client.refetchQueries({ queryKey: POLICY_KEY });
		await waitFor(() => expect(answerOldRead).toBeTypeOf('function'));
		fireEvent.change(holdInput(), { target: { value: '10' } });
		fireEvent.click(saveButton());
		expect(await screen.findByText('Customized')).toBeTruthy();
		await act(async () => answerOldRead?.({ data: DEFAULTS }));
		await waitFor(() => expect(client.getQueryState(POLICY_KEY)?.fetchStatus).toBe('idle'));
		await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
		expect(client.getQueryData<ClusterAlertPolicyView>(POLICY_KEY)?.holdMinutes).toBe(10);
		expect(screen.getByText('Customized')).toBeTruthy();
		expect(holdInput().value).toBe('10');
	});

	it("follows a teammate's save, but keeps unsaved edits and says it was changed", async () => {
		const client = renderPage();
		await screen.findByText('Defaults');
		act(() => client.setQueryData(POLICY_KEY, customized({ drained: 'off' }, 'T1')));
		await waitFor(() => expect(select('Every instance taken out of rotation').textContent).toContain('Nothing'));
		expect(screen.queryByText('Someone else changed these settings')).toBeNull();

		fireEvent.change(holdInput(), { target: { value: '12' } });
		act(() => client.setQueryData(POLICY_KEY, customized({ drained: 'warning' }, 'T2')));
		expect(await screen.findByText('Someone else changed these settings')).toBeTruthy();
		expect(holdInput().value).toBe('12');
		fireEvent.click(screen.getByRole('button', { name: 'Show their settings' }));
		expect(holdInput().value).toBe('5');
		expect(select('Every instance taken out of rotation').textContent).toContain('Warning alert');
	});

	it('shows a refused save on the card', async () => {
		put.mockRejectedValue(new Error('You can view this cluster but not change its alert settings'));
		renderPage();
		await screen.findByText('Defaults');
		fireEvent.change(holdInput(), { target: { value: '10' } });
		fireEvent.click(saveButton());
		expect(await screen.findByText(/not change its alert settings/)).toBeTruthy();
	});

	it('puts a customized cluster back on the defaults', async () => {
		policyRead = async () => ({ data: customized({ drained: 'off' }) });
		del.mockResolvedValue({ data: DEFAULTS });
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: 'Use the defaults' }));
		await waitFor(() => expect(del).toHaveBeenCalledWith('/ClusterAlertPolicy/clu-1'));
		expect(await screen.findByText('Defaults')).toBeTruthy();
		expect(select('Every instance taken out of rotation').textContent).toContain('Critical alert');
	});

	it('shows a viewer what pages without letting them change it', async () => {
		permissions.update = false;
		renderPage();
		await screen.findByText('Defaults');
		expect(holdInput().disabled).toBe(true);
		expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
		expect(screen.getByText(/Only someone who can update this cluster/)).toBeTruthy();
	});

	it('reads no policy for a self-hosted cluster, opened by its address', async () => {
		cluster = { ...cluster, plans: [{ planId: 'self-hosted' }] };
		renderPage();
		expect(await screen.findByText('Not available for self-hosted clusters')).toBeTruthy();
		expect(get).not.toHaveBeenCalledWith('/ClusterAlertPolicy/clu-1');
	});

	it('says so at once when the policy cannot be read, without asking again', async () => {
		const notFound = refused(404, 'Cluster not found');
		policyRead = () => Promise.reject(notFound);
		// The page's own retry rule, not the test client's `retry: false`.
		const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
		render(
			<QueryClientProvider client={client}>
				<AlertsPage />
			</QueryClientProvider>,
		);
		expect(await screen.findByText("The alert settings couldn't be loaded")).toBeTruthy();
		expect(get.mock.calls.filter(([path]) => path === '/ClusterAlertPolicy/clu-1')).toHaveLength(1);
	});

	it("keeps an edit undone back to the old value while a teammate's save waits", async () => {
		const client = renderPage();
		await screen.findByText('Defaults');
		fireEvent.change(holdInput(), { target: { value: '50' } });
		act(() => client.setQueryData(POLICY_KEY, customized({ drained: 'off' }, 'T1')));
		expect(await screen.findByText('Someone else changed these settings')).toBeTruthy();
		fireEvent.change(holdInput(), { target: { value: '5' } });
		expect(holdInput().value).toBe('5');
		expect(select('Every instance taken out of rotation').textContent).toContain('Critical alert');
		expect(screen.getByText('Someone else changed these settings')).toBeTruthy();
		act(() => client.setQueryData(POLICY_KEY, customized({ drained: 'warning' }, 'T2')));
		await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
		expect(select('Every instance taken out of rotation').textContent).toContain('Critical alert');
		expect(screen.getByText('Someone else changed these settings')).toBeTruthy();
	});

	it('keeps typed text that reads as the saved hold when a teammate saves', async () => {
		const client = renderPage();
		await screen.findByText('Defaults');
		fireEvent.change(holdInput(), { target: { value: '05' } });
		act(() => client.setQueryData(POLICY_KEY, customized({ holdMinutes: 9 }, 'T1')));
		expect(await screen.findByText('Someone else changed these settings')).toBeTruthy();
		expect(holdInput().value).toBe('05');
	});

	it('sends a save only once the one before it answered, so an older answer cannot land last', async () => {
		let answerFirst: ((value: { data: ClusterAlertPolicyView }) => void) | undefined;
		put.mockImplementationOnce(() => new Promise((resolve) => (answerFirst = resolve)));
		const client = renderPage();
		await screen.findByText('Defaults');
		fireEvent.change(holdInput(), { target: { value: '10' } });
		fireEvent.click(saveButton());
		await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
		cleanup();
		render(
			<QueryClientProvider client={client}>
				<AlertsPage />
			</QueryClientProvider>,
		);
		await screen.findByText('Defaults');
		fireEvent.change(holdInput(), { target: { value: '20' } });
		fireEvent.click(saveButton());
		await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
		expect(put).toHaveBeenCalledTimes(1);
		let answerSecond: ((value: { data: ClusterAlertPolicyView }) => void) | undefined;
		put.mockImplementationOnce(() => new Promise((resolve) => (answerSecond = resolve)));
		await act(async () => answerFirst?.({ data: customized({ holdMinutes: 10 }, 'T1') }));
		await waitFor(() => expect(put).toHaveBeenCalledTimes(2));
		expect(screen.queryByText('Someone else changed these settings')).toBeNull();
		await act(async () => answerSecond?.({ data: customized({ holdMinutes: 20 }, 'T2') }));
		await waitFor(() => expect(client.getQueryData<ClusterAlertPolicyView>(POLICY_KEY)?.holdMinutes).toBe(20));
		expect(holdInput().value).toBe('20');
	});

	it('follows a change to the defaults, which carries no updatedAt', async () => {
		const client = renderPage();
		await screen.findByText('Defaults');
		act(() => client.setQueryData(POLICY_KEY, { ...DEFAULTS, holdMinutes: 7 }));
		await waitFor(() => expect(holdInput().value).toBe('7'));
		expect(saveButton().disabled).toBe(true);
	});

	it('says so when a refresh fails, and keeps the form it has', async () => {
		const client = renderPage();
		await screen.findByText('Defaults');
		// A refusal is not asked again, so the test need not wait out the read's retries.
		policyRead = () => Promise.reject(refused(403, 'You can no longer view this cluster'));
		await act(async () => {
			await client.refetchQueries({ queryKey: POLICY_KEY }).catch(() => {});
		});
		expect(await screen.findByText("The alert settings couldn't be refreshed")).toBeTruthy();
		expect(holdInput().value).toBe('5');
	});

	it('says so when the cluster cannot be read, rather than loading for good', async () => {
		get.mockImplementation(() => Promise.reject(new Error('Cluster not found')));
		renderPage();
		expect(await screen.findByText("The alert settings couldn't be loaded")).toBeTruthy();
	});
});
