/** The rules are in `../DESIGN.md`, under "Saving a file". */
import { authStore } from '@/features/auth/store/authStore';
import { holdForSave } from '@/features/instance/applications/lib/editorSaveInterlock';
import {
	setComponentFile,
	type SetComponentFileRequest,
} from '@/integrations/api/instance/applications/setComponentFile';

/**
 * Runs `write`, a write of `path` that isn't an editor save, under the locks an editor save of `path` takes. It
 * rejects without running `write` once `signal` aborts the wait, or when the instance was signed out of meanwhile.
 * `write` gets that check, to run again before it sends anything after an `await` of its own.
 */
export function holdForWrite<T>(
	entityId: string,
	path: string,
	write: (assertSession: () => void) => Promise<T>,
	signal?: AbortSignal,
): Promise<T> {
	const signOutGeneration = authStore.getSignOutGeneration(entityId);
	const assertSession = () => {
		if (authStore.getSignOutGeneration(entityId) !== signOutGeneration) {
			throw new Error(`The session ended before ${path} was written.`);
		}
	};
	return holdForSave(entityId, path, async () => {
		assertSession();
		return write(assertSession);
	}, signal);
}

export function setComponentFileHeld(request: SetComponentFileRequest, signal?: AbortSignal): Promise<unknown> {
	return holdForWrite(request.entityId, `${request.project}/${request.file}`, () => setComponentFile(request), signal);
}
