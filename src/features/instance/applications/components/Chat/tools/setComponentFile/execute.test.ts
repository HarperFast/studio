import { setComponentFile } from '@/integrations/api/instance/applications/setComponentFile';
import { queryClient } from '@/react-query/queryClient';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ExecuteParams } from '../../types/executeParams';
import { execute } from './execute';

vi.mock('@/integrations/api/instance/applications/setComponentFile', () => ({ setComponentFile: vi.fn() }));

const instanceClientParams = { entityType: 'instance', entityId: 'ins-1' } as ExecuteParams['instanceClientParams'];
const schemasKey = ['ins-1', 'component-schemas'];

function write(path: string) {
	const payload = 'type Thing @table { id: ID @primaryKey }';
	return execute({ input: { path, payload, encoding: 'utf8' }, instanceClientParams, baseURL: null, params: {} });
}

afterEach(() => {
	queryClient.clear();
	vi.clearAllMocks();
});

describe("the assistant's setComponentFile tool", () => {
	it("marks Browse's schemas stale after it writes a schema file, and not after any other file", async () => {
		vi.mocked(setComponentFile).mockResolvedValue({ message: 'Successfully set component' });
		queryClient.setQueryData(schemasKey, []);

		await expect(write('app/resources.js')).resolves.toMatchObject({ success: true });
		await new Promise(resolve => setTimeout(resolve));
		expect(queryClient.getQueryState(schemasKey)?.isInvalidated).toBe(false);

		await expect(write('app/schemas/thing.graphql')).resolves.toMatchObject({ success: true });
		await vi.waitFor(() => expect(queryClient.getQueryState(schemasKey)?.isInvalidated).toBe(true));
	});

	it("marks Browse's schemas stale after a schema write fails, since it may still land", async () => {
		vi.mocked(setComponentFile).mockRejectedValue(new Error('timeout of 300000ms exceeded'));
		queryClient.setQueryData(schemasKey, []);

		await expect(write('app/schemas/thing.graphql')).resolves.toMatchObject({ success: false });

		await vi.waitFor(() => expect(queryClient.getQueryState(schemasKey)?.isInvalidated).toBe(true));
	});
});
