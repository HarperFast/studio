/**
 * @vitest-environment jsdom
 */
import { queryClient } from '@/react-query/queryClient';
import { centralManager, refuse } from '@/test/fakeCentralManager';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StageLinkPage } from './StageLinkPage';

const { auth } = vi.hoisted(() => ({ auth: { value: { user: null as unknown, isLoading: false } } }));

vi.mock(
	'@/config/apiClient',
	async () => ({ apiClient: (await import('@/test/fakeCentralManager')).centralManager.apiClient }),
);
vi.mock('@/hooks/useAuth', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/hooks/useAuth')>()),
	useCloudAuth: () => auth.value,
}));
vi.mock('@tanstack/react-router', () => ({
	useParams: () => ({ organizationId: 'org-a', clusterId: 'clu-stage' }),
	Link: ({ children, to, params }: { children?: ReactNode; to: string; params?: Record<string, string> }) => (
		<a href={to.replace(/\$(\w+)/g, (_match, name: string) => params?.[name] ?? '')}>{children}</a>
	),
}));
vi.mock('@/features/cluster/components/ClusterContentWithSubNavMenu', () => ({
	ClusterContentWithSubNavMenu: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));

const asRole = (role: string) => ({
	user: { id: 'usr-1', fabricRole: 'least_privileged', roles: { 'org-a': { organizationName: 'Acme', role } } },
	isLoading: false,
});
const production = { id: 'clu-prod', name: 'Production', organizationId: 'org-b', organizationName: 'Acme Labs' };
const ownProduction = { id: 'clu-live', name: 'Live', organizationId: 'org-a', organizationName: 'Acme' };
let links: { production: typeof production | null; stage: typeof production | null } = {
	production: null,
	stage: null,
};

function renderPage() {
	return render(
		<QueryClientProvider client={queryClient}>
			<StageLinkPage />
		</QueryClientProvider>,
	);
}

const select = () => screen.getByLabelText('Production cluster this cluster upgrades before') as HTMLSelectElement;

beforeEach(() => {
	queryClient.clear();
	centralManager.reset();
	auth.value = asRole('admin');
	links = { production: null, stage: null };
	centralManager.on('get', '/UpgradeSchedule/', () => ({ organizationId: 'org-a', track: 'standard', upcoming: [] }));
	centralManager.on('get', '/Cluster/clu-stage', () => ({ id: 'clu-stage', name: 'Staging', organizationId: 'org-a' }));
	centralManager.on('get', '/Cluster/clu-stage/linkedClusters', () => links);
	centralManager.on('get', '/Cluster/clu-stage/linkableClusters', () => [
		{ id: 'clu-other', name: 'Other', organizationId: 'org-a', organizationName: 'Acme', available: false },
		{ ...production, available: true },
	]);
});
afterEach(() => cleanup());

describe('StageLinkPage', () => {
	it('links the cluster to a production cluster in a linked organization, and reads the link again', async () => {
		const bodies: unknown[] = [];
		centralManager.on('put', '/Cluster/clu-stage', ({ body }) => {
			bodies.push(body);
			links = { production, stage: null };
			return { id: 'clu-stage', upgradeBeforeClusterId: 'clu-prod' };
		});
		renderPage();

		expect(await screen.findByText("Staging isn't a stage cluster.")).toBeTruthy();
		await screen.findByRole('option', { name: 'Production' });
		expect(
			(screen.getByRole('option', { name: 'Other (already a stage cluster or has one)' }) as HTMLOptionElement)
				.disabled,
		).toBe(true);
		fireEvent.change(select(), { target: { value: 'clu-prod' } });
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		const dialog = await screen.findByRole('alertdialog', { name: 'Set the stage link?' });
		expect(dialog.textContent).toContain('Staging will take each automatic upgrade first, and Production in Acme Labs');
		expect(bodies).toEqual([]);
		fireEvent.click(within(dialog).getByRole('button', { name: 'Save the stage link' }));

		const current = await screen.findByRole('region', { name: 'Current stage link' });
		await waitFor(() => expect(current.textContent).toBe('Staging upgrades before Production in Acme Labs.'));
		expect(bodies).toEqual([{ upgradeBeforeClusterId: 'clu-prod' }]);
		// Not a member of the linked organization: its cluster is named, not linked.
		expect(within(current).queryByRole('link')).toBeNull();
	});

	it('clears the link with null', async () => {
		links = { production, stage: null };
		const bodies: unknown[] = [];
		centralManager.on('put', '/Cluster/clu-stage', ({ body }) => {
			bodies.push(body);
			links = { production: null, stage: null };
			return { id: 'clu-stage' };
		});
		renderPage();

		fireEvent.click(await screen.findByRole('button', { name: 'Clear the stage link' }));
		const dialog = await screen.findByRole('alertdialog', { name: 'Clear the stage link?' });
		expect(dialog.textContent).toContain('Staging stops upgrading before Production');
		expect(bodies).toEqual([]);
		fireEvent.click(within(dialog).getByRole('button', { name: 'Clear the stage link' }));

		expect(await screen.findByText("Staging isn't a stage cluster.")).toBeTruthy();
		expect(bodies).toEqual([{ upgradeBeforeClusterId: null }]);
	});

	it('keeps "Saved." on screen once the new link reads back, and moves focus to it', async () => {
		centralManager.on('put', '/Cluster/clu-stage', ({ body }) => {
			const { upgradeBeforeClusterId } = body as { upgradeBeforeClusterId: string | null };
			links = { production: upgradeBeforeClusterId ? production : null, stage: null };
			return { id: 'clu-stage' };
		});
		renderPage();
		await screen.findByRole('option', { name: 'Production' });
		fireEvent.change(select(), { target: { value: 'clu-prod' } });
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		fireEvent.click(await screen.findByRole('button', { name: 'Save the stage link' }));

		const current = await screen.findByRole('region', { name: 'Current stage link' });
		await waitFor(() => expect(current.textContent).toBe('Staging upgrades before Production in Acme Labs.'));
		expect(screen.getByRole('status').textContent).toBe('Saved.');
		await waitFor(() => expect(document.activeElement?.textContent).toBe('Saved.'));
		expect(select().value).toBe('clu-prod');

		fireEvent.click(screen.getByRole('button', { name: 'Clear the stage link' }));
		fireEvent.click(
			within(await screen.findByRole('alertdialog', { name: 'Clear the stage link?' })).getByRole('button', {
				name: 'Clear the stage link',
			}),
		);
		await waitFor(() => expect(current.textContent).toBe("Staging isn't a stage cluster."));
		expect(screen.getByRole('status').textContent).toBe('Saved.');
		await waitFor(() => expect(document.activeElement?.textContent).toBe('Saved.'));
		expect(select().value).toBe('');
	});

	it('keeps the outcome of a change on screen when the read after it fails', async () => {
		queryClient.setQueryDefaults(['cluster-links'], { retry: false });
		centralManager.on('put', '/Cluster/clu-stage', () => {
			centralManager.on('get', '/Cluster/clu-stage/linkedClusters', () => refuse(502, 'Bad gateway'));
			return { id: 'clu-stage' };
		});
		renderPage();
		await screen.findByRole('option', { name: 'Production' });
		fireEvent.change(select(), { target: { value: 'clu-prod' } });
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		fireEvent.click(await screen.findByRole('button', { name: 'Save the stage link' }));

		expect(await screen.findByText(/Couldn't refresh the stage link/)).toBeTruthy();
		expect(await screen.findByText('Saved.')).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
		await waitFor(() => expect(document.activeElement?.textContent).toBe('Saved.'));
	});

	it('withdraws a confirmation when the link it asked about changes meanwhile', async () => {
		links = { production, stage: null };
		const bodies: unknown[] = [];
		centralManager.on('put', '/Cluster/clu-stage', ({ body }) => {
			bodies.push(body);
			return { id: 'clu-stage' };
		});
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: 'Clear the stage link' }));
		await screen.findByRole('alertdialog', { name: 'Clear the stage link?' });

		// Another admin links the cluster elsewhere, and a refresh reads it.
		links = { production: ownProduction, stage: null };
		await act(async () => {
			await queryClient.refetchQueries({ queryKey: ['cluster-links'] });
		});

		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		expect(bodies).toEqual([]);
	});

	it('leaves focus where the reader moved it while a save ran', async () => {
		links = { production: ownProduction, stage: null };
		let answer: (value: unknown) => void = () => {};
		centralManager.on('put', '/Cluster/clu-stage', () => new Promise((resolve) => (answer = resolve)));
		renderPage();
		await screen.findByRole('option', { name: 'Production' });
		fireEvent.change(select(), { target: { value: 'clu-prod' } });
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		fireEvent.click(await screen.findByRole('button', { name: 'Save the stage link' }));
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		await new Promise((resolve) => setTimeout(resolve, 20));
		const live = screen.getByRole('link', { name: 'Live' });
		live.focus();

		answer(refuse(409, 'Cluster clu-prod already has a stage cluster'));

		expect(await screen.findByText('Cluster clu-prod already has a stage cluster')).toBeTruthy();
		await new Promise((resolve) => requestAnimationFrame(resolve));
		expect(document.activeElement).toBe(live);
	});

	it("shows central manager's refusal as it words it", async () => {
		centralManager.on('put', '/Cluster/clu-stage', () => refuse(409, 'Cluster clu-prod already has a stage cluster'));
		renderPage();

		await screen.findByRole('option', { name: 'Production' });
		fireEvent.change(select(), { target: { value: 'clu-prod' } });
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		fireEvent.click(await screen.findByRole('button', { name: 'Save the stage link' }));

		expect(await screen.findByText('Cluster clu-prod already has a stage cluster')).toBeTruthy();
	});

	it("says stage links aren't available for a self-hosted cluster opened by URL", async () => {
		centralManager.on('get', '/Cluster/clu-stage', () => ({ id: 'clu-stage', plans: [{ planId: 'self-hosted' }] }));
		renderPage();

		expect(await screen.findByText("Stage links aren't available for this cluster.")).toBeTruthy();
	});

	it('shows a member the link read-only, without asking for the candidates', async () => {
		auth.value = asRole('member');
		links = { production, stage: null };
		renderPage();

		const current = await screen.findByRole('region', { name: 'Current stage link' });
		await waitFor(() => expect(current.textContent).toBe('Staging upgrades before Production in Acme Labs.'));
		expect(screen.getByText('Setting or clearing the stage link needs permission to update this cluster.'))
			.toBeTruthy();
		expect(centralManager.requests.some((request) => request.path.endsWith('/linkableClusters'))).toBe(false);
	});

	it("says stage links aren't available while the schedule answers 404, and reads no link", async () => {
		centralManager.on('get', '/UpgradeSchedule/', () => refuse(404));
		renderPage();

		expect(await screen.findByText("Stage links aren't available for this cluster.")).toBeTruthy();
		await waitFor(() =>
			expect(centralManager.requests.some((request) => request.path.endsWith('/upgrades/'))).toBe(false)
		);
		expect(centralManager.requests.some((request) => request.path.endsWith('Clusters'))).toBe(false);
	});

	it('names the old and the new pairing before replacing a link, and links a cluster the reader can open', async () => {
		links = { production: ownProduction, stage: null };
		renderPage();

		const current = await screen.findByRole('region', { name: 'Current stage link' });
		await waitFor(() =>
			expect(within(current).getByRole('link', { name: 'Live' }).getAttribute('href')).toBe('/org-a/clu-live')
		);
		await screen.findByRole('option', { name: 'Production' });
		fireEvent.change(select(), { target: { value: 'clu-prod' } });
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		const dialog = await screen.findByRole('alertdialog', { name: 'Replace the stage link?' });
		expect(dialog.textContent).toContain('Production in Acme Labs');
		expect(dialog.textContent).toContain('It replaces the link to Live');
	});

	it('keeps two linked organizations with one name apart', async () => {
		centralManager.on('get', '/Cluster/clu-stage/linkableClusters', () => [
			{ id: 'clu-1', name: 'One', organizationId: 'org-b', organizationName: 'Acme Labs', available: true },
			{ id: 'clu-2', name: 'Two', organizationId: 'org-c', organizationName: 'Acme Labs', available: true },
		]);
		renderPage();

		await screen.findByRole('option', { name: 'One' });
		const groups = [...select().querySelectorAll('optgroup')].map((group) => group.label);
		expect(groups).toEqual(['Acme Labs (1)', 'Acme Labs (2)']);
	});

	it('says why no cluster can be chosen instead of offering an empty choice', async () => {
		centralManager.on('get', '/Cluster/clu-stage/linkableClusters', () => [
			{ id: 'clu-other', name: 'Other', organizationId: 'org-a', organizationName: 'Acme', available: false },
		]);
		renderPage();

		expect(
			await screen.findByText(/No cluster can be linked right now: each other cluster is already a stage cluster/),
		).toBeTruthy();
		expect(screen.queryByRole('combobox')).toBeNull();
	});

	it('explains that a cluster with a stage cluster of its own cannot be one', async () => {
		links = { production: null, stage: { ...ownProduction, id: 'clu-pre', name: 'Preview' } };
		renderPage();

		expect(await screen.findByText(/Staging has a stage cluster of its own, Preview, so it can't be a stage/))
			.toBeTruthy();
		expect(screen.queryByRole('combobox')).toBeNull();
	});

	it('keeps the link on screen when a refresh fails, and offers no change until it reads again', async () => {
		queryClient.setQueryDefaults(['cluster-links'], { retry: false });
		links = { production, stage: null };
		renderPage();
		const current = await screen.findByRole('region', { name: 'Current stage link' });
		await screen.findByRole('button', { name: 'Clear the stage link' });

		centralManager.on('get', '/Cluster/clu-stage/linkedClusters', () => refuse(502, 'Bad gateway'));
		await queryClient.refetchQueries({ queryKey: ['cluster-links'] });

		expect(await screen.findByText(/Couldn't refresh the stage link/)).toBeTruthy();
		expect(current.textContent).toContain('Production');
		expect(screen.queryByRole('button', { name: 'Clear the stage link' })).toBeNull();
		// Nor does it read the clusters it could link to, which nothing shows until the link reads again.
		const candidateReads = () =>
			centralManager.requests.filter((request) => request.path.endsWith('/linkableClusters')).length;
		const before = candidateReads();
		await act(async () => {
			await queryClient.invalidateQueries({ queryKey: ['cluster-linkable'] });
		});
		expect(candidateReads()).toBe(before);
	});
});
