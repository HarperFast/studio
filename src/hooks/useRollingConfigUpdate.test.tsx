/**
 * @vitest-environment jsdom
 */
import type { Cluster, Instance } from '@/integrations/api/api.patch';
import { RestartUnconfirmedError } from '@/integrations/api/instance/status/restartUnconfirmed';
import { describeUnansweredWrites, OUTCOME_UNKNOWN_TITLE } from '@/integrations/api/unansweredWrite';
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { AxiosError, type AxiosInstance, type InternalAxiosRequestConfig } from 'axios';
import { PropsWithChildren } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface FakeClient {
	target: string;
}

const { operationsParams } = vi.hoisted(() => ({
	operationsParams: {
		current: {
			entityType: 'cluster' as 'cluster' | 'instance',
			entityId: 'clu-1',
			instanceClient: { target: 'cluster-load-balancer' } as unknown,
		},
	},
}));
vi.mock('@/config/useInstanceClient', () => ({
	useInstanceClientIdParams: () => operationsParams.current,
}));
vi.mock('@/config/getInstanceClient', () => ({
	getInstanceClient: ({ id }: { id: string }) => ({ target: id }),
}));
vi.mock('@/features/auth/store/authStore', () => ({
	authStore: { checkForFabricConnect: () => false },
}));
vi.mock('@/features/cluster/queries/getClusterInfoQuery', () => ({ getClusterInfo: vi.fn() }));
vi.mock('@/integrations/api/instance/status/getConfiguration', () => ({ readConfiguration: vi.fn() }));
vi.mock('@/integrations/api/instance/status/getInstanceUserInfo', () => ({ getInstanceUserInfo: vi.fn() }));
vi.mock('@/integrations/api/instance/status/restartInstance', () => ({
	RESTART_MARK_TTL_MS: 600_000,
	restartInstance: vi.fn(),
	waitUntilAnsweringAfterRestart: vi.fn(),
}));
vi.mock('@/integrations/api/instance/status/setConfiguration', async (importOriginal) => ({
	...await importOriginal<typeof import('@/integrations/api/instance/status/setConfiguration')>(),
	setConfiguration: vi.fn(),
}));
vi.mock('@/lib/sleep', () => ({ sleep: vi.fn(() => Promise.resolve()) }));
vi.mock('sonner', () => ({
	toast: { loading: vi.fn(() => 'toast-1'), error: vi.fn(), success: vi.fn(), dismiss: vi.fn() },
}));

import { getClusterInfo } from '@/features/cluster/queries/getClusterInfoQuery';
import { readConfiguration } from '@/integrations/api/instance/status/getConfiguration';
import { getInstanceUserInfo } from '@/integrations/api/instance/status/getInstanceUserInfo';
import { restartInstance, waitUntilAnsweringAfterRestart } from '@/integrations/api/instance/status/restartInstance';
import { setConfiguration } from '@/integrations/api/instance/status/setConfiguration';
import { RESTARTING_ERROR_CODE } from '@/lib/restart/restartGate';
import { getRestartState, subscribeToRestarts } from '@/lib/restart/restartTracker';
import { sleep } from '@/lib/sleep';
import { toast } from 'sonner';
import { useRollingConfigUpdate } from './useRollingConfigUpdate';

const CHANGES = { logging_level: 'debug' };

function instance(id: string, version: string | undefined, overrides: Partial<Instance> = {}): Instance {
	return {
		id,
		version,
		status: 'RUNNING',
		instanceFqdn: `${id}.example.com`,
		replicationFqdn: `${id}-repl.example.com`,
		operationsApiPort: 9925,
		operationsApiSecure: true,
		...overrides,
	} as Instance;
}

function useCluster(instances: Instance[]) {
	vi.mocked(getClusterInfo).mockResolvedValue({ id: 'clu-1', instances } as Cluster);
}

let events: string[] = [];

function targetOf(client: AxiosInstance): string {
	return (client as unknown as FakeClient).target;
}

const CONFIGURED = 'Configuration successfully set. You must restart Harper for new config settings to take effect.';

/** The shape harper-pro's `replicateOperation` returns: each peer's own answer with its node name attached. */
function acknowledging(...nodes: string[]) {
	return {
		message: CONFIGURED,
		replicated: nodes.map((node, requestId) => ({ message: CONFIGURED, requestId, node })),
	};
}

function wrapper(queryClient = new QueryClient()) {
	return ({ children }: PropsWithChildren) => <QueryClientProvider client={queryClient}>{children}
	</QueryClientProvider>;
}

async function save(options?: Parameters<typeof useRollingConfigUpdate>[0]) {
	const { result } = renderHook(() => useRollingConfigUpdate(options), { wrapper: wrapper() });
	await act(async () => {
		await (result.current.onConfigUpdate(CHANGES) as unknown as Promise<void>);
	});
	return result;
}

beforeEach(() => {
	events = [];
	operationsParams.current = {
		entityType: 'cluster',
		entityId: 'clu-1',
		instanceClient: { target: 'cluster-load-balancer' },
	};
	vi.mocked(getInstanceUserInfo).mockImplementation(async ({ instanceClient }) => {
		events.push(`check ${targetOf(instanceClient)}`);
		return {} as never;
	});
	vi.mocked(setConfiguration).mockImplementation(async ({ instanceClient, ...changes }) => {
		events.push(`${changes.replicated ? 'replicate' : 'write'} ${targetOf(instanceClient)}`);
		return { message: 'ok' };
	});
	vi.mocked(restartInstance).mockImplementation(async ({ instanceClient }) => {
		events.push(`restart ${targetOf(instanceClient)}`);
		return { message: 'ok' };
	});
	vi.mocked(waitUntilAnsweringAfterRestart).mockResolvedValue(undefined);
});

afterEach(() => vi.clearAllMocks());

