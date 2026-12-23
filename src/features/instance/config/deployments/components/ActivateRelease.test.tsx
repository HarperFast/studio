/** @vitest-environment jsdom */
import { Deployment } from '@/integrations/api/instance/deployments/types';
import { SSEInconclusiveError } from '@/integrations/api/sse/errors';
import { UNANSWERED_WRITE_MESSAGE } from '@/integrations/api/unansweredWrite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
	canStage: true,
	canBranch: false,
	currentBranches: { setting: undefined as string[] | true | undefined, known: false },
	mutateAsync: vi.fn(),
	reportDeployOutcome: vi.fn(),
	reportDeployFailure: vi.fn(),
	warning: vi.fn(),
	invalidateConfiguration: vi.fn(),
	useDeployComponentMutation: vi.fn(),
}));
vi.mock('@/config/useInstanceClient', () => ({
	useInstanceClientIdParams: () => ({ entityId: 'clu-a', entityType: 'cluster', instanceClient: {} }),
}));
vi.mock('@/features/instance/applications/hooks/useSupportsDeploymentSSE', () => ({
	useStagedDeploymentsAvailable: () => state.canStage,
	useSupportsDeploymentSSE: () => false,
}));
vi.mock('@/features/instance/applications/hooks/useBranchedDatabases', () => ({
	useBranchedDatabasesReadable: () => state.canBranch,
	useApplicationBranchedDatabases: () => state.currentBranches,
	invalidateApplicationConfiguration: state.invalidateConfiguration,
}));
vi.mock('@/features/instance/applications/hooks/useComponentHealthCheck', () => ({
	useComponentHealthCheck: () => vi.fn(),
}));
vi.mock('@/features/instance/applications/hooks/useDeploymentRecordAction', () => ({
	useDeploymentRecordAction: () => () => undefined,
}));
vi.mock('@/features/instance/applications/components/DeployProgress/DeployProgress', () => ({
	DeployProgress: ({ state }: { state: { error?: string } }) => <div>{state.error ?? 'progress'}</div>,
}));
vi.mock('@/features/instance/applications/modals/reportDeployHealth', () => ({
	reportDeployOutcome: state.reportDeployOutcome,
	reportDeployFailure: state.reportDeployFailure,
}));
vi.mock('@/integrations/api/instance/applications/deployComponent', () => ({
	useDeployComponentMutation: (...args: unknown[]) => {
		state.useDeployComponentMutation(...args);
		return { mutateAsync: state.mutateAsync };
	},
}));
vi.mock('sonner', () => ({ toast: { warning: state.warning } }));

import { ActivateRelease, activationMutationKey } from './ActivateRelease';
const operationPermission = vi.hoisted(() => ({ canDeploy: true }));
vi.mock('@/hooks/useInstanceOperationPermission', () => ({
	useInstanceOperationPermission: (operation: string) =>
		operation !== 'deploy_component' || operationPermission.canDeploy,
}));

const staged = {
	deployment_id: 'a1b2c3d4-0000-4000-8000-000000000001',
	project: 'web',
	status: 'staged',
} as Deployment;

function renderButton(queryClient = new QueryClient(), routing?: Deployment['routing']) {
	return render(
		<QueryClientProvider client={queryClient}>
			<ActivateRelease project={staged.project} releaseId={staged.deployment_id} routing={routing} />
		</QueryClientProvider>,
	);
}

const routing = (branchedDatabases: string[] | true | null) => ({
	host: null,
	urlPath: null,
	isolated: null,
	branchedDatabases,
});

function confirm() {
	fireEvent.click(screen.getByRole('button', { name: /Activate/ }));
	fireEvent.click(screen.getByRole('button', { name: 'Activate' }));
}

afterEach(() => {
	cleanup();
	state.canStage = true;
	state.canBranch = false;
	state.currentBranches = { setting: undefined, known: false };
	vi.clearAllMocks();
});

