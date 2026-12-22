import { addComponent } from '@/integrations/api/instance/applications/addComponent';
import { restartInstance } from '@/integrations/api/instance/status/restartInstance';
import { queryClient } from '@/react-query/queryClient';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ExecuteParams } from '../../types/executeParams';
import { execute } from './execute';

vi.mock('@/integrations/api/instance/applications/addComponent', () => ({ addComponent: vi.fn() }));
vi.mock('@/integrations/api/instance/status/restartInstance', () => ({ restartInstance: vi.fn() }));

const instanceClientParams = { entityType: 'instance', entityId: 'ins-1' } as ExecuteParams['instanceClientParams'];
const schemasKey = ['ins-1', 'component-schemas'];
const isStale = () => queryClient.getQueryState(schemasKey)?.isInvalidated;

function create() {
	return execute({ input: { name: 'shop', type: 'vanilla' }, instanceClientParams, baseURL: null, params: {} });
}

afterEach(() => {
	queryClient.clear();
	vi.clearAllMocks();
});

describe("the assistant's createApp tool", () => {
	it("marks Browse's schemas stale again once the restart that loads the app settles", async () => {
		vi.mocked(addComponent).mockResolvedValue({ message: 'Successfully added project: shop' });
		let finishRestart!: () => void;
		vi.mocked(restartInstance).mockReturnValue(
			new Promise((resolve) => (finishRestart = () => resolve({ message: 'Restarting' }))),
		);
		queryClient.setQueryData(schemasKey, []);

		const created = create();
		await vi.waitFor(() => expect(restartInstance).toHaveBeenCalled());
		// What a reread during the restart caches: it couldn't reach the instance.
		queryClient.setQueryData(schemasKey, []);
		expect(isStale()).toBe(false);

		finishRestart();

		await expect(created).resolves.toMatchObject({ success: true });
		await vi.waitFor(() => expect(isStale()).toBe(true));
	});

	it("marks Browse's schemas stale when the add fails, since it may still have happened", async () => {
		vi.mocked(addComponent).mockRejectedValue(new Error('timeout of 300000ms exceeded'));
		queryClient.setQueryData(schemasKey, []);

		await expect(create()).resolves.toMatchObject({ success: false });

		await vi.waitFor(() => expect(isStale()).toBe(true));
		expect(restartInstance).not.toHaveBeenCalled();
	});
});