describe('useRollingConfigUpdate on a cluster that replicates set_configuration (5.2+)', () => {
	it('writes and restarts one instance, fans the write out from it, then only restarts the acknowledged rest', async () => {
		useCluster([instance('ins-a', '5.2.13'), instance('ins-b', '5.3.0'), instance('ins-c', '5.2.0')]);
		vi.mocked(setConfiguration).mockImplementation(async ({ instanceClient, ...changes }) => {
			events.push(`${changes.replicated ? 'replicate' : 'write'} ${targetOf(instanceClient)}`);
			// Node names are compared case-insensitively.
			return changes.replicated ? acknowledging('INS-B-REPL.example.com', 'ins-a-repl.example.com') : { message: 'ok' };
		});

		await save();

		expect(events).toEqual([
			'check ins-c',
			'write ins-c',
			'restart ins-c',
			'replicate ins-c',
			'check ins-b',
			'restart ins-b',
			'check ins-a',
			'restart ins-a',
		]);
		expect(setConfiguration).toHaveBeenCalledWith(expect.objectContaining({ ...CHANGES, replicated: true }), {
			keepReplicationFailures: true,
		});
		expect(toast.success).toHaveBeenCalled();
	});

	it('never starts the next restart before the previous one has finished', async () => {
		useCluster([instance('ins-a', '5.2.0'), instance('ins-b', '5.2.0'), instance('ins-c', '5.2.0')]);
		vi.mocked(setConfiguration).mockImplementation(async ({ instanceClient, ...changes }) => {
			events.push(`${changes.replicated ? 'replicate' : 'write'} ${targetOf(instanceClient)}`);
			return changes.replicated ? acknowledging('ins-a-repl.example.com', 'ins-b-repl.example.com') : { message: 'ok' };
		});
		let inFlight = 0;
		let maxInFlight = 0;
		const pending: Array<() => void> = [];
		vi.mocked(restartInstance).mockImplementation(({ instanceClient }) => {
			events.push(`restart ${targetOf(instanceClient)}`);
			inFlight += 1;
			maxInFlight = Math.max(maxInFlight, inFlight);
			return new Promise(resolve =>
				pending.push(() => {
					inFlight -= 1;
					resolve({ message: 'ok' });
				})
			);
		});
		const { result } = renderHook(() => useRollingConfigUpdate(), { wrapper: wrapper() });

		let done: Promise<void> | undefined;
		act(() => {
			done = result.current.onConfigUpdate(CHANGES) as unknown as Promise<void>;
		});
		for (const expected of ['ins-c', 'ins-b', 'ins-a']) {
			await vi.waitFor(() => expect(pending).toHaveLength(1));
			expect(events.at(-1)).toBe(`restart ${expected}`);
			await act(async () => pending.shift()!());
		}
		await act(async () => done);

		expect(maxInFlight).toBe(1);
		expect(toast.success).toHaveBeenCalled();
	});

	it('keeps the local write for a target replication did not acknowledge, whatever the count', async () => {
		useCluster([instance('ins-a', '5.2.0'), instance('ins-b', '5.2.0'), instance('ins-c', '5.2.0')]);
		vi.mocked(setConfiguration).mockImplementation(async ({ instanceClient, ...changes }) => {
			events.push(`${changes.replicated ? 'replicate' : 'write'} ${targetOf(instanceClient)}`);
			// Two acknowledgements for two remaining targets — but one is a peer Studio is not restarting.
			return changes.replicated ? acknowledging('ins-b-repl.example.com', 'stale-peer.example.com') : { message: 'ok' };
		});

		await save();

		expect(events).toEqual([
			'check ins-c',
			'write ins-c',
			'restart ins-c',
			'replicate ins-c',
			'check ins-b',
			'restart ins-b',
			'check ins-a',
			'write ins-a',
			'restart ins-a',
		]);
	});

	it('keeps the local write for a target whose replication name is unknown', async () => {
		useCluster([
			instance('ins-a', '5.2.0', { replicationFqdn: undefined }),
			instance('ins-b', '5.2.0'),
		]);
		vi.mocked(setConfiguration).mockImplementation(async ({ instanceClient, ...changes }) => {
			events.push(`${changes.replicated ? 'replicate' : 'write'} ${targetOf(instanceClient)}`);
			return changes.replicated ? acknowledging('ins-a-repl.example.com') : { message: 'ok' };
		});

		await save();

		expect(events).toEqual([
			'check ins-b',
			'write ins-b',
			'restart ins-b',
			'replicate ins-b',
			'check ins-a',
			'write ins-a',
			'restart ins-a',
		]);
	});

	it('falls back to writing every remaining instance when the fan-out is rejected, still counting the canary', async () => {
		useCluster([instance('ins-a', '5.2.0'), instance('ins-b', '5.2.0'), instance('ins-c', '5.2.0')]);
		vi.mocked(setConfiguration).mockImplementation(async ({ instanceClient, ...changes }) => {
			events.push(`${changes.replicated ? 'replicate' : 'write'} ${targetOf(instanceClient)}`);
			if (changes.replicated) {
				throw new AxiosError('Network Error', AxiosError.ERR_NETWORK);
			}
			return { message: 'ok' };
		});

		await save();

		expect(events).toEqual([
			'check ins-c',
			'write ins-c',
			'restart ins-c',
			'replicate ins-c',
			'check ins-b',
			'write ins-b',
			'restart ins-b',
			'check ins-a',
			'write ins-a',
			'restart ins-a',
		]);
		expect(toast.success).toHaveBeenCalled();
		expect(toast.error).not.toHaveBeenCalled();
		expect(toast.loading).not.toHaveBeenCalledWith(expect.stringContaining('Failed'), expect.anything());
	});

	it('falls back to writing every remaining instance when the response names no peers', async () => {
		useCluster([instance('ins-a', '5.2.0'), instance('ins-b', '5.2.0')]);

		await save();

		expect(events).toEqual([
			'check ins-b',
			'write ins-b',
			'restart ins-b',
			'replicate ins-b',
			'check ins-a',
			'write ins-a',
			'restart ins-a',
		]);
	});

	it('waits to fan out until an instance has actually come back on the new configuration', async () => {
		useCluster([instance('ins-a', '5.2.0'), instance('ins-b', '5.2.0'), instance('ins-c', '5.2.0')]);
		vi.mocked(restartInstance).mockImplementation(async ({ instanceClient }) => {
			events.push(`restart ${targetOf(instanceClient)}`);
			if (targetOf(instanceClient) === 'ins-c') {
				throw new Error('did not come back');
			}
			return { message: 'ok' };
		});
		vi.mocked(setConfiguration).mockImplementation(async ({ instanceClient, ...changes }) => {
			events.push(`${changes.replicated ? 'replicate' : 'write'} ${targetOf(instanceClient)}`);
			return changes.replicated ? acknowledging('ins-a-repl.example.com', 'ins-c-repl.example.com') : { message: 'ok' };
		});

		await save();

		expect(events).toEqual([
			'check ins-c',
			'write ins-c',
			'restart ins-c',
			'check ins-b',
			'write ins-b',
			'restart ins-b',
			'replicate ins-b',
			'check ins-a',
			'restart ins-a',
		]);
		expect(toast.error).toHaveBeenCalledWith(
			'Error',
			expect.objectContaining({ description: expect.stringContaining('may already have the new configuration saved') }),
		);
	});

	it('fans out after the last restart too, so live members Studio does not restart still get the write', async () => {
		useCluster([instance('ins-a', '5.2.0'), instance('ins-b', '5.2.0', { status: 'STOPPED' })]);

		await save();

		expect(events).toEqual(['check ins-a', 'write ins-a', 'restart ins-a', 'replicate ins-a']);
		expect(toast.error).toHaveBeenCalledWith(
			'Error',
			expect.objectContaining({ description: expect.stringContaining('may already have the new configuration saved') }),
		);
	});

	it('does not fan out on a cluster with no other live member', async () => {
		useCluster([instance('ins-a', '5.2.0'), instance('ins-b', '5.2.0', { status: 'TERMINATED' })]);

		await save();

		expect(events).toEqual(['check ins-a', 'write ins-a', 'restart ins-a']);
	});

	it('says configuration may be pending when cancelled after a fan-out', async () => {
		useCluster([instance('ins-a', '5.2.0'), instance('ins-b', '5.2.0'), instance('ins-c', '5.2.0')]);
		vi.mocked(setConfiguration).mockImplementation(async ({ instanceClient, ...changes }) => {
			events.push(`${changes.replicated ? 'replicate' : 'write'} ${targetOf(instanceClient)}`);
			if (changes.replicated) {
				cancel();
				return acknowledging('ins-a-repl.example.com', 'ins-b-repl.example.com');
			}
			return { message: 'ok' };
		});

		await save();

		expect(events).toEqual(['check ins-c', 'write ins-c', 'restart ins-c', 'replicate ins-c']);
		expect(toast.error).toHaveBeenCalledWith(
			'Cancelled',
			expect.objectContaining({ description: expect.stringContaining('may already have the new configuration saved') }),
		);
	});

	it('does not fan out once cancelled, and keeps the plain cancellation copy', async () => {
		useCluster([instance('ins-a', '5.2.0'), instance('ins-b', '5.2.0')]);
		vi.mocked(restartInstance).mockImplementation(async ({ instanceClient }) => {
			events.push(`restart ${targetOf(instanceClient)}`);
			cancel();
			return { message: 'ok' };
		});

		await save();

		expect(events).toEqual(['check ins-b', 'write ins-b', 'restart ins-b']);
		expect(toast.error).toHaveBeenCalledWith(
			'Cancelled',
			expect.objectContaining({ description: 'The config update was partially cancelled.' }),
		);
	});
});

