/** @vitest-environment jsdom */
import { getOrganizationQueryOptions } from '@/features/organization/queries/getOrganizationQuery';
import type { Organization } from '@/integrations/api/api.patch';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DeleteOrganizationModal } from './DeleteOrganizationModal';

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@/config/apiClient', () => ({ apiClient: { get } }));
vi.mock('@tanstack/react-router', () => ({
	Link: ({ children, to, ...props }: { children: ReactNode; to: string }) => <a href={to} {...props}>{children}</a>,
}));

afterEach(() => {
	cleanup();
	get.mockReset();
	onlineManager.setOnline(true);
});

const ORG = 'org-a';
const organization = (clusters: Array<{ id: string; name: string; status?: string }>) => ({
	id: ORG,
	name: 'Acme',
	clusters,
});

function renderModal(client = new QueryClient(), onConfirm = vi.fn(), organizationId = ORG) {
	render(
		<QueryClientProvider client={client}>
			<DeleteOrganizationModal
				organizationId={organizationId}
				organizationName="Acme"
				onClose={vi.fn()}
				onConfirm={onConfirm}
				pending={false}
			/>
		</QueryClientProvider>,
	);
	return onConfirm;
}

const deleteButton = () => screen.getByRole('button', { name: 'Delete' }) as HTMLButtonElement;

