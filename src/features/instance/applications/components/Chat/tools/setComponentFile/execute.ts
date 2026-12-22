import { holdForWrite } from '@/features/instance/applications/lib/holdForWrite';
import { plainPath } from '@/features/instance/applications/lib/plainPath';
import { invalidateComponentSchemas, isSchemaFile } from '@/features/instance/databases/functions/schemaRelationships';
import { setComponentFile } from '@/integrations/api/instance/applications/setComponentFile';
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
		const [project, ...rest] = path.split('/');
		const file = plainPath(rest.join('/'));
		const target = `${project}/${file}`;
		// The check runs under the lock too, so it reads the file the write would replace.
		const written = await holdForWrite(instanceClientParams.entityId, target, async (assertSession) => {
			const refusal = await protectedEnvWriteRefusal(instanceClientParams, target);
			if (refusal) {
				return { refusal };
			}
			assertSession();
			const data: unknown = await setComponentFile({ ...instanceClientParams, file, project, payload, encoding })
				.finally(() => {
					// Answered or not, since a write whose answer was lost may still land. The assistant also runs on Browse,
					// where no editor hears the reload below.
					if (isSchemaFile(file)) {
						void invalidateComponentSchemas(queryClient, instanceClientParams.entityId);
					}
				});
			return { data };
		});
		if ('refusal' in written) {
			return { success: false, message: written.refusal };
		}

		await queryClient.invalidateQueries({
			queryKey: [instanceClientParams.entityId, 'get_component_file', project, file],
		});
		emitToListeners('ReloadApplicationRootEntries', true);

		return {
			success: true,
			data: written.data,
		};
	} catch (err) {
		return {
			success: false,
			message: `Error: ${describeToolError(err)}`,
		};
	}
}