describe('useRollingConfigUpdate, for a peer the fan-out did not reach or that refused it', () => {
	const PINNED = 'Cannot set logging_level: HARPER_SET_CONFIG defines it. Change that variable first.';
	const refused = (node: string, statusCode?: number) => ({
		node,
		status: 'failed' as const,
		reason: `Error: ClientError: ${PINNED}`,
		...(statusCode === undefined ? {} : { statusCode }),
	});
	const unreachable = (
		node: string,
		reason =
			`Error: The connection to wss://${node}:9933 closed (1006) before set_configuration was answered; its outcome there is unknown`,
	) => ({ node, status: 'failed' as const, reason });

	function fanOutAnswers(...failures: Array<ReturnType<typeof refused> | ReturnType<typeof unreachable>>) {
		vi.mocked(setConfiguration).mockImplementation(async ({ instanceClient, ...changes }) => {
			events.push(`${changes.replicated ? 'replicate' : 'write'} ${targetOf(instanceClient)}`);
			if (!changes.replicated) {
				return { message: 'ok' };
			}
			const { message, replicated } = acknowledging('ins-a-repl.example.com');
			return { message, replicated: [...replicated, ...failures] };
		});
	}

	beforeEach(() => {
		useCluster([instance('ins-a', '5.2.0'), instance('ins-b', '5.2.0')]);
	});

	it("asks for every peer's result from the fan-out, and only from the fan-out", async () => {
		fanOutAnswers();

		await save();

		expect(setConfiguration).toHaveBeenCalledWith(expect.objectContaining({ replicated: true }), {
			keepReplicationFailures: true,
		});
		for (const [body, options] of vi.mocked(setConfiguration).mock.calls) {
			expect(options).toEqual(body.replicated ? { keepReplicationFailures: true } : undefined);
		}
	});

	it("names a peer that refused the change, with its node and Harper's reason, instead of reporting success", async () => {
		fanOutAnswers(refused('outside-peer.example.com'));
		const onRefused = vi.fn();

		await save({ onRefused });

		expect(events).toEqual([
			'check ins-b',
			'write ins-b',
			'restart ins-b',
			'replicate ins-b',
			'check ins-a',
			'restart ins-a',
		]);
		expect(onRefused).toHaveBeenCalledExactlyOnceWith(`outside-peer.example.com: ${PINNED}`);
		expect(toast.success).not.toHaveBeenCalled();
		const [, options] = vi.mocked(toast.error).mock.calls.at(-1)!;
		expect(options?.description).toContain(`Harper refused the change: outside-peer.example.com: ${PINNED}`);
	});

	it("reads a refusal from the peer's statusCode when harper-pro reports one", async () => {
		fanOutAnswers(refused('outside-peer.example.com', 409));
		const onRefused = vi.fn();

		await save({ onRefused });

		expect(onRefused).toHaveBeenCalledExactlyOnceWith(`outside-peer.example.com: ${PINNED}`);
		expect(toast.success).not.toHaveBeenCalled();
	});

	it('names no refusal for a peer whose statusCode is a server error, whatever its reason says', async () => {
		fanOutAnswers(refused('outside-peer.example.com', 500));
		const onRefused = vi.fn();

		await save({ onRefused });

		expect(onRefused).not.toHaveBeenCalled();
		expect(toast.success).toHaveBeenCalled();
	});

	it.each([
		['a connection that closed first', undefined],
		['a refused WebSocket handshake', 'Error: Unexpected server response: 403'],
	])("keeps today's outcome for a peer it could not reach (%s): no refusal, and a success", async (_label, reason) => {
		fanOutAnswers(unreachable('outside-peer.example.com', reason));
		const onRefused = vi.fn();

		await save({ onRefused });

		expect(events).toEqual([
			'check ins-b',
			'write ins-b',
			'restart ins-b',
			'replicate ins-b',
			'check ins-a',
			'restart ins-a',
		]);
		expect(onRefused).not.toHaveBeenCalled();
		expect(toast.success).toHaveBeenCalled();
		expect(toast.error).not.toHaveBeenCalled();
	});

	it('writes a restart target the fan-out could not reach itself', async () => {
		useCluster([instance('ins-a', '5.2.0'), instance('ins-b', '5.2.0'), instance('ins-c', '5.2.0')]);
		fanOutAnswers(unreachable('ins-b-repl.example.com'));

		await save();

		expect(events).toEqual([
			'check ins-c',
			'write ins-c',
			'restart ins-c',
			'replicate ins-c',
			'check ins-b',
			'write ins-b',
			'restart ins-b',
			'check ins-a',
			'restart ins-a',
		]);
		expect(toast.success).toHaveBeenCalled();
	});

	it('names only the refusing peer when others were unreachable or applied it', async () => {
		fanOutAnswers(unreachable('far-peer.example.com'), refused('outside-peer.example.com'));
		const onRefused = vi.fn();

		await save({ onRefused });

		expect(events).toEqual([
			'check ins-b',
			'write ins-b',
			'restart ins-b',
			'replicate ins-b',
			'check ins-a',
			'restart ins-a',
		]);
		expect(onRefused).toHaveBeenCalledExactlyOnceWith(`outside-peer.example.com: ${PINNED}`);
		const [, options] = vi.mocked(toast.error).mock.calls.at(-1)!;
		expect(options?.description).not.toContain('far-peer');
	});

	it('names every peer that refused it', async () => {
		fanOutAnswers(
			refused('outside-peer.example.com'),
			unreachable('far-peer.example.com'),
			refused('other-peer.example.com', 400),
		);
		const onRefused = vi.fn();

		await save({ onRefused });

		expect(onRefused).toHaveBeenCalledExactlyOnceWith(
			`outside-peer.example.com: ${PINNED}\nother-peer.example.com: ${PINNED}`,
		);
	});

	it('names no refusal when every peer applied it', async () => {
		fanOutAnswers();
		const onRefused = vi.fn();

		await save({ onRefused });

		expect(onRefused).not.toHaveBeenCalled();
		expect(toast.success).toHaveBeenCalled();
	});

	it("withdraws a peer's refusal once Studio's own write to that node lands", async () => {
		useCluster([instance('ins-a', '5.2.0'), instance('ins-b', '5.2.0'), instance('ins-c', '5.2.0')]);
		fanOutAnswers(refused('INS-B-REPL.example.com'));
		const onRefused = vi.fn();

		await save({ onRefused });

		expect(events).toEqual([
			'check ins-c',
			'write ins-c',
			'restart ins-c',
			'replicate ins-c',
			'check ins-b',
			'write ins-b',
			'restart ins-b',
			'check ins-a',
			'restart ins-a',
		]);
		expect(onRefused).not.toHaveBeenCalled();
		expect(toast.success).toHaveBeenCalled();
	});

	it("reports Studio's own refusal once when a refusing peer refuses its own write too", async () => {
		useCluster([instance('ins-a', '5.2.0'), instance('ins-b', '5.2.0'), instance('ins-c', '5.2.0')]);
		vi.mocked(setConfiguration).mockImplementation(async ({ instanceClient, ...changes }) => {
			events.push(`${changes.replicated ? 'replicate' : 'write'} ${targetOf(instanceClient)}`);
			if (changes.replicated) {
				const { message, replicated } = acknowledging('ins-a-repl.example.com');
				return { message, replicated: [refused('ins-b-repl.example.com'), ...replicated] };
			}
			if (targetOf(instanceClient) === 'ins-b') {
				throw new AxiosError('Request failed with status code 409', AxiosError.ERR_BAD_REQUEST, undefined, undefined, {
					status: 409,
					data: { error: PINNED },
				} as never);
			}
			return { message: 'ok' };
		});
		const onRefused = vi.fn();

		await save({ onRefused });

		expect(events).toEqual([
			'check ins-c',
			'write ins-c',
			'restart ins-c',
			'replicate ins-c',
			'check ins-b',
			'write ins-b',
			'check ins-a',
			'restart ins-a',
		]);
		expect(onRefused).toHaveBeenCalledExactlyOnceWith(PINNED);
		expect(toast.success).not.toHaveBeenCalled();
	});

	it("names the other refusing peers beside Studio's own refusal", async () => {
		useCluster([instance('ins-a', '5.2.0'), instance('ins-b', '5.2.0'), instance('ins-c', '5.2.0')]);
		const ownRefusal = "Unable to update config, unrecognized config parameter: 'logging_level'";
		vi.mocked(setConfiguration).mockImplementation(async ({ instanceClient, ...changes }) => {
			events.push(`${changes.replicated ? 'replicate' : 'write'} ${targetOf(instanceClient)}`);
			if (changes.replicated) {
				const { message, replicated } = acknowledging('ins-a-repl.example.com');
				return {
					message,
					replicated: [refused('ins-b-repl.example.com'), refused('outside-peer.example.com'), ...replicated],
				};
			}
			if (targetOf(instanceClient) === 'ins-b') {
				throw new AxiosError('Request failed with status code 400', AxiosError.ERR_BAD_REQUEST, undefined, undefined, {
					status: 400,
					data: { error: ownRefusal },
				} as never);
			}
			return { message: 'ok' };
		});
		const onRefused = vi.fn();

		await save({ onRefused });

		expect(onRefused).toHaveBeenCalledExactlyOnceWith(`${ownRefusal}\noutside-peer.example.com: ${PINNED}`);
	});

	it('still names a refusing peer when Cancel lands while the fan-out is answering', async () => {
		vi.mocked(setConfiguration).mockImplementation(async ({ instanceClient, ...changes }) => {
			events.push(`${changes.replicated ? 'replicate' : 'write'} ${targetOf(instanceClient)}`);
			if (!changes.replicated) {
				return { message: 'ok' };
			}
			cancel();
			const { message, replicated } = acknowledging('ins-a-repl.example.com');
			return { message, replicated: [...replicated, refused('outside-peer.example.com')] };
		});

		await save();

		expect(events).toEqual(['check ins-b', 'write ins-b', 'restart ins-b', 'replicate ins-b']);
		expect(toast.error).toHaveBeenCalledWith(
			'Cancelled',
			expect.objectContaining({
				description: expect.stringContaining(`Harper refused the change: outside-peer.example.com: ${PINNED}`),
			}),
		);
	});

	describe('and the note that members not restarted may have the configuration', () => {
		const PENDING = 'may already have the new configuration saved';
		const BESIDE_REFUSAL = 'Instances that were not restarted and did not refuse the change may already have the new '
			+ 'configuration saved, and will apply it the next time they restart.';
		const refusedWrite = (status: number, error = PINNED) =>
			new AxiosError(`Request failed with status code ${status}`, AxiosError.ERR_BAD_REQUEST, undefined, undefined, {
				status,
				data: { error },
			} as never);

		function answer(fanOut: () => unknown, failing: Record<string, Error> = {}) {
			vi.mocked(setConfiguration).mockImplementation(async ({ instanceClient, ...changes }) => {
				events.push(`${changes.replicated ? 'replicate' : 'write'} ${targetOf(instanceClient)}`);
				if (changes.replicated) {
					return fanOut() as never;
				}
				if (failing[targetOf(instanceClient)]) {
					throw failing[targetOf(instanceClient)];
				}
				return { message: 'ok' };
			});
		}

		it('leaves it out when the only node not restarted is a peer that refused', async () => {
			fanOutAnswers(refused('outside-peer.example.com'));

			await save();

			expect(events).toEqual([
				'check ins-b',
				'write ins-b',
				'restart ins-b',
				'replicate ins-b',
				'check ins-a',
				'restart ins-a',
			]);
			expect(finalError().title).toBe('Error');
			expect(finalError().description).toContain(`Harper refused the change: outside-peer.example.com: ${PINNED}`);
			expect(finalError().description).not.toContain(PENDING);
		});

		it('leaves it out when a listed member the fan-out reached refused, and Studio does not restart it', async () => {
			useCluster([instance('ins-a', '5.2.0'), instance('ins-b', '5.2.0', { status: 'STOPPED' })]);
			fanOutAnswers(refused('INS-B-REPL.example.com', 400));

			await save();

			expect(events).toEqual(['check ins-a', 'write ins-a', 'restart ins-a', 'replicate ins-a']);
			expect(finalError().description).toBe(
				'Failed to fully update cluster.\nOnly 1 "RUNNING" instance was restarted of 2 instances.\n'
					+ `Harper refused the change: INS-B-REPL.example.com: ${PINNED}`,
			);
		});

		it('leaves it out when the only member not restarted refused its own write', async () => {
			useCluster([instance('ins-a', '5.2.0'), instance('ins-b', '5.2.0'), instance('ins-c', '5.2.0')]);
			answer(() => ({
				message: CONFIGURED,
				replicated: [...acknowledging('ins-a-repl.example.com').replicated, unreachable('ins-b-repl.example.com')],
			}), { 'ins-b': refusedWrite(400) });

			await save();

			expect(events).toEqual([
				'check ins-c',
				'write ins-c',
				'restart ins-c',
				'replicate ins-c',
				'check ins-b',
				'write ins-b',
				'check ins-a',
				'restart ins-a',
			]);
			expect(finalError().description).toContain(`Harper refused the change: ${PINNED}`);
			expect(finalError().description).not.toContain(PENDING);
		});

		it('counts every member whose own write was refused, not only the one it names', async () => {
			useCluster([
				instance('ins-a', '5.2.0'),
				instance('ins-b', '5.2.0'),
				instance('ins-c', '5.2.0'),
				instance('ins-d', '5.2.0'),
			]);
			answer(() => ({
				message: CONFIGURED,
				replicated: [
					...acknowledging('ins-a-repl.example.com').replicated,
					unreachable('ins-b-repl.example.com'),
					unreachable('ins-c-repl.example.com'),
				],
			}), { 'ins-b': refusedWrite(400), 'ins-c': refusedWrite(400) });
			const onRefused = vi.fn();

			await save({ onRefused });

			expect(events).toEqual([
				'check ins-d',
				'write ins-d',
				'restart ins-d',
				'replicate ins-d',
				'check ins-c',
				'write ins-c',
				'check ins-b',
				'write ins-b',
				'check ins-a',
				'restart ins-a',
			]);
			expect(onRefused).toHaveBeenCalledExactlyOnceWith(PINNED);
			expect(finalError().description).not.toContain(PENDING);
		});

		it('leaves out a member that is leaving the cluster', async () => {
			useCluster([
				instance('ins-a', '5.2.0'),
				instance('ins-b', '5.2.0'),
				instance('ins-c', '5.2.0', { status: 'TERMINATED' }),
			]);
			fanOutAnswers(refused('outside-peer.example.com'));

			await save();

			expect(finalError().description).toContain(`Harper refused the change: outside-peer.example.com: ${PINNED}`);
			expect(finalError().description).not.toContain(PENDING);
		});

		it('keeps it, without the refusing members, when a member Cancel left may have the configuration', async () => {
			vi.mocked(setConfiguration).mockImplementation(async ({ instanceClient, ...changes }) => {
				events.push(`${changes.replicated ? 'replicate' : 'write'} ${targetOf(instanceClient)}`);
				if (!changes.replicated) {
					return { message: 'ok' };
				}
				cancel();
				const { message, replicated } = acknowledging('ins-a-repl.example.com');
				return { message, replicated: [...replicated, refused('outside-peer.example.com')] };
			});

			await save();

			expect(events).toEqual(['check ins-b', 'write ins-b', 'restart ins-b', 'replicate ins-b']);
			expect(finalError()).toEqual({
				title: 'Cancelled',
				description: `The config update was partially cancelled. ${BESIDE_REFUSAL}\n`
					+ `Harper refused the change: outside-peer.example.com: ${PINNED}`,
			});
		});

		it('keeps it, without the refusing members, when a node the cluster does not list applied it', async () => {
			answer(() => ({
				message: CONFIGURED,
				replicated: [
					...acknowledging('ins-a-repl.example.com', 'far-peer.example.com').replicated,
					refused('outside-peer.example.com'),
				],
			}));

			await save();

			expect(finalError().description).toContain(`Harper refused the change: outside-peer.example.com: ${PINNED}`);
			expect(finalError().description).toContain(`\n${BESIDE_REFUSAL}`);
		});

		it('keeps it when the fan-out got no answer, since it may have reached any peer', async () => {
			useCluster([instance('ins-a', '5.2.0'), instance('ins-b', '5.2.0'), instance('ins-c', '5.2.0')]);
			answer(() => {
				throw new AxiosError('Network Error', AxiosError.ERR_NETWORK);
			}, { 'ins-b': refusedWrite(400) });

			await save();

			expect(events).toEqual([
				'check ins-c',
				'write ins-c',
				'restart ins-c',
				'replicate ins-c',
				'check ins-b',
				'write ins-b',
				'check ins-a',
				'write ins-a',
				'restart ins-a',
			]);
			expect(finalError().description).toContain(`Harper refused the change: ${PINNED}`);
			expect(finalError().description).toContain(`\n${BESIDE_REFUSAL}`);
		});

		it("keeps it when Studio's own write to a member the fan-out refused gets no answer", async () => {
			useCluster([instance('ins-a', '5.2.0'), instance('ins-b', '5.2.0'), instance('ins-c', '5.2.0')]);
			answer(() => ({
				message: CONFIGURED,
				replicated: [...acknowledging('ins-a-repl.example.com').replicated, refused('ins-b-repl.example.com', 409)],
			}), {
				'ins-b': new AxiosError(
					'Request failed with status code 503',
					AxiosError.ERR_BAD_RESPONSE,
					{
						method: 'post',
						data: '{"operation":"set_configuration"}',
					} as InternalAxiosRequestConfig,
					undefined,
					{ status: 503, data: {} } as never,
				),
			});

			await save();

			expect(events).toEqual([
				'check ins-c',
				'write ins-c',
				'restart ins-c',
				'replicate ins-c',
				'check ins-b',
				'write ins-b',
				'check ins-a',
				'restart ins-a',
			]);
			expect(finalError().description).toContain(`\nInstances that were not restarted ${PENDING}`);
		});

		it('keeps it when the fan-out leaves the name of a node it reached out', async () => {
			answer(() => ({
				message: CONFIGURED,
				replicated: [
					...acknowledging('ins-a-repl.example.com').replicated,
					refused('outside-peer.example.com'),
					{ status: 'failed', reason: 'Error: connect ECONNREFUSED 10.0.3.7:9933' },
				],
			}));

			await save();

			expect(finalError().description).toContain(`Harper refused the change: outside-peer.example.com: ${PINNED}`);
			expect(finalError().description).toContain(`\n${BESIDE_REFUSAL}`);
		});
	});
});

