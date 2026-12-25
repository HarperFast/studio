/** @vitest-environment jsdom */
import type { Cluster, Instance } from '@/integrations/api/api.patch';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AxiosError } from 'axios';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClusterContainerOpModals } from './ClusterContainerOpModals';

const get = vi.hoisted(() => vi.fn());
vi.mock('@/config/apiClient', () => ({ apiClient: { get } }));

beforeAll(() => {
	Object.assign(Element.prototype, {
		hasPointerCapture: () => false,
		setPointerCapture: () => {},
		releasePointerCapture: () => {},
		scrollIntoView: () => {},
	});
	window.PointerEvent = class extends MouseEvent {} as typeof PointerEvent;
	globalThis.ResizeObserver ??= class {
		observe() {}
		unobserve() {}
		disconnect() {}
	};
});

function record(count: number, extra: Partial<Cluster> = {}): Cluster {
	return {
		id: 'clu-1',
		name: 'Production',
		status: 'RUNNING',
		enableGtm: true,
		instances: Array.from(
			{ length: count },
			(_, index) => ({ id: `ins-${index}`, name: `node-${index}`, status: 'RUNNING' }) as Instance,
		),
		...extra,
	} as Cluster;
}

const onConfirmRestart = vi.fn();
let client = new QueryClient();
const tree = (open = true, isPending = false) => (
	<QueryClientProvider client={client}>
		<ClusterContainerOpModals
			cluster={{ id: 'clu-1', name: 'Production' }}
			isPending={isPending}
			stopOpen={false}
			setStopOpen={() => {}}
			onConfirmStop={() => {}}
			restartOpen={open}
			setRestartOpen={() => {}}
			onConfirmRestart={onConfirmRestart}
		/>
	</QueryClientProvider>
);
const answer = (cluster: Cluster) => get.mockResolvedValue({ data: cluster });
const refresh = (cluster: Cluster) =>
	act(async () => {
		client.setQueryData(['clu-1'], cluster);
		// React Query notifies observers on a timer.
		await new Promise((resolve) => setTimeout(resolve, 0));
	});

const drained = () => screen.getByRole<HTMLButtonElement>('radio', { name: 'Move traffic away first' });
const start = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Restart cluster' });
const batchSize = () => screen.queryByRole('combobox', { name: 'Instances at a time' });
async function chooseDrained() {
	await waitFor(() => expect(drained().disabled).toBe(false));
	fireEvent.click(drained());
}
function openSizes() {
	fireEvent.keyDown(batchSize()!, { key: 'ArrowDown' });
}
function pickSize(size: number) {
	openSizes();
	fireEvent.click(screen.getByRole('option', { name: String(size) }));
}

describe('the cluster restart dialog', () => {
	beforeEach(() => {
		client = new QueryClient();
		get.mockReset();
		onConfirmRestart.mockReset();
	});
	afterEach(cleanup);

	it('starts from Rolling, without promising no downtime', () => {
		answer(record(6));
		render(tree());
		expect(screen.getByRole('radio', { name: 'Rolling (recommended)' }).getAttribute('aria-checked')).toBe('true');
		expect(screen.queryByText(/no downtime/i)).toBeNull();
		expect(screen.getByText(/Requests to an instance can fail while it restarts/)).toBeTruthy();
		expect(batchSize()).toBeNull();
		fireEvent.click(start());
		expect(onConfirmRestart).toHaveBeenCalledExactlyOnceWith({ strategy: 'rolling' });
	});

	it('sends no batch size with Parallel, even after one was chosen', async () => {
		answer(record(6));
		render(tree());
		await chooseDrained();
		pickSize(3);
		fireEvent.click(screen.getByRole('radio', { name: 'Parallel' }));
		fireEvent.click(start());
		expect(onConfirmRestart).toHaveBeenCalledExactlyOnceWith({ strategy: 'parallel' });
	});

	it('offers up to half the cluster, with an estimate that follows', async () => {
		answer(record(6));
		render(tree());
		expect(await screen.findByText(/^At least 36 minutes: 6 instances/)).toBeTruthy();
		await chooseDrained();
		openSizes();
		expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['1', '2', '3']);
		fireEvent.click(screen.getByRole('option', { name: '3' }));
		expect(screen.getByText(/^At least 12 minutes: 2 groups/)).toBeTruthy();
		fireEvent.click(start());
		expect(onConfirmRestart).toHaveBeenCalledExactlyOnceWith({ strategy: 'drained', batchSize: 3 });
	});

	it('shows no field when one at a time is the only choice, and still sends it', async () => {
		answer(record(3));
		render(tree());
		await chooseDrained();
		expect(batchSize()).toBeNull();
		fireEvent.click(start());
		expect(onConfirmRestart).toHaveBeenCalledExactlyOnceWith({ strategy: 'drained', batchSize: 1 });
	});

	it('disables a choice central manager would refuse, and says why', async () => {
		answer(record(6, { enableGtm: false }));
		render(tree());
		expect(drained().disabled).toBe(true);
		expect(screen.getByText(/Checking this cluster’s instances/)).toBeTruthy();
		const reason = await screen.findByText('This cluster has no load balancer to take instances out of.');
		expect(drained().disabled).toBe(true);
		expect(drained().getAttribute('aria-describedby')).toContain(reason.id);
		expect(screen.queryByText(/At least/)).toBeNull();
		expect(start().disabled).toBe(false);
	});

	it('keeps it disabled when the cluster can’t be read', async () => {
		get.mockRejectedValue(new AxiosError('Request failed with status code 500'));
		render(tree());
		expect(await screen.findByText(/couldn’t check whether this cluster can do this/)).toBeTruthy();
		expect(drained().disabled).toBe(true);
	});

	it('refuses to start, rather than fall back to Rolling, once the chosen restart can’t run', async () => {
		answer(record(6));
		render(tree());
		await chooseDrained();
		await refresh(record(6, { status: 'UPDATING' }));
		expect(drained().getAttribute('aria-checked')).toBe('true');
		expect(start().disabled).toBe(true);
		fireEvent.submit(start().closest('form')!);
		expect(onConfirmRestart).not.toHaveBeenCalled();
	});

	it('narrows a chosen batch size when fewer instances are running', async () => {
		answer(record(6));
		render(tree());
		await chooseDrained();
		pickSize(3);
		const fewer = record(6);
		fewer.instances![0].status = 'FAILED';
		await refresh(fewer);
		expect(batchSize()!.textContent).toBe('2');
		fireEvent.click(start());
		expect(onConfirmRestart).toHaveBeenCalledExactlyOnceWith({ strategy: 'drained', batchSize: 2 });
	});

	it('forgets the choice when it closes', async () => {
		answer(record(6));
		const { rerender } = render(tree());
		await chooseDrained();
		pickSize(3);
		rerender(tree(false));
		rerender(tree());
		expect(screen.getByRole('radio', { name: /^Rolling/ }).getAttribute('aria-checked')).toBe('true');
		await chooseDrained();
		expect(batchSize()!.textContent).toBe('1');
	});

	it('can’t start another while one is being sent', () => {
		answer(record(6));
		render(tree(true, true));
		expect(start().disabled).toBe(true);
	});
});
