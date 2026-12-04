import { plainPath } from '@/features/instance/applications/lib/plainPath';
import { getComponentFile } from '@/integrations/api/instance/applications/getComponentFile';
import { inputSchema } from '@harperfast/agent-tools/tools/getComponentFile/inputSchema';
import { z } from 'zod';
import { ExecuteParams } from '../../types/executeParams';
import { protectedEnvReadNote } from '../protectedEnvFile';
import { Output } from './output';

export async function execute(
	{ input: { path }, instanceClientParams }: ExecuteParams<z.infer<typeof inputSchema>>,
): Promise<Output> {
	try {
		const parts = path.split('/');
		const project = parts.shift();
		const file = plainPath(parts.join('/'));
		const data = await getComponentFile({ ...instanceClientParams, file, project });
		if (data.protected === true) {
			return { success: true, note: protectedEnvReadNote(path), data };
		}
		return {
			success: true,
			data,
		};
	} catch (err) {
		return {
			success: false,
			message: `Error: ${err}`,
		};
	}
}