describe('useRollingConfigUpdate on clusters that must not replicate', () => {
	it.each([
		['a mixed-version cluster', ['5.2.13', '5.1.20', '5.2.13']],
		['an instance with no reported version', ['5.2.13', undefined, '5.2.13']],
		['a 5.2.0 prerelease', ['5.2.0-beta.1', '5.2.0', '5.2.0']],
		['a pre-5.2 cluster', ['5.1.29', '5.1.29', '5.1.29']],
	])('writes every instance locally on %s', async (_label, versions) => {
		useCluster(versions.map((version, index) => instance(`ins-${index}`, version)));

		await save();

		expect(vi.mocked(setConfiguration).mock.calls.some(([body]) => 'replicated' in body)).toBe(false);
		expect(events).toEqual([
			'check ins-2',
			'write ins-2',
			'restart ins-2',
			'check ins-1',
			'write ins-1',
			'restart ins-1',
			'check ins-0',
			'write ins-0',
			'restart ins-0',
		]);
	});

	it('writes the single instance a per-instance view targets', async () => {
		operationsParams.current = {
			entityType: 'instance',
			entityId: 'ins-a',
			instanceClient: { target: 'ins-a-direct' },
		};

		await save();

		expect(getClusterInfo).not.toHaveBeenCalled();
		expect(events).toEqual(['check ins-a-direct', 'write ins-a-direct', 'restart ins-a-direct']);
	});
});

