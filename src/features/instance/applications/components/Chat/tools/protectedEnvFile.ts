// Harper, for DESIGN.md: harper `v5.4.2:components/operations.ts:1705` (the masked read), `:1745` (the write),
// `utility/envFile.ts:57` (the names).
import type { InstanceClientIdConfig } from '@/config/instanceClientConfig';
import { authStore } from '@/features/auth/store/authStore';
import { getComponentFile } from '@/integrations/api/instance/applications/getComponentFile';
import { isProtectedEnvFile } from '@/lib/env/envFile';
import { describeError } from '@/react-query/queryClient';

const ASK_THE_USER = 'To add, change or remove a value, ask the user to do it in Studio: opening the file in the '
	+ 'Applications file tree shows its .env editor, which sets or deletes one key and keeps the others.';

export function protectedEnvReadNote(path: string): string {
	return `${path} is a protected .env file, and Harper never sends its values. data.message is a masked rendering of `
		+ `its key names, with every value shown as ********, not the file's contents. Writing that text back would replace `
		+ `every value, so setComponentFile refuses this file. ${ASK_THE_USER}`;
}

// Harper's answer for a missing file, the same from 4.3 to 5.4 (harper `v5.4.2:components/operations.ts:1724`). It
// throws a plain Error, which goes out as `{ error }` (`server/serverHelpers/operationErrorResponse.ts:47`).
const NOT_FOUND = /^Component file not found\b/;

// The file the instance resolves the path to, without `.` or empty segments, so the protected-name check sees its real
// name. Harper refuses `..` outright (`components/operationsValidation.ts:114`).
export function plainFile(file: string): string {
	return file.split('/').filter((segment) => segment !== '' && segment !== '.').join('/');
}

export async function protectedEnvWriteRefusal(
	instanceParams: InstanceClientIdConfig,
	path: string,
): Promise<string | undefined> {
	const [project, ...rest] = path.split('/');
	const file = plainFile(rest.join('/'));
	if (!isProtectedEnvFile(file)) {
		return undefined;
	}
	const shown = `${project}/${file}`;
	const signOutGeneration = authStore.getSignOutGeneration(instanceParams.entityId);
	try {
		const contents = await getComponentFile({ ...instanceParams, project, file });
		if (contents.protected === true) {
			return `Refused: ${shown} is a protected .env file. Harper never sends its values, so what a read of it shows is `
				+ `a masked rendering, and writing the file whole would replace every value. Nothing was written. ${ASK_THE_USER}`;
		}
	} catch (err) {
		const { message } = describeError(err);
		if (!NOT_FOUND.test(message)) {
			return `Refused: couldn't check whether ${shown} is a protected .env file (${message}). Writing a protected one `
				+ `would replace its values, so nothing was written. ${ASK_THE_USER}`;
		}
	}
	// The next session's credentials would carry the write.
	if (authStore.getSignOutGeneration(instanceParams.entityId) !== signOutGeneration) {
		return `Refused: Studio was signed out of the instance while it checked ${shown}, so nothing was written.`;
	}
	return undefined;
}
