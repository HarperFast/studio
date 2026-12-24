/** @vitest-environment jsdom */
import { apiClient } from '@/config/apiClient';
import { useClusterContainerOps } from '@/hooks/useClusterContainerOps';
import { useInstanceContainerOps } from '@/hooks/useInstanceContainerOps';
import type { Cluster, Instance } from '@/integrations/api/api.patch';
import { UNANSWERED_WRITE_MESSAGE } from '@/integrations/api/unansweredWrite';
import { forgetActivities, getActivities } from '@/lib/activity/activityStore';
import { resetRestartTracker } from '@/lib/restart/restartTracker';
import { mutationErrorHandler } from '@/react-query/queryClient';
import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import type { PropsWithChildren } from 'react';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tanstack/react-router', () => ({ useParams: () => ({ clusterId: 'clu-1' }) }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), dismiss: vi.fn() } }));

const cluster = { id: 'clu-1', name: 'Production', organizationId: 'org-1' } as Cluster;
const instance = { id: 'ins-1', name: 'Production east' } as Instance;

function wrapper({ children }: PropsWithChildren) {
	const queryClient = new QueryClient({ mutationCache: new MutationCache({ onError: mutationErrorHandler }) });
	return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

const targets = [
	['cluster', 'Production', () => renderHook(() => useClusterContainerOps(cluster), { wrapper }).result],
	['instance', 'Production east', () => renderHook(() => useInstanceContainerOps(instance), { wrapper }).result],
] as const;

function failWith(status: number, data: unknown) {
	vi.mocked(apiClient.post).mockImplementation((_url, body) => {
		const config = { method: 'post', data: body } as InternalAxiosRequestConfig;
		return Promise.reject(
			new AxiosError(`Request failed with status code ${status}`, undefined, config, undefined, {
				status,
				data,
				config,
			} as AxiosResponse),
		);
	});
}

/** The one place it is reported: the global handler's toast would repeat it. */
function outcome() {
	expect(toast.error).not.toHaveBeenCalled();
	expect(getActivities()).toHaveLength(1);
	const [{ title, state, label, detail, serverMessage }] = getActivities();
	return { title, state, label, detail, serverMessage };
}

beforeEach(() => {
	vi.spyOn(apiClient, 'post').mockResolvedValue({ data: { instanceIds: [] } });
	vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
	forgetActivities();
	resetRestartTracker();
	vi.restoreAllMocks();
	vi.clearAllMocks();
});

describe.each(targets)('a container operation on a whole %s', (_, name, render) => {
	it('says the request was accepted, not that the operation is done', async () => {
		const result = render();
		await act(() => result.current.run('restart'));

		expect(outcome()).toEqual({
			title: `Restarting ${name}`,
			state: 'succeeded',
			label: 'Request accepted',
			detail: `${name} is restarting. Its status will update automatically.`,
			serverMessage: undefined,
		});
	});

	it('says why it was refused, once', async () => {
		failWith(403, { error: 'You cannot restart this' });
		const result = render();
		await act(() => result.current.run('stop'));

		expect(outcome()).toEqual({
			title: `Stopping ${name}`,
			state: 'failed',
			label: undefined,
			detail: undefined,
			serverMessage: 'You cannot restart this',
		});
	});

	it('does not call it a failure when nobody confirmed it', async () => {
		failWith(504, 'Gateway Timeout');
		const result = render();
		await act(() => result.current.run('restart', { safeMode: true, label: 'Restarting in safe mode' }));

		expect(outcome()).toMatchObject({
			title: `Restarting in safe mode: ${name}`,
			state: 'unknown',
			detail: UNANSWERED_WRITE_MESSAGE,
		});
	});
});