describe('useRollingConfigUpdate outcome reporting', () => {
	it("names Harper's own reason when it refuses the configuration", async () => {
		useCluster([instance('ins-a', '5.3.6'), instance('ins-b', '5.3.6')]);
		vi.mocked(setConfiguration).mockRejectedValue(
			new AxiosError('Request failed with status code 400', AxiosError.ERR_BAD_REQUEST, undefined, undefined, {
				status: 400,
				data: { error: 'Unable to update config, unrecognized config parameter: mcp_operations_enabled' },
			} as never),
		);

		await save();

		expect(vi.mocked(restartInstance)).not.toHaveBeenCalled();
		const [, options] = vi.mocked(toast.error).mock.calls.at(-1)!;
		expect(options?.description).toContain(
			'Harper refused the change: Unable to update config, unrecognized config parameter: mcp_operations_enabled',
		);
	});

	it('hands the refusal to the page, and names one an environment variable causes', async () => {
		useCluster([instance('ins-a', '5.4.0')]);
		const message = 'Cannot set studio_landing: HARPER_SET_CONFIG defines it. Change that variable first.';
		vi.mocked(setConfiguration).mockRejectedValue(
			new AxiosError('Request failed with status code 409', AxiosError.ERR_BAD_REQUEST, undefined, undefined, {
				status: 409,
				data: { error: message },
			} as never),
		);
		const onRefused = vi.fn();

		await save({ onRefused });

		expect(onRefused).toHaveBeenCalledExactlyOnceWith(message);
		const [, options] = vi.mocked(toast.error).mock.calls.at(-1)!;
		expect(options?.description).toContain(`Harper refused the change: ${message}`);
	});

	it('reports a refused fan-out write instead of calling the save a success', async () => {
		useCluster([instance('ins-a', '5.3.0'), instance('ins-b', '5.3.0')]);
		const message = "Unable to update config, unrecognized config parameter: 'logging_level'";
		vi.mocked(setConfiguration).mockImplementation(async ({ instanceClient, ...changes }) => {
			events.push(`${changes.replicated ? 'replicate' : 'write'} ${targetOf(instanceClient)}`);
			if (changes.replicated) {
				throw new AxiosError('Request failed with status code 400', AxiosError.ERR_BAD_REQUEST, undefined, undefined, {
					status: 400,
					data: { error: message },
				} as never);
			}
			return { message: 'ok' };
		});
		const onRefused = vi.fn();

		await save({ onRefused });

		expect(events).toContain('replicate ins-b');
		expect(onRefused).toHaveBeenCalledExactlyOnceWith(message);
		expect(toast.success).not.toHaveBeenCalled();
		const [, options] = vi.mocked(toast.error).mock.calls.at(-1)!;
		expect(options?.description).toContain(`Harper refused the change: ${message}`);
	});

	it('hands no refusal to the page when the write was accepted', async () => {
		useCluster([instance('ins-a', '5.4.0')]);
		const onRefused = vi.fn();

		await save({ onRefused });

		expect(onRefused).not.toHaveBeenCalled();
	});

	it('names no refusal for a write that failed for another reason', async () => {
		useCluster([instance('ins-a', '5.3.6')]);
		vi.mocked(setConfiguration).mockRejectedValue(
			new AxiosError('Request failed with status code 403', AxiosError.ERR_BAD_REQUEST, undefined, undefined, {
				status: 403,
				data: { error: 'This operation is restricted to super users' },
			} as never),
		);

		await save();

		const [, options] = vi.mocked(toast.error).mock.calls.at(-1)!;
		expect(options?.description).not.toContain('Harper refused the change');
	});

	it('names no refusal when only a restart failed', async () => {
		useCluster([instance('ins-a', '5.1.29'), instance('ins-b', '5.1.29')]);
		vi.mocked(restartInstance).mockRejectedValue(new Error('did not come back'));

		await save();

		const [, options] = vi.mocked(toast.error).mock.calls.at(-1)!;
		expect(options?.description).not.toContain('Harper refused the change');
	});

	it('reports a cluster with no instances as a failure, not a success', async () => {
		useCluster([]);

		await save();

		expect(toast.success).not.toHaveBeenCalled();
		expect(toast.error).toHaveBeenCalledWith(
			'Error',
			expect.objectContaining({ description: expect.stringContaining('No instances were found within the cluster') }),
		);
	});

	it('does not mention pending configuration when nothing was fanned out', async () => {
		useCluster([instance('ins-a', '5.1.29'), instance('ins-b', '5.1.29')]);
		vi.mocked(restartInstance).mockImplementation(async ({ instanceClient }) => {
			events.push(`restart ${targetOf(instanceClient)}`);
			if (targetOf(instanceClient) === 'ins-b') {
				throw new Error('did not come back');
			}
			return { message: 'ok' };
		});

		await save();

		const [, options] = vi.mocked(toast.error).mock.calls.at(-1)!;
		expect(options?.description).toContain('Only 1 "RUNNING" instance was restarted of 2 instances.');
		expect(options?.description).not.toContain('may already have the new configuration saved');
	});

	it('says the RUNNING instances failed to restart, not that none were RUNNING', async () => {
		useCluster([instance('ins-a', '5.1.29'), instance('ins-b', '5.1.29')]);
		vi.mocked(restartInstance).mockRejectedValue(new Error('did not come back'));

		await save();

		const [, options] = vi.mocked(toast.error).mock.calls.at(-1)!;
		expect(options?.description).toContain('Only 0 "RUNNING" instances were restarted of 2 instances.');
		expect(options?.description).not.toContain('No instances were in a "RUNNING" state');
	});

	it('counts a member whose restart got no verdict apart from one that failed', async () => {
		useCluster([instance('ins-a', '5.1.29'), instance('ins-b', '5.1.29')]);
		vi.mocked(restartInstance).mockImplementation(async ({ instanceClient }) => {
			if (targetOf(instanceClient) === 'ins-b') {
				throw new AxiosError('timeout of 60000ms exceeded', AxiosError.ECONNABORTED, {
					method: 'post',
					data: '{"operation":"restart_service"}',
				} as InternalAxiosRequestConfig);
			}
			return { message: 'ok' };
		});

		await save();

		expect(toast.loading).toHaveBeenCalledWith('Could Not Confirm Instance 1 of 2', expect.anything());
		const [title, options] = vi.mocked(toast.error).mock.calls.at(-1)!;
		expect(title).toBe(OUTCOME_UNKNOWN_TITLE);
		expect(options?.description).toBe(
			'Only 1 "RUNNING" instance was confirmed updated of 2 instances. '
				+ describeUnansweredWrites(1),
		);
	});
});

describe('useRollingConfigUpdate cancellation', () => {
	it('does not write or restart an instance when Cancel is clicked while it is being checked', async () => {
		useCluster([instance('ins-a', '5.1.29'), instance('ins-b', '5.1.29')]);
		vi.mocked(getInstanceUserInfo).mockImplementation(async ({ instanceClient }) => {
			events.push(`check ${targetOf(instanceClient)}`);
			cancel();
			return {} as never;
		});

		await save();

		expect(events).toEqual(['check ins-b']);
		expect(toast.error).toHaveBeenCalledWith(
			'Cancelled',
			expect.objectContaining({ description: 'The config update was partially cancelled.' }),
		);
	});
});

describe('useRollingConfigUpdate refreshing the configuration', () => {
	it.each([
		{ cache: 'an older answer', cached: 'before the save' },
		{ cache: 'no answer', cached: undefined },
	])('leaves a read that no page shows to whoever waits for it, with $cache in the cache', async ({ cached }) => {
		useCluster([instance('ins-a', '5.3.0')]);
		const queryClient = new QueryClient();
		const queryKey = ['get_configuration', 'clu-1'];
		queryClient.setQueryData(queryKey, cached);
		let answer: (configuration: string) => void = () => {};
		const read = queryClient.fetchQuery({
			queryKey,
			queryFn: () =>
				new Promise<string>((resolve) => {
					answer = resolve;
				}),
		});
		const { result } = renderHook(() => useRollingConfigUpdate(), { wrapper: wrapper(queryClient) });
		await act(() => result.current.onConfigUpdate(CHANGES));
		answer('after the save');
		expect(await read).toBe('after the save');
	});

	it('gives whoever waits for a read that a page does show the answer of the refresh', async () => {
		useCluster([instance('ins-a', '5.3.0')]);
		const queryClient = new QueryClient();
		const queryKey = ['get_configuration', 'clu-1'];
		queryClient.setQueryData(queryKey, 'before the save');
		const queryFn = vi.fn<() => Promise<string>>()
			.mockReturnValueOnce(new Promise(() => {}))
			.mockResolvedValue('after the save');
		const leavePage = new QueryObserver(queryClient, { queryKey, queryFn, staleTime: Infinity }).subscribe(() => {});
		const read = queryClient.fetchQuery({ queryKey, queryFn });
		const { result } = renderHook(() => useRollingConfigUpdate(), { wrapper: wrapper(queryClient) });
		await act(() => result.current.onConfigUpdate(CHANGES));
		expect(await read).toBe('after the save');
		leavePage();
	});
});

describe('useRollingConfigUpdate when the cluster cannot be loaded', () => {
	it('reports it, changes nothing, and stops pending', async () => {
		vi.mocked(getClusterInfo).mockRejectedValue(new Error('503'));

		const result = await save();

		expect(events).toEqual([]);
		expect(result.current.isPending).toBe(false);
		expect(toast.error).toHaveBeenCalledWith(
			'Error',
			expect.objectContaining({ description: expect.stringContaining('no configuration was changed') }),
		);
	});
});

function cancel() {
	const [, options] = vi.mocked(toast.loading).mock.calls.at(-1)!;
	(options as unknown as { action: { onClick: () => void } }).action.onClick();
}

function notBackAfterRestart(...targets: string[]) {
	vi.mocked(restartInstance).mockImplementation(async ({ instanceClient, onSlowToReturn }) => {
		events.push(`restart ${targetOf(instanceClient)}`);
		if (targets.includes(targetOf(instanceClient))) {
			onSlowToReturn?.();
			throw new RestartUnconfirmedError(new AxiosError('Network Error', AxiosError.ERR_NETWORK));
		}
		return { message: 'Restarting http' };
	});
}

function finalError() {
	const [title, options] = vi.mocked(toast.error).mock.calls.at(-1) ?? [];
	return { title, description: (options as { description?: string } | undefined)?.description };
}