describe('ActivateRelease', () => {
	it('activates the staged release by its id, only once confirmed', () => {
		state.mutateAsync.mockReturnValue(new Promise(() => {}));
		renderButton();
		fireEvent.click(screen.getByRole('button', { name: /Activate/ }));
		expect(state.mutateAsync).not.toHaveBeenCalled();
		expect(screen.getByText('Activate this release of web?')).toBeTruthy();
		const description = screen.getByText(/Everything was installed when this release was staged/);
		expect(description.textContent).toMatch(/goes live on all nodes, which restart one at a time\./);
		expect(description.textContent).toMatch(/so each node just switches to it\.$/);

		fireEvent.click(screen.getByRole('button', { name: 'Activate' }));
		expect(state.mutateAsync).toHaveBeenCalledOnce();
		expect(state.mutateAsync.mock.calls[0][0]).toMatchObject({
			request: { kind: 'activate', project: 'web', deploymentId: staged.deployment_id },
			entityType: 'cluster',
		});
	});

	it('adds, when activating it again, that a node already running it only restarts', () => {
		render(
			<QueryClientProvider client={new QueryClient()}>
				<ActivateRelease project={staged.project} releaseId={staged.deployment_id} intent="again" />
			</QueryClientProvider>,
		);
		fireEvent.click(screen.getByRole('button', { name: 'Activate again' }));
		expect(screen.getByText('Activate this release of web again?')).toBeTruthy();
		const description = screen.getByText(/It was installed when it was deployed or staged/);
		expect(description.textContent).toMatch(
			/so each node just switches to it, and a node already running it restarts without changing anything\.$/,
		);
	});

	it('shows a release some node holds no copy of without letting it be activated', () => {
		render(
			<QueryClientProvider client={new QueryClient()}>
				<ActivateRelease project="web" releaseId="d0" intent="rollback" disabled />
			</QueryClientProvider>,
		);
		const button = screen.getByRole('button', { name: /Roll back to this release/ }) as HTMLButtonElement;
		expect(button.disabled).toBe(true);
		fireEvent.click(button);
		expect(screen.queryByText('Roll web back to this release?')).toBeNull();
	});

	it('closes an open confirmation once the release is refused, rather than activate it anyway', () => {
		const queryClient = new QueryClient();
		const view = (disabled: boolean) => (
			<QueryClientProvider client={queryClient}>
				<ActivateRelease project="web" releaseId="d0" intent="rollback" disabled={disabled} />
			</QueryClientProvider>
		);
		const { rerender } = render(view(false));
		fireEvent.click(screen.getByRole('button', { name: 'Roll back to this release' }));
		expect(screen.getByText('Roll web back to this release?')).toBeTruthy();
		rerender(view(true));
		expect(screen.queryByText('Roll web back to this release?')).toBeNull();
		rerender(view(false));
		expect(screen.queryByText('Roll web back to this release?')).toBeNull();
		expect(state.mutateAsync).not.toHaveBeenCalled();
	});

	it('asks again before confirming, and confirms only once the answer is in', async () => {
		let answer: (allowed: boolean) => void = () => {};
		const revalidate = vi.fn(() => new Promise<boolean>((resolve) => (answer = resolve)));
		render(
			<QueryClientProvider client={new QueryClient()}>
				<ActivateRelease project="web" releaseId="d0" intent="rollback" revalidate={revalidate} />
			</QueryClientProvider>,
		);
		fireEvent.click(screen.getByRole('button', { name: 'Roll back to this release' }));
		const checking = screen.getByRole('button', { name: 'Checking…' }) as HTMLButtonElement;
		expect(checking.disabled).toBe(true);
		expect(revalidate).toHaveBeenCalledTimes(1);
		expect(screen.queryByText('Roll web back to this release?')).toBeNull();
		await act(async () => answer(true));
		expect(screen.getByText('Roll web back to this release?')).toBeTruthy();
	});

	const revalidating = (revalidate: () => Promise<boolean>) => {
		const queryClient = new QueryClient();
		const view = (disabled: boolean) => (
			<QueryClientProvider client={queryClient}>
				<ActivateRelease project="web" releaseId="d0" intent="rollback" disabled={disabled} revalidate={revalidate} />
			</QueryClientProvider>
		);
		return { view, ...render(view(false)) };
	};

	it('confirms nothing when asking again fails, then or once the release is allowed again', async () => {
		const { view, rerender } = revalidating(() => Promise.reject(new Error('timed out')));
		await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Roll back to this release' })));
		expect(screen.queryByText('Roll web back to this release?')).toBeNull();
		rerender(view(true));
		rerender(view(false));
		expect(screen.queryByText('Roll web back to this release?')).toBeNull();
	});

	it('confirms nothing the fresh answer refuses, though the release still shows as allowed', async () => {
		const { view, rerender } = revalidating(() => Promise.resolve(false));
		await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Roll back to this release' })));
		expect(screen.queryByText('Roll web back to this release?')).toBeNull();
		rerender(view(true));
		rerender(view(false));
		expect(screen.queryByText('Roll web back to this release?')).toBeNull();
	});

	it('confirms what the fresh answer allows, though the release still shows as being checked', async () => {
		let answer: (allowed: boolean) => void = () => {};
		const { view, rerender } = revalidating(() => new Promise<boolean>((resolve) => (answer = resolve)));
		fireEvent.click(screen.getByRole('button', { name: 'Roll back to this release' }));
		rerender(view(true));
		await act(async () => answer(true));
		expect(screen.getByText('Roll web back to this release?')).toBeTruthy();
		rerender(view(false));
		expect(screen.getByText('Roll web back to this release?')).toBeTruthy();
		rerender(view(true));
		expect(screen.queryByText('Roll web back to this release?')).toBeNull();
	});

	it('goes back to a release by the id that built it, with the same activation call', () => {
		state.mutateAsync.mockReturnValue(new Promise(() => {}));
		render(
			<QueryClientProvider client={new QueryClient()}>
				<ActivateRelease project="web" releaseId="d0" intent="rollback" />
			</QueryClientProvider>,
		);
		fireEvent.click(screen.getByRole('button', { name: 'Roll back to this release' }));
		expect(screen.getByText('Roll web back to this release?')).toBeTruthy();
		fireEvent.click(screen.getAllByRole('button', { name: 'Roll back to this release' }).at(-1)!);
		expect(state.mutateAsync.mock.calls[0][0]).toMatchObject({
			request: { kind: 'activate', project: 'web', deploymentId: 'd0' },
		});
		expect(state.useDeployComponentMutation).toHaveBeenCalledWith(activationMutationKey('clu-a', 'd0'));
	});

	it('still reports an activation whose detail was closed before it settled', async () => {
		let settle: (value: object) => void = () => {};
		state.mutateAsync.mockReturnValue(new Promise((resolve) => (settle = resolve)));
		const { unmount } = renderButton();
		confirm();
		unmount();
		await act(async () => settle({ message: 'ok', deployment_id: 'd2' }));
		expect(state.reportDeployOutcome).toHaveBeenCalledWith(
			'web',
			{ message: 'ok', deployment_id: 'd2' },
			expect.any(Function),
			{
				action: undefined,
			},
		);
	});

	it.each([
		['answered', () => state.mutateAsync.mockResolvedValue({ message: 'ok', deployment_id: 'd3' })],
		['failed', () => state.mutateAsync.mockRejectedValue(new Error('timeout of 300000ms exceeded'))],
	])(
		"marks Browse's schemas stale for every entity, not only this one, after an activation is %s",
		async (_, settle) => {
			settle();
			const queryClient = new QueryClient();
			queryClient.setQueryData(['member-1', 'component-schemas'], []);
			renderButton(queryClient);
			confirm();
			await vi.waitFor(() =>
				expect(queryClient.getQueryState(['member-1', 'component-schemas'])?.isInvalidated).toBe(true)
			);
		},
	);

	it('does not offer a second activation of a release that is still being activated', async () => {
		const queryClient = new QueryClient();
		void queryClient.getMutationCache().build(queryClient, {
			mutationKey: activationMutationKey('clu-a', staged.deployment_id),
			mutationFn: () => new Promise(() => {}),
		}).execute(undefined);
		renderButton(queryClient);
		expect((await screen.findByRole('button', { name: /Activating/ }) as HTMLButtonElement).disabled).toBe(true);
	});

	it('says the outcome is unknown, not that it failed, when live updates end early', async () => {
		state.mutateAsync.mockRejectedValue(new SSEInconclusiveError('idle'));
		renderButton();
		confirm();
		await vi.waitFor(() => expect(state.warning).toHaveBeenCalledWith('web may not be activated', expect.anything()));
		expect(state.reportDeployFailure).not.toHaveBeenCalled();
	});

	// The mutation files the Datadog report (deployComponent.test.ts); a second one here would double it.
	it('reports every failure itself, and leaves the Datadog report to the mutation', async () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		const failure = new Error('No deployment found with id a1b2c3d4');
		state.mutateAsync.mockRejectedValue(failure);
		renderButton();
		expect(state.useDeployComponentMutation).toHaveBeenCalledWith(activationMutationKey('clu-a', staged.deployment_id));
		confirm();
		await vi.waitFor(() =>
			expect(state.reportDeployFailure).toHaveBeenCalledWith('web', failure, 'activate', { action: undefined })
		);
		expect(consoleError).not.toHaveBeenCalledWith(failure);
		consoleError.mockRestore();
	});

	it('says in its progress panel that an activation with no verdict may have gone through', async () => {
		const sent = { method: 'post', data: '{"operation":"deploy_component"}' } as InternalAxiosRequestConfig;
		const unanswered = new AxiosError('timeout of 300000ms exceeded', AxiosError.ECONNABORTED, sent);
		state.mutateAsync.mockRejectedValue(unanswered);
		renderButton();
		confirm();
		expect(await screen.findByText(UNANSWERED_WRITE_MESSAGE)).toBeTruthy();
		expect(state.reportDeployFailure).toHaveBeenCalledWith('web', unanswered, 'activate', { action: undefined });
	});

	it('offers nothing to a session that cannot deploy, such as a read-only Fabric Connect token', () => {
		operationPermission.canDeploy = false;
		renderButton();
		expect(screen.queryByRole('button', { name: /Activate|Roll back/ })).toBeNull();
		operationPermission.canDeploy = true;
	});

	it('offers nothing where staging is not known to exist', () => {
		state.canStage = false;
		renderButton();
		expect(screen.queryByRole('button', { name: /Activate/ })).toBeNull();
	});

	it('says the release brings back its own private database copy setting, and what runs now', () => {
		state.mutateAsync.mockReturnValue(new Promise(() => {}));
		state.canBranch = true;
		state.currentBranches = { setting: ['data'], known: true };
		renderButton();
		fireEvent.click(screen.getByRole('button', { name: /Activate/ }));

		expect(screen.getByText(/brings back the private database copy setting this release was deployed with/))
			.toBeTruthy();
		expect(screen.getByText(/web now runs on a private copy of data\./)).toBeTruthy();
	});

	it.each([
		['a private copy of data', routing(['data'])],
		['a private copy of all databases except system', routing(true)],
		['the shared databases', routing(null)],
	])('says the release puts web on %s, from its record, and what runs now', (expected, recorded) => {
		state.canBranch = true;
		state.currentBranches = { setting: ['data'], known: true };
		renderButton(undefined, recorded);
		fireEvent.click(screen.getByRole('button', { name: /Activate/ }));

		expect(screen.getByText(new RegExp(`It puts web on ${expected}\\.`))).toBeTruthy();
		expect(screen.getByText(/web now runs on a private copy of data\./)).toBeTruthy();
		expect(screen.queryByText(/can.t read/)).toBeNull();
	});

	it('says a release that puts back no routing leaves the setting as it is', () => {
		renderButton(undefined, null);
		fireEvent.click(screen.getByRole('button', { name: /Activate/ }));

		expect(screen.getByText(/It leaves the private database copy setting as it is\./)).toBeTruthy();
		expect(screen.queryByText(/can.t read/)).toBeNull();
	});

	it("tells someone who can't configure private copies that the release brings back its own setting", () => {
		renderButton();
		fireEvent.click(screen.getByRole('button', { name: /Activate/ }));

		expect(screen.getByText(/brings back the private database copy setting this release was deployed with/))
			.toBeTruthy();
		expect(screen.queryByText(/now runs on/)).toBeNull();
	});

	it.each([
		['activated', () => state.mutateAsync.mockResolvedValue({ message: 'ok' })],
		['failed, since it may still have gone through', () => state.mutateAsync.mockRejectedValue(new Error('timeout'))],
	])('re-reads the setting once the release is %s', async (_, settle) => {
		settle();
		const queryClient = new QueryClient();
		renderButton(queryClient);

		confirm();

		await vi.waitFor(() => expect(state.invalidateConfiguration).toHaveBeenCalledWith(queryClient, 'clu-a'));
	});
});
