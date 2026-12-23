import {
	setComponentFile,
	type SetComponentFileRequest,
} from '@/integrations/api/instance/applications/setComponentFile';
import { queryClient } from '@/react-query/queryClient';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setComponentFileHeld } from './holdForWrite';

vi.mock('@/integrations/api/instance/applications/setComponentFile', () => ({ setComponentFile: vi.fn() }));

const schemasKey = ['ins-1', 'component-schemas'];
const isStale = () => queryClient.getQueryState(schemasKey)?.isInvalidated;

function write(file: string) {
	queryClient.setQueryData(schemasKey, []);
	return setComponentFileHeld({ entityId: 'ins-1', project: 'shop', file, payload: '' } as SetComponentFileRequest);
}

afterEach(() => {
	queryClient.clear();
	vi.clearAllMocks();
});

describe('setComponentFileHeld', () => {
	it.each([
		['answered', () => vi.mocked(setComponentFile).mockResolvedValue({ message: 'Successfully set component' })],
		['failed', () => vi.mocked(setComponentFile).mockRejectedValue(new Error('timeout of 300000ms exceeded'))],
	])("marks Browse's schemas stale once an upload or new schema file is %s", async (_, settle) => {
		settle();

		await write('schemas/thing.graphql').catch(() => undefined);

		await vi.waitFor(() => expect(isStale()).toBe(true));
	});

	it('leaves them for any other file', async () => {
		vi.mocked(setComponentFile).mockResolvedValue({ message: 'Successfully set component' });

		await write('resources.js');
		await new Promise(resolve => setTimeout(resolve));

		expect(isStale()).toBe(false);
	});
});