describe('useRollingConfigUpdate, for a member that accepted the restart but was never confirmed back', () => {
	it('stops there rather than update another member, and never says the update failed', async () => {
		useCluster([instance('ins-a', '5.1.29'), instance('ins-b', '5.1.29')]);
		notBackAfterRestart('ins-b');

		await save();

		expect(events).toEqual(['check ins-b', 'write ins-b', 'restart ins-b']);
		expect(toast.loading).toHaveBeenCalledWith(
			'Waiting On Instance 1 of 2',
			expect.objectContaining({ description: "It accepted the restart but isn't back yet." }),
		);
		expect(finalError()).toEqual({
			title: 'Not back yet',
			description: 'Only 0 "RUNNING" instances were confirmed updated of 2 instances. '
				+ "1 instance accepted the restart but couldn't be confirmed back, so it may still be starting. "
				+ '1 other instance was not updated, to keep the cluster available. '
				+ 'Check its status before you restart it again.',
		});
		expect(toast.success).not.toHaveBeenCalled();
	});

	it('still carries on past a member that refused the update, and says it failed', async () => {
		useCluster([instance('ins-a', '5.1.29'), instance('ins-b', '5.1.29')]);
		vi.mocked(setConfiguration).mockImplementation(async ({ instanceClient }) => {
			events.push(`write ${targetOf(instanceClient)}`);
			if (targetOf(instanceClient) === 'ins-b') {
				throw new Error('Invalid configuration');
			}
			return { message: 'ok' };
		});

		await save();

		expect(events).toEqual(['check ins-b', 'write ins-b', 'check ins-a', 'write ins-a', 'restart ins-a']);
		expect(finalError().title).toBe('Error');
		expect(finalError().description).toContain('Failed to fully update cluster.');
	});

	it('names a member that refused the update alongside the one not back', async () => {
		useCluster([instance('ins-a', '5.1.29'), instance('ins-b', '5.1.29'), instance('ins-c', '5.1.29')]);
		vi.mocked(setConfiguration).mockImplementation(async ({ instanceClient }) => {
			events.push(`write ${targetOf(instanceClient)}`);
			if (targetOf(instanceClient) === 'ins-c') {
				throw new Error('Invalid configuration');
			}
			return { message: 'ok' };
		});
		notBackAfterRestart('ins-b');

		await save();

		expect(events).toEqual(['check ins-c', 'write ins-c', 'check ins-b', 'write ins-b', 'restart ins-b']);
		expect(finalError()).toEqual({
			title: 'Not back yet',
			description: 'Only 0 "RUNNING" instances were confirmed updated of 3 instances. '
				+ '1 instance failed to update. '
				+ "1 instance accepted the restart but couldn't be confirmed back, so it may still be starting. "
				+ '1 other instance was not updated, to keep the cluster available. '
				+ 'Check its status before you restart it again.',
		});
	});

	it('never fans the configuration out from a canary that is not back', async () => {
		useCluster([instance('ins-a', '5.2.0'), instance('ins-b', '5.2.0'), instance('ins-c', '5.2.0')]);
		notBackAfterRestart('ins-c');

		await save();

		expect(events).toEqual(['check ins-c', 'write ins-c', 'restart ins-c']);
		expect(finalError().title).toBe('Not back yet');
		expect(finalError().description).not.toContain('may already have the new configuration saved');
	});

	it('stops at a later member that is not back, and says the members it left may have the new configuration', async () => {
		useCluster([instance('ins-a', '5.2.0'), instance('ins-b', '5.2.0'), instance('ins-c', '5.2.0')]);
		vi.mocked(setConfiguration).mockImplementation(async ({ instanceClient, ...changes }) => {
			events.push(`${changes.replicated ? 'replicate' : 'write'} ${targetOf(instanceClient)}`);
			return changes.replicated ? acknowledging('ins-a-repl.example.com', 'ins-b-repl.example.com') : { message: 'ok' };
		});
		notBackAfterRestart('ins-b');

		await save();

		expect(events).toEqual([
			'check ins-c',
			'write ins-c',
			'restart ins-c',
			'replicate ins-c',
			'check ins-b',
			'restart ins-b',
		]);
		expect(finalError()).toEqual({
			title: 'Not back yet',
			description: 'Only 1 "RUNNING" instance was confirmed updated of 3 instances. '
				+ "1 instance accepted the restart but couldn't be confirmed back, so it may still be starting. "
				+ '1 other instance was not updated, to keep the cluster available. '
				+ 'Check its status before you restart it again.\n'
				+ 'Instances that were not restarted may already have the new configuration saved, and will apply it '
				+ 'the next time they restart.',
		});
	});

	it('still says it is not back yet when Cancel is clicked while waiting on it', async () => {
		useCluster([instance('ins-a', '5.1.29'), instance('ins-b', '5.1.29')]);
		vi.mocked(restartInstance).mockImplementation(async ({ instanceClient, onSlowToReturn }) => {
			events.push(`restart ${targetOf(instanceClient)}`);
			onSlowToReturn?.();
			cancel();
			throw new RestartUnconfirmedError(new AxiosError('Network Error', AxiosError.ERR_NETWORK));
		});

		await save();

		expect(events).toEqual(['check ins-b', 'write ins-b', 'restart ins-b']);
		expect(finalError().title).toBe('Not back yet');
		expect(vi.mocked(toast.error).mock.calls.map(([title]) => title)).not.toContain('Cancelled');
	});

	it('names the members a Cancel left alone, beside the warning, after a restart that got no verdict', async () => {
		useCluster([instance('ins-a', '5.1.29'), instance('ins-b', '5.1.29')]);
		vi.mocked(restartInstance).mockImplementation(async ({ instanceClient }) => {
			events.push(`restart ${targetOf(instanceClient)}`);
			cancel();
			throw new AxiosError('timeout of 60000ms exceeded', AxiosError.ECONNABORTED, {
				method: 'post',
				data: '{"operation":"restart_service"}',
			} as InternalAxiosRequestConfig);
		});

		await save();

		expect(events).toEqual(['check ins-b', 'write ins-b', 'restart ins-b']);
		expect(finalError()).toEqual({
			title: OUTCOME_UNKNOWN_TITLE,
			description: 'Only 0 "RUNNING" instances were confirmed updated of 2 instances. '
				+ `${describeUnansweredWrites(1)} `
				+ '1 other instance was not updated: Cancel stopped it there.',
		});
	});

	it('stops at a member whose restart got no verdict when Studio cannot confirm it came back either', async () => {
		useCluster([instance('ins-a', '5.1.29'), instance('ins-b', '5.1.29')]);
		vi.mocked(restartInstance).mockImplementation(async ({ instanceClient }) => {
			events.push(`restart ${targetOf(instanceClient)}`);
			throw new AxiosError('timeout of 60000ms exceeded', AxiosError.ECONNABORTED, {
				method: 'post',
				data: '{"operation":"restart_service"}',
			} as InternalAxiosRequestConfig);
		});
		vi.mocked(waitUntilAnsweringAfterRestart).mockRejectedValueOnce(new Error('timeout of 3000ms exceeded'));

		await save();

		expect(events).toEqual(['check ins-b', 'write ins-b', 'restart ins-b']);
		expect(finalError()).toEqual({
			title: OUTCOME_UNKNOWN_TITLE,
			description: 'Only 0 "RUNNING" instances were confirmed updated of 2 instances. '
				+ `${describeUnansweredWrites(1)} `
				+ "Studio couldn't confirm it came back either, so it may still be starting. "
				+ '1 other instance was not updated, to keep the cluster available. '
				+ 'Check its status before you restart it again.',
		});
	});

	it('does not wait on a member whose configuration write got no verdict, since nothing restarted it', async () => {
		useCluster([instance('ins-a', '5.1.29'), instance('ins-b', '5.1.29')]);
		vi.mocked(setConfiguration).mockImplementation(async ({ instanceClient }) => {
			events.push(`write ${targetOf(instanceClient)}`);
			if (targetOf(instanceClient) === 'ins-b') {
				throw new AxiosError('timeout of 60000ms exceeded', AxiosError.ECONNABORTED, {
					method: 'post',
					data: '{"operation":"set_configuration"}',
				} as InternalAxiosRequestConfig);
			}
			return { message: 'ok' };
		});

		await save();

		expect(waitUntilAnsweringAfterRestart).not.toHaveBeenCalled();
		expect(events).toEqual(['check ins-b', 'write ins-b', 'check ins-a', 'write ins-a', 'restart ins-a']);
	});

	it('honors a Cancel clicked during the configuration write before restarting, and says it may be pending', async () => {
		useCluster([instance('ins-a', '5.1.29'), instance('ins-b', '5.1.29')]);
		vi.mocked(setConfiguration).mockImplementation(async ({ instanceClient }) => {
			events.push(`write ${targetOf(instanceClient)}`);
			cancel();
			return { message: 'ok' };
		});

		await save();

		expect(events).toEqual(['check ins-b', 'write ins-b']);
		expect(finalError()).toEqual({
			title: 'Cancelled',
			description: 'The config update was partially cancelled. Instances that were not restarted may already '
				+ 'have the new configuration saved, and will apply it the next time they restart.',
		});
	});

	it('brings its waiting toast back without a second Cancel once Cancel was clicked', async () => {
		useCluster([instance('ins-a', '5.1.29'), instance('ins-b', '5.1.29')]);
		vi.mocked(restartInstance).mockImplementation(async ({ instanceClient, onSlowToReturn }) => {
			events.push(`restart ${targetOf(instanceClient)}`);
			cancel();
			onSlowToReturn?.();
			return { message: 'Restarting http' };
		});

		await save();

		const [, options] = vi.mocked(toast.loading).mock.calls.find(([title]) => title === 'Waiting On Instance 1 of 2')!;
		expect(options).not.toHaveProperty('action');
		expect(options?.description).toContain('Cancelled: no other instance will be updated.');
	});

	it('brings back none of its later toasts with a second Cancel once Cancel was clicked', async () => {
		useCluster([instance('ins-a', '5.1.29'), instance('ins-b', '5.1.29')]);
		vi.mocked(restartInstance).mockImplementation(async ({ instanceClient }) => {
			events.push(`restart ${targetOf(instanceClient)}`);
			cancel();
			throw new AxiosError('timeout of 60000ms exceeded', AxiosError.ECONNABORTED, {
				method: 'post',
				data: '{"operation":"restart_service"}',
			} as InternalAxiosRequestConfig);
		});

		await save();

		const afterCancel = vi.mocked(toast.loading).mock.calls.filter(([title]) =>
			title === 'Could Not Confirm Instance 1 of 2'
		);
		expect(afterCancel).toHaveLength(2);
		for (const [, options] of afterCancel) {
			expect(options).not.toHaveProperty('action');
			expect(options?.description).toContain('Cancelled: no other instance will be updated.');
		}
		expect(events).toEqual(['check ins-b', 'write ins-b', 'restart ins-b']);
	});

	it('keeps the pending-configuration note when Cancel lands while waiting on a member after the fan-out', async () => {
		useCluster([instance('ins-a', '5.2.0'), instance('ins-b', '5.2.0')]);
		vi.mocked(setConfiguration).mockImplementation(async ({ instanceClient, ...changes }) => {
			events.push(`${changes.replicated ? 'replicate' : 'write'} ${targetOf(instanceClient)}`);
			return changes.replicated ? acknowledging('ins-a-repl.example.com') : { message: 'ok' };
		});
		vi.mocked(restartInstance).mockImplementation(async ({ instanceClient, onSlowToReturn }) => {
			events.push(`restart ${targetOf(instanceClient)}`);
			if (targetOf(instanceClient) === 'ins-a') {
				onSlowToReturn?.();
				cancel();
				throw new RestartUnconfirmedError(new AxiosError('Network Error', AxiosError.ERR_NETWORK));
			}
			return { message: 'Restarting http' };
		});

		await save();

		expect(events).toEqual([
			'check ins-b',
			'write ins-b',
			'restart ins-b',
			'replicate ins-b',
			'check ins-a',
			'restart ins-a',
		]);
		expect(finalError().title).toBe('Not back yet');
		expect(finalError().description).toContain('may already have the new configuration saved');
	});
});

