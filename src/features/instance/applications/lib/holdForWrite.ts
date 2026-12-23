/** The rules are in `../DESIGN.md`, under "Saving a file". */
import { authStore } from '@/features/auth/store/authStore';
import { holdForSave } from '@/features/instance/applications/lib/editorSaveInterlock';
import { invalidateComponentSchemas, isSchemaFile } from '@/features/instance/databases/functions/schemaRelationships';
import {
	setComponentFile,
	type SetComponentFileRequest,
} from '@/integrations/api/instance/applications/setComponentFile';
import { queryClient } from '@/react-query/queryClient';

interface HoldForWriteOptions {
	signal?: AbortSignal;
	/**
	 * The instance's sign-out generation the write belongs to, if it began before this call. Read it when the person
	 * asks for the write: a mutation paused offline runs only once back online, maybe in another session.
	 */
	signOutGeneration?: number;
}

/**
 * Runs `write`, a write of `path` that isn't an editor save, under the locks an editor save of `path` takes. It
 * rejects without running `write` once `signal` aborts the wait, or when the instance was signed out of since
 * `signOutGeneration`, by default since this call. `write` gets that check, to run again before it sends anything after
 * an `await` of its own.
 */
export function holdForWrite<T>(
	entityId: string,
	path: string,
	write: (assertSession: () => void) => Promise<T>,
	{ signal, signOutGeneration = authStore.getSignOutGeneration(entityId) }: HoldForWriteOptions = {},
): Promise<T> {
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

export function setComponentFileHeld(
	request: SetComponentFileRequest,
	options?: HoldForWriteOptions,
): Promise<unknown> {
	return holdForWrite(
		request.entityId,
		`${request.project}/${request.file}`,
		async () => {
			try {
				return await setComponentFile(request);
			} finally {
				if (isSchemaFile(request.file)) {
					void invalidateComponentSchemas(queryClient);
				}
			}
		},
		options,
	);
}