describe(DeleteOrganizationModal, () => {
	it('names the clusters central manager would refuse the delete over, and refuses it here', async () => {
		get.mockResolvedValue({
			data: organization([
				{ id: 'c1', name: 'Production', status: 'RUNNING' },
				{ id: 'c2', name: 'Staging', status: 'TERMINATING' },
				{ id: 'c3', name: 'Retired', status: 'TERMINATED' },
			]),
		});
		renderModal();

		expect(await screen.findByText("Terminate this organization's clusters first")).toBeTruthy();
		const listed = screen.getAllByRole('listitem').map((item) => item.textContent);
		expect(listed).toEqual(['Production · Running', 'Staging · Terminating']);
		expect(deleteButton().disabled).toBe(true);
		expect(screen.queryByText('Warning')).toBeNull();
		expect(screen.getByRole('link', { name: "Go to this organization's clusters" }).getAttribute('href')).toBe(
			`/${ORG}`,
		);
		expect(get).toHaveBeenCalledWith(`/Organization/${ORG}`);
	});

	it('allows the delete once every cluster is terminated', async () => {
		get.mockResolvedValue({ data: organization([{ id: 'c3', name: 'Retired', status: 'TERMINATED' }]) });
		const onConfirm = renderModal();

		await vi.waitFor(() => expect(deleteButton().disabled).toBe(false));
		expect(screen.getByText('Warning')).toBeTruthy();
		fireEvent.click(deleteButton());
		expect(onConfirm).toHaveBeenCalledOnce();
	});

	it('holds the delete while it checks', () => {
		get.mockReturnValue(new Promise(() => {}));
		renderModal();

		expect(screen.getByText("Checking this organization's clusters…")).toBeTruthy();
		expect(deleteButton().disabled).toBe(true);
	});

	it('checks again rather than trusting clusters cached before it opened, however fresh', async () => {
		const client = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000 } } });
		client.setQueryData(getOrganizationQueryOptions(ORG).queryKey, organization([]) as unknown as Organization);
		let answer!: (value: unknown) => void;
		get.mockReturnValue(new Promise((resolve) => (answer = resolve)));
		renderModal(client);

		expect(screen.getByText("Checking this organization's clusters…")).toBeTruthy();
		expect(deleteButton().disabled).toBe(true);

		answer({ data: organization([{ id: 'c1', name: 'Production', status: 'PROVISIONING' }]) });
		expect(await screen.findByText('Production')).toBeTruthy();
		expect(deleteButton().disabled).toBe(true);
	});

	it('does not trust a read that was already in flight when it opened', async () => {
		const client = new QueryClient();
		let answerEarlier!: (value: unknown) => void;
		get.mockReturnValueOnce(new Promise((resolve) => (answerEarlier = resolve)));
		const earlier = client.fetchQuery(getOrganizationQueryOptions(ORG));
		let answerOwn!: (value: unknown) => void;
		get.mockReturnValueOnce(new Promise((resolve) => (answerOwn = resolve)));
		renderModal(client);

		answerEarlier({ data: organization([]) });
		await earlier;
		expect(get).toHaveBeenCalledTimes(2);
		expect(screen.getByText("Checking this organization's clusters…")).toBeTruthy();
		expect(deleteButton().disabled).toBe(true);

		answerOwn({ data: organization([{ id: 'c1', name: 'Production', status: 'RUNNING' }]) });
		expect(await screen.findByText('Production')).toBeTruthy();
		expect(deleteButton().disabled).toBe(true);
	});

	it('does not let a read that failed before it opened release the delete', async () => {
		const client = new QueryClient();
		get.mockRejectedValueOnce(new Error('Request failed with status code 500'));
		await client.fetchQuery(getOrganizationQueryOptions(ORG)).catch(() => undefined);
		await new Promise((resolve) => setTimeout(resolve, 2));
		get.mockReturnValue(new Promise(() => {}));
		renderModal(client);

		expect(screen.getByText("Checking this organization's clusters…")).toBeTruthy();
		expect(deleteButton().disabled).toBe(true);
	});

	it('leaves the delete to central manager while offline, rather than checking forever', () => {
		onlineManager.setOnline(false);
		renderModal();

		expect(get).not.toHaveBeenCalled();
		expect(screen.queryByText("Checking this organization's clusters…")).toBeNull();
		expect(deleteButton().disabled).toBe(false);
	});

	it('does not check forever for an organization id it cannot read', () => {
		renderModal(new QueryClient(), vi.fn(), 'undefined');

		expect(get).not.toHaveBeenCalled();
		expect(screen.queryByText("Checking this organization's clusters…")).toBeNull();
		expect(deleteButton().disabled).toBe(false);
	});

	it('does not show a check that is not running while another delete is pending', () => {
		render(
			<QueryClientProvider client={new QueryClient()}>
				<DeleteOrganizationModal organizationId={ORG} onClose={vi.fn()} onConfirm={vi.fn()} pending />
			</QueryClientProvider>,
		);

		expect(get).not.toHaveBeenCalled();
		expect(screen.queryByText("Checking this organization's clusters…")).toBeNull();
	});

	it('stops holding the delete on clusters it can no longer read', async () => {
		const client = new QueryClient();
		get.mockResolvedValueOnce({ data: organization([{ id: 'c2', name: 'Staging', status: 'TERMINATING' }]) });
		renderModal(client);
		expect(await screen.findByText('Staging')).toBeTruthy();
		expect(deleteButton().disabled).toBe(true);

		get.mockRejectedValueOnce(new Error('Request failed with status code 403'));
		await act(() => client.refetchQueries({ queryKey: [ORG] }));

		await vi.waitFor(() => expect(screen.queryByText('Staging')).toBeNull());
		expect(deleteButton().disabled).toBe(false);
		expect(get).toHaveBeenCalledTimes(2);
	});

	it('leaves the delete to central manager when the clusters cannot be read, while it reads again', async () => {
		const client = new QueryClient();
		get.mockRejectedValueOnce(new Error('Request failed with status code 500'));
		renderModal(client);

		await vi.waitFor(() => expect(deleteButton().disabled).toBe(false));
		expect(screen.queryByText("Checking this organization's clusters…")).toBeNull();

		get.mockReturnValue(new Promise(() => {}));
		void client.refetchQueries({ queryKey: [ORG] });
		await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(2));
		await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
		expect(screen.queryByText("Checking this organization's clusters…")).toBeNull();
		expect(deleteButton().disabled).toBe(false);
	});
});