describe('useRollingConfigUpdate restart operation', () => {
	const operationsSent = () => vi.mocked(restartInstance).mock.calls.map(([{ operation }]) => operation);

	it('restarts only the HTTP workers unless asked otherwise', async () => {
		useCluster([instance('ins-a', '5.1.0'), instance('ins-b', '5.1.0')]);

		await save();

		expect(operationsSent()).toEqual(['restart_service', 'restart_service']);
	});

	it('sends a full restart to every member when asked for one', async () => {
		useCluster([instance('ins-a', '5.1.0'), instance('ins-b', '5.1.0')]);

		await save({ restartOperation: 'restart' });

		expect(operationsSent()).toEqual(['restart', 'restart']);
		expect(vi.mocked(toast.success)).toHaveBeenCalled();
	});
});

describe('useRollingConfigUpdate restart tracking', () => {
	function watchMarks(...entityIds: string[]) {
		const seen: string[] = [];
		const record = (step: string) =>
			seen.push(`${step}: ${entityIds.map(id => `${id}=${getRestartState(id)?.reach ?? 'up'}`).join(' ')}`);
		vi.mocked(setConfiguration).mockImplementation(async ({ instanceClient }) => {
			record(`write ${targetOf(instanceClient)}`);
			return { message: 'ok' };
		});
		vi.mocked(restartInstance).mockImplementation(async ({ instanceClient }) => {
			record(`restart ${targetOf(instanceClient)}`);
			await Promise.resolve();
			record(`back ${targetOf(instanceClient)}`);
			return { message: 'ok' };
		});
		vi.mocked(waitUntilAnsweringAfterRestart).mockImplementation(async ({ instanceClient }) => {
			record(`wait ${targetOf(instanceClient)}`);
		});
		return { seen, record };
	}

	afterEach(() => {
		for (const id of ['clu-1', 'ins-a', 'ins-b', 'ins-1']) {
			expect(getRestartState(id), `${id} is still marked`).toBeUndefined();
		}
	});

	it('marks a cluster rolling, and each member down only while it restarts, for a full restart', async () => {
		useCluster([instance('ins-a', '5.1.0'), instance('ins-b', '5.1.0')]);
		const { seen } = watchMarks('clu-1', 'ins-a', 'ins-b');

		await save({ restartOperation: 'restart' });

		expect(seen).toEqual([
			'write ins-b: clu-1=rolling ins-a=up ins-b=up',
			'restart ins-b: clu-1=rolling ins-a=up ins-b=down',
			'back ins-b: clu-1=rolling ins-a=up ins-b=down',
			'write ins-a: clu-1=rolling ins-a=up ins-b=up',
			'restart ins-a: clu-1=rolling ins-a=down ins-b=up',
			'back ins-a: clu-1=rolling ins-a=down ins-b=up',
		]);
	});

	it('marks a one-member cluster down, since nothing else can answer for it', async () => {
		useCluster([instance('ins-a', '5.1.0')]);
		const { seen } = watchMarks('clu-1', 'ins-a');

		await save({ restartOperation: 'restart' });

		expect(seen).toEqual([
			'write ins-a: clu-1=down ins-a=up',
			'restart ins-a: clu-1=down ins-a=down',
			'back ins-a: clu-1=down ins-a=down',
		]);
	});

	it('marks the cluster down while it restarts the only member still answering', async () => {
		useCluster([instance('ins-a', '5.1.0'), instance('ins-b', '5.1.0')]);
		const { seen } = watchMarks('clu-1', 'ins-a', 'ins-b');
		vi.mocked(getInstanceUserInfo).mockImplementation(async ({ instanceClient }) => {
			if (targetOf(instanceClient) === 'ins-b') {
				throw new Error('connect ECONNREFUSED');
			}
			return {} as never;
		});

		await save({ restartOperation: 'restart' });

		expect(seen).toEqual([
			'write ins-a: clu-1=rolling ins-a=up ins-b=up',
			'restart ins-a: clu-1=down ins-a=down ins-b=up',
			'back ins-a: clu-1=down ins-a=down ins-b=up',
		]);
	});

	it('marks a single instance down while it restarts', async () => {
		operationsParams.current = { entityType: 'instance', entityId: 'ins-1', instanceClient: { target: 'ins-1' } };
		const { seen } = watchMarks('ins-1');

		await save({ restartOperation: 'restart' });

		expect(seen).toEqual(['write ins-1: ins-1=up', 'restart ins-1: ins-1=down', 'back ins-1: ins-1=down']);
	});

	it('keeps a member marked until it answers again after a restart that got no verdict', async () => {
		useCluster([instance('ins-a', '5.1.0'), instance('ins-b', '5.1.0')]);
		const { seen, record } = watchMarks('ins-a', 'ins-b');
		vi.mocked(restartInstance).mockImplementationOnce(async ({ instanceClient }) => {
			record(`restart ${targetOf(instanceClient)}`);
			throw new AxiosError('timeout of 60000ms exceeded', AxiosError.ECONNABORTED, {
				method: 'post',
				data: '{"operation":"restart"}',
			} as InternalAxiosRequestConfig);
		});

		await save({ restartOperation: 'restart' });

		expect(seen).toEqual([
			'write ins-b: ins-a=up ins-b=up',
			'restart ins-b: ins-a=up ins-b=down',
			'wait ins-b: ins-a=up ins-b=down',
			'write ins-a: ins-a=up ins-b=up',
			'restart ins-a: ins-a=down ins-b=up',
			'back ins-a: ins-a=down ins-b=up',
		]);
	});

	it('marks nothing for a restart of the HTTP workers, which keeps the operations API answering', async () => {
		useCluster([instance('ins-a', '5.1.0'), instance('ins-b', '5.1.0')]);
		const { seen } = watchMarks('clu-1', 'ins-a', 'ins-b');

		await save();

		expect(seen).toHaveLength(6);
		expect(seen.every(step => step.endsWith('clu-1=up ins-a=up ins-b=up'))).toBe(true);
	});

	it('marks nothing once cancelled while the cluster is looked up', async () => {
		const marked = vi.fn();
		const stopWatching = subscribeToRestarts(marked);
		vi.mocked(getClusterInfo).mockImplementationOnce(async () => {
			cancel();
			return { id: 'clu-1', instances: [instance('ins-a', '5.1.0')] } as Cluster;
		});

		await save({ restartOperation: 'restart' });
		stopWatching();

		expect(finalError().title).toBe('Cancelled');
		expect(marked).not.toHaveBeenCalled();
	});

	it('checks each member past the restart gate, so one central manager reports as restarting fails fast', async () => {
		useCluster([instance('ins-a', '5.1.0'), instance('ins-b', '5.1.0')]);

		await save({ restartOperation: 'restart' });

		expect(vi.mocked(getInstanceUserInfo).mock.calls.map(([config]) => config.skipRestartGate)).toEqual([true, true]);
	});
});

