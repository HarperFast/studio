/** @vitest-environment jsdom */
import { getInstanceClient } from '@/config/getInstanceClient';
import { OFFLINE_MESSAGE, OfflineError } from '@/integrations/api/offlineError';
import { ReplicationFailedError } from '@/integrations/api/replication';
import { UNANSWERED_WRITE_MESSAGE } from '@/integrations/api/unansweredWrite';
import { emitToListeners } from '@/lib/events/listener';
import { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExecuteParams } from '../types/executeParams';
import { execute as createApp } from './createApp/execute';
import { describeToolError, REPLICATION_FAILED_ADVICE } from './describeToolError';

vi.mock('@/lib/events/listener', () => ({ emitToListeners: vi.fn() }));
vi.mock('sonner', () => ({
	toast: { loading: vi.fn(() => 'tool-toast'), error: vi.fn(), success: vi.fn() },
}));

const CREATED_BUT_RESTART = 'Error: App "my-app" was created, but the restart that loads it didn\'t complete cleanly:';
const PEER_FAILURE = 'Failed to replicate to 1 of 2 peer nodes:\nnode-3: Error: Operation timed out';

beforeEach(() => {
	vi.clearAllMocks();
});

describe('describeToolError', () => {
	it('tells the model a write that failed to replicate may have taken effect, after the peers it names', () => {
		const described = describeToolError(new ReplicationFailedError(PEER_FAILURE));

		expect(described).toBe(`${PEER_FAILURE}\n${REPLICATION_FAILED_ADVICE}`);
	});

	it('keeps the unknown-outcome text for an unanswered write', () => {
		const config = { method: 'post', data: JSON.stringify({ operation: 'insert' }) } as InternalAxiosRequestConfig;
		const unanswered = new AxiosError('timeout of 60000ms exceeded', AxiosError.ECONNABORTED, config);

		expect(describeToolError(unanswered)).toBe(UNANSWERED_WRITE_MESSAGE);
	});

	it('reads anything else as a plain failure, even text that looks like a replication failure', () => {
		expect(describeToolError(PEER_FAILURE)).toBe(PEER_FAILURE);
		expect(describeToolError(new Error('Component my-app already exists'))).toBe(
			'Error: Component my-app already exists',
		);
	});

	it('says a write tried offline is offline, without an error’s name', () => {
		expect(describeToolError(new OfflineError(undefined))).toBe(OFFLINE_MESSAGE);
	});
});

describe('a chat tool whose write failed to replicate, through a real instance client', () => {
	type Answer = { status: number; data: unknown } | ((config: InternalAxiosRequestConfig) => never);

	function clusterClient(answers: Record<string, Answer>) {
		const operations: string[] = [];
		const instanceClient = getInstanceClient({ id: 'cl-123', operationsUrl: 'https://cl-123.example.com:9925/' });
		instanceClient.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
			const { operation } = JSON.parse(config.data as string) as { operation: string };
			operations.push(operation);
			const answer = answers[operation];
			if (!answer) {
				throw new Error(`unexpected ${operation}`);
			}
			return typeof answer === 'function' ? answer(config) : { ...answer, statusText: 'OK', headers: {}, config };
		};
		const params: ExecuteParams<{ name: string; type: 'vanilla' }> = {
			input: { name: 'My App', type: 'vanilla' },
			instanceClientParams: { instanceClient, entityId: 'cl-123', entityType: 'cluster' },
			baseURL: 'https://cl-123.example.com',
			params: {},
		};
		return { operations, params };
	}

	const applied = (message: string) => ({
		status: 200,
		data: { message, replicated: [{ node: 'node-2', message, requestId: 1 }] },
	});
	const peerTimedOut = (message: string) => ({
		status: 200,
		data: {
			message,
			replicated: [
				{ node: 'node-2', message, requestId: 1 },
				{ node: 'node-3', reason: 'Error: Operation timed out', status: 'failed' },
			],
		},
	});

	it('says an add some peers missed may have taken effect, and stops before restarting', async () => {
		const { operations, params } = clusterClient({ add_component: peerTimedOut('Successfully added project: my-app') });

		const output = await createApp(params);

		expect(output).toEqual({ success: false, message: `Error: ${PEER_FAILURE}\n${REPLICATION_FAILED_ADVICE}` });
		expect(operations).toEqual(['add_component']);
		expect(emitToListeners).toHaveBeenCalledWith('ReloadApplicationRootEntries', true);
		expect(toast.error).toHaveBeenCalledOnce();
		expect(toast.error).toHaveBeenCalledWith('Failed to replicate to 1 of 2 peer nodes', {
			id: 'tool-toast',
			description: '\nnode-3: Error: Operation timed out',
			duration: 10_000,
		});
	});

	it('says the app was created when only its restart failed to replicate', async () => {
		const { operations, params } = clusterClient({
			add_component: applied('Successfully added project: my-app'),
			restart_service: peerTimedOut('Restarting http'),
		});

		const output = await createApp(params);

		expect(output).toEqual({
			success: false,
			message: `${CREATED_BUT_RESTART} ${PEER_FAILURE}\n${REPLICATION_FAILED_ADVICE}`,
		});
		expect(operations).toEqual(['add_component', 'restart_service']);
	});

	it('never calls a restart that got no answer failed, and still says the app was created', async () => {
		const { operations, params } = clusterClient({
			add_component: applied('Successfully added project: my-app'),
			restart_service: config => {
				throw new AxiosError('timeout of 60000ms exceeded', AxiosError.ECONNABORTED, config);
			},
		});

		const output = await createApp(params);

		expect(output).toEqual({ success: false, message: `${CREATED_BUT_RESTART} ${UNANSWERED_WRITE_MESSAGE}` });
		expect(operations).toEqual(['add_component', 'restart_service']);
	});
});
