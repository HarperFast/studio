import { setComponentFileHeld } from '@/features/instance/applications/lib/holdForWrite';
import { emitToListeners } from '@/lib/events/listener';
import { queryClient } from '@/react-query/queryClient';
import { inputSchema } from '@harperfast/agent-tools/tools/setComponentFile/inputSchema';
import { z } from 'zod';
import { ExecuteParams } from '../../types/executeParams';
import { describeToolError } from '../describeToolError';
import { protectedEnvWriteRefusal } from '../protectedEnvFile';
import { Output } from './output';

export async function execute(
	{ input: { path, encoding, payload }, instanceClientParams }: ExecuteParams<z.infer<typeof inputSchema>>,
): Promise<Output> {
	try {
		const refusal = await protectedEnvWriteRefusal(instanceClientParams, path);
		if (refusal) {
			return { success: false, message: refusal };
		}
		const parts = path.split('/');
		const project = parts.shift()!;
		const file = parts.join('/');
		// Waits out a rename of the path, or of a folder, in any tab: the folder's drop would take the file.
		const data = await setComponentFileHeld({ ...instanceClientParams, file, project, payload, encoding });

		await queryClient.invalidateQueries({
			queryKey: [instanceClientParams.entityId, 'get_component_file', project, file],
		});
		emitToListeners('ReloadApplicationRootEntries', true);

		return {
			success: true,
			data,
		};
	} catch (err) {
		return {
			success: false,
			message: `Error: ${describeToolError(err)}`,
		};
	}
}