describe('useRollingConfigUpdate with settings worked out for each instance', () => {
	let lists: Record<string, string[]>;

	async function saveEach(params?: Parameters<typeof useRollingConfigUpdate>[0]) {
		const { result } = renderHook(() => useRollingConfigUpdate(params), { wrapper: wrapper() });
		await act(async () =>
			result.current.onConfigUpdate((configuration) => {
				const { list } = configuration as unknown as { list: string[] };
				return { list: [...list, 'studio'] };
			})
		);
	}

	beforeEach(() => {
		lists = { 'ins-a': ['a'], 'ins-b': ['b'], 'ins-c': ['c'] };
		vi.mocked(readConfiguration).mockImplementation(async ({ instanceClient }) => {
			events.push(`read ${targetOf(instanceClient)}`);
			return { list: lists[targetOf(instanceClient)] } as never;
		});
		vi.mocked(setConfiguration).mockImplementation(async ({ instanceClient, ...changes }) => {
			const { list, replicated } = changes as { list: string[]; replicated?: boolean };
			events.push(`${replicated ? 'replicate' : 'write'} ${targetOf(instanceClient)}: ${list}`);
			lists[targetOf(instanceClient)] = list;
			return { message: 'ok' };
		});
		// A version that fans a plain save out.
		useCluster([
			instance('ins-a', '5.4.6', { name: 'us-east' }),
			instance('ins-b', '5.4.6'),
			instance('ins-c', '5.4.6'),
		]);
	});

	it('reads every instance before it writes any, then again before each write, and never fans one out', async () => {
		await saveEach();

		expect(events).toEqual([
			'read ins-c',
			'read ins-b',
			'read ins-a',
			'read ins-c',
			'write ins-c: c,studio',
			'restart ins-c',
			'read ins-b',
			'write ins-b: b,studio',
			'restart ins-b',
			'read ins-a',
			'write ins-a: a,studio',
			'restart ins-a',
		]);
		expect(toast.success).toHaveBeenCalled();
	});

	it('reads a lone instance once, and names none when it cannot', async () => {
		operationsParams.current = { entityType: 'instance', entityId: 'ins-a', instanceClient: { target: 'ins-a' } };
		await saveEach();
		expect(events).toEqual(['read ins-a', 'write ins-a: a,studio', 'restart ins-a']);

		vi.mocked(readConfiguration).mockRejectedValue(new AxiosError('Network Error', AxiosError.ERR_NETWORK));
		await saveEach();
		expect(events).toHaveLength(3);
		expect(finalError().description).toBe(
			'Checking the current configuration failed, so nothing was changed.\nNetwork Error',
		);
	});

	it('keeps what was saved on an instance while an earlier one restarted', async () => {
		vi.mocked(restartInstance).mockImplementationOnce(async () => {
			lists['ins-a'].push('late');
			return { message: 'ok' };
		});

		await saveEach();

		expect(lists['ins-a']).toEqual(['a', 'late', 'studio']);
	});

	it('writes nothing when instances cannot be read, and names each with its reason', async () => {
		vi.mocked(readConfiguration).mockImplementation(async ({ instanceClient }) => {
			if (targetOf(instanceClient) === 'ins-c') { return { list: [] } as never; }
			throw new AxiosError(`${targetOf(instanceClient)} is down`, AxiosError.ERR_NETWORK);
		});

		await saveEach();

		expect(events).toEqual([]);
		expect(finalError()).toEqual({
			title: 'Error',
			description: 'Checking the current configuration failed, so nothing was changed.\n'
				+ 'ins-b.example.com: ins-b is down\nus-east: ins-a is down',
		});
	});

	function onRead(at: number, answer: () => Promise<never>) {
		let reads = 0;
		vi.mocked(readConfiguration).mockImplementation(async () => {
			reads += 1;
			return reads === at ? answer() : { list: [] } as never;
		});
	}

	it('still changes nothing when an instance stops answering before the first write', async () => {
		onRead(4, () => Promise.reject(new Error('ins-c is down')));

		await saveEach();

		expect(setConfiguration).not.toHaveBeenCalled();
		expect(finalError().description).toBe(
			'Checking the current configuration failed, so nothing was changed.\nins-c.example.com: ins-c is down',
		);
	});

	it.each([
		{
			name: 'changes nothing more when the first instance refused its settings',
			failure: new AxiosError('Request failed with status code 409', AxiosError.ERR_BAD_REQUEST, undefined, undefined, {
				status: 409,
				data: { error: 'HARPER_SET_CONFIG defines it' },
			} as never),
			last: ['a'],
			description: 'Checking the current configuration failed, so nothing was changed.\n'
				+ 'ins-b.example.com: ins-b is down\nHarper refused the change: HARPER_SET_CONFIG defines it',
			refusals: [['HARPER_SET_CONFIG defines it']],
		},
		{
			name: 'changes nothing more when the first instance did not accept who sent them',
			failure: new AxiosError('Forbidden', AxiosError.ERR_BAD_REQUEST, undefined, undefined, { status: 403 } as never),
			last: ['a'],
			description:
				'Checking the current configuration failed, so nothing was changed.\nins-b.example.com: ins-b is down',
			refusals: [],
		},
		{
			name: 'changes nothing more when the first instance was restarting, so nothing was sent',
			failure: new AxiosError('This instance is restarting.', RESTARTING_ERROR_CODE),
			last: ['a'],
			description:
				'Checking the current configuration failed, so nothing was changed.\nins-b.example.com: ins-b is down',
			refusals: [],
		},
		{
			name: 'carries on when the first instance failed while it saved its settings',
			failure: new AxiosError(
				'Server Error',
				AxiosError.ERR_BAD_RESPONSE,
				undefined,
				undefined,
				{ status: 500 } as never,
			),
			last: ['a', 'studio'],
			description: expect.stringContaining('\nins-b.example.com: ins-b is down'),
			refusals: [],
		},
		{
			name: 'carries on when the first instance may have saved its settings',
			failure: new AxiosError('timeout of 60000ms exceeded', AxiosError.ECONNABORTED, {
				method: 'post',
				data: { operation: 'set_configuration' },
			} as InternalAxiosRequestConfig),
			last: ['a', 'studio'],
			description: expect.stringContaining('\nins-b.example.com: ins-b is down'),
			refusals: [],
		},
	])('$name and the next one cannot be read', async ({ failure, last, description, refusals }) => {
		const onRefused = vi.fn();
		vi.mocked(setConfiguration).mockImplementationOnce(async () => {
			vi.mocked(readConfiguration).mockRejectedValueOnce(new Error('ins-b is down'));
			throw failure;
		});

		await saveEach({ onRefused });

		expect(lists).toEqual({ 'ins-a': last, 'ins-b': ['b'], 'ins-c': ['c'] });
		expect(finalError().description).toEqual(description);
		expect(onRefused.mock.calls).toEqual(refusals);
	});

	it('never reports a restart that was not confirmed as a failed check', async () => {
		notBackAfterRestart('ins-c');

		await saveEach();

		expect(finalError().title).toBe('Not back yet');
		expect(finalError().description).not.toContain('ins-c.example.com');
	});

	function stopAnsweringOnceOneIsSaved() {
		vi.mocked(restartInstance).mockImplementationOnce(async () => {
			vi.mocked(readConfiguration).mockRejectedValueOnce(
				new AxiosError(
					'Network Error',
					AxiosError.ERR_NETWORK,
					{ method: 'post', data: { operation: 'get_configuration' } } as InternalAxiosRequestConfig,
				),
			);
			return { message: 'ok' };
		});
	}

	it('says why it left an instance as it was when the save is then cancelled', async () => {
		stopAnsweringOnceOneIsSaved();
		vi.mocked(sleep).mockImplementationOnce(async () => cancel());

		await saveEach();

		expect(lists).toEqual({ 'ins-a': ['a'], 'ins-b': ['b'], 'ins-c': ['c', 'studio'] });
		expect(finalError()).toEqual({
			title: 'Cancelled',
			description: 'The config update was partially cancelled.\nins-b.example.com: Network Error',
		});
	});

	it('carries on past an instance that stops answering once others were saved, and says why it was not updated', async () => {
		stopAnsweringOnceOneIsSaved();

		await saveEach();

		expect(lists).toEqual({ 'ins-a': ['a', 'studio'], 'ins-b': ['b'], 'ins-c': ['c', 'studio'] });
		expect(finalError().description).toBe(
			'Failed to fully update cluster.\n'
				+ 'Only 2 "RUNNING" instances were restarted of 3 instances.\n'
				+ 'ins-b.example.com: Network Error',
		);
	});

	it('reads nothing once cancelled while it looks the instances up', async () => {
		vi.mocked(getClusterInfo).mockImplementationOnce(async () => {
			cancel();
			return { id: 'clu-1', instances: [instance('ins-a', '5.4.6')] } as Cluster;
		});

		await saveEach();

		expect(events).toEqual([]);
		expect(finalError().title).toBe('Cancelled');
	});

	it.each([
		{ name: 'a read that then answers', at: 1, answer: async () => ({ list: [] }) as never },
		{ name: 'a read that then fails', at: 1, answer: () => Promise.reject(new Error('ins-c is down')) },
		{
			name: 'the read before a write, which then fails',
			at: 4,
			answer: () => Promise.reject(new Error('ins-c is down')),
		},
	])('writes nothing, and reads as cancelled, once cancelled during $name', async ({ at, answer }) => {
		onRead(at, () => {
			cancel();
			return answer();
		});

		await saveEach();

		expect(setConfiguration).not.toHaveBeenCalled();
		expect(finalError()).toEqual({
			title: 'Cancelled',
			description: 'The config update was partially cancelled.',
		});
		expect(sleep).not.toHaveBeenCalled();
	});

	it('works out no settings once cancelled during a read that then answers', async () => {
		const list = vi.fn(() => []);
		onRead(1, async () => {
			cancel();
			return Object.defineProperty({}, 'list', { get: list }) as never;
		});

		await saveEach();

		expect(list).not.toHaveBeenCalled();
	});

	it.each([
		{ name: 'the first read', at: 1 },
		{ name: 'the read before a write', at: 4 },
	])('ends at once when cancelled while $name is still waiting for its answer', async ({ at }) => {
		onRead(at, () => {
			setTimeout(cancel);
			return new Promise(() => {});
		});

		await saveEach();

		expect(setConfiguration).not.toHaveBeenCalled();
		expect(finalError().title).toBe('Cancelled');
		expect(vi.mocked(readConfiguration).mock.lastCall?.[0].signal?.aborted).toBe(true);
	});

	it('reads past the restart gate, so a member central manager reports as restarting cannot stall the save', async () => {
		await saveEach();

		expect(vi.mocked(readConfiguration).mock.calls.every(([config]) => config.skipRestartGate)).toBe(true);
	});
});
