/**
 * A secrets-style editor for an application's `.env` files, replacing the raw text editor so
 * values aren't flashed on screen (or clobbered) by accident. It adapts to what the connected
 * Harper can do, duck-typed off the `get_component_file` response rather than a version check:
 *
 *  - Older Harper returns the raw file text → keys and values are parsed client-side, values are
 *    masked behind a deliberate click-to-reveal, and every add/edit/delete rewrites the whole
 *    file through `set_component_file` (merge-preserving, comments intact). An "Edit as text"
 *    escape hatch keeps the raw Monaco editor available.
 *
 *  - Harper >= 5.2 protects `.env` files (`protected: true`, masked message, key names only) →
 *    values can never be read back, so there is no reveal and no raw editing (saving the masked
 *    rendering would destroy the real values); adds/edits/deletes go through the key-level
 *    `set_env_value` / `delete_env_value` operations instead.
 *
 * Template files (`.env.example` etc.) never reach this view — they aren't secret and keep the
 * plain text editor (see ContentViewer).
 */
import { Button } from '@/components/ui/button';
import type { InstanceClientIdConfig } from '@/config/instanceClientConfig';
import { useInstanceClientIdParams } from '@/config/useInstanceClient';
import { authStore } from '@/features/auth/store/authStore';
import {
	discardEditorFileContentIfSaved,
	editorFileContentKey,
	useEditorFileContent,
} from '@/features/instance/applications/context/editorFileContent';
import { useEditorView } from '@/features/instance/applications/hooks/useEditorView';
import { holdForWrite } from '@/features/instance/applications/lib/holdForWrite';
import { SecretRow, SecretsManager } from '@/features/instance/secrets/SecretsManager';
import { useInstanceOperationPermission } from '@/hooks/useInstanceOperationPermission';
import { deleteEnvValue, type EnvValueResponse, setEnvValue } from '@/integrations/api/instance/applications/envValues';
import {
	getComponentFileQueryKey,
	getComponentFileQueryOptions,
	GetComponentFileResponse,
} from '@/integrations/api/instance/applications/getComponentFile';
import { parseEnv, removeEnvKeys, renderMaskedEnv, upsertEnvValues } from '@/lib/env/envFile';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CodeIcon, ShieldCheckIcon, Table2Icon } from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';
import { TextEditorView } from '../TextEditorView';

export function EnvEditorView() {
	const instanceParams = useInstanceClientIdParams();
	const queryClient = useQueryClient();
	const { openedEntry, writeFile } = useEditorView();
	const canWriteFile = useInstanceOperationPermission('set_component_file');
	const canSetEnvValue = useInstanceOperationPermission('set_env_value');
	const canDeleteEnvValue = useInstanceOperationPermission('delete_env_value');

	const path = openedEntry?.path ?? '';
	const project = openedEntry?.project ?? '';
	const file = path.split('/').slice(1).join('/');
	const fileQueryKey = getComponentFileQueryKey({ file, project, ...instanceParams });
	const { data, isFetching, refetch } = useQuery(
		getComponentFileQueryOptions({ file, project, ...instanceParams }),
	);

	// Unsaved edits from the raw text view. The secrets table is a GUI over the same buffer the
	// text editor shows, so it parses (and writes back) the dirty content when there is any.
	const { content: updatedFileContent } = useEditorFileContent(
		!!openedEntry && !openedEntry.package && path,
	);

	const isProtected = data?.protected === true;
	const rawText = updatedFileContent ?? data?.message;

	const rows = useMemo<SecretRow[]>(() => {
		if (!data) {
			return [];
		}
		if (isProtected) {
			return (data.keys ?? []).map((name) => ({ name }));
		}
		return Object.entries(parseEnv(rawText ?? '')).map(([name, value]) => ({ name, value }));
	}, [data, isProtected, rawText]);

	const editable = !!openedEntry && !openedEntry.package;
	const canManage = editable && (isProtected ? canSetEnvValue : canWriteFile);
	const canDelete = canManage && (isProtected ? canDeleteEnvValue : canWriteFile);

	/*
	 Persistence, per mode. Plaintext-mode writes are the editor's own save, which settles the query
	 cache (the EditorViewProvider derives the opened contents from it) and waits for renames. Protected-
	 mode writes go through the key-level operations, whose responses carry the resulting key list.
	 */
	const setEnvValueAsync = useHeldKeyWrite(setEnvValue);
	const deleteEnvValueAsync = useHeldKeyWrite(deleteEnvValue);

	const writeWholeFile = useCallback(async (next: string) => {
		const included = updatedFileContent;
		await writeFile({ ...instanceParams, project, file, payload: next });
		if (included !== undefined) {
			// The raw buffer went into the write, so it is saved, unless it was edited since.
			discardEditorFileContentIfSaved(editorFileContentKey(instanceParams.entityId, path), included);
		}
	}, [updatedFileContent, writeFile, instanceParams, project, file, path]);

	const applyProtectedKeys = useCallback((keys: string[]) => {
		queryClient.setQueryData<GetComponentFileResponse>(
			fileQueryKey,
			(old) => old && { ...old, keys, message: renderMaskedEnv(keys) },
		);
	}, [queryClient, fileQueryKey]);

	const onSet = useCallback(async (key: string, value: string) => {
		if (isProtected) {
			const signOutGeneration = authStore.getSignOutGeneration(instanceParams.entityId);
			const response = await setEnvValueAsync({ ...instanceParams, project, file, key, value, signOutGeneration });
			applyProtectedKeys(response.keys);
		} else {
			await writeWholeFile(upsertEnvValues(rawText ?? '', { [key]: value }));
		}
	}, [isProtected, setEnvValueAsync, instanceParams, project, file, applyProtectedKeys, writeWholeFile, rawText]);

	const onDelete = useCallback(async (key: string) => {
		if (isProtected) {
			const signOutGeneration = authStore.getSignOutGeneration(instanceParams.entityId);
			const response = await deleteEnvValueAsync({ ...instanceParams, project, file, key, signOutGeneration });
			applyProtectedKeys(response.keys);
		} else {
			await writeWholeFile(removeEnvKeys(rawText ?? '', key));
		}
	}, [isProtected, deleteEnvValueAsync, instanceParams, project, file, applyProtectedKeys, writeWholeFile, rawText]);

	const [selectedName, setSelectedName] = useState<string | undefined>(undefined);
	const onRefresh = useCallback(() => refetch(), [refetch]);

	// The raw-text escape hatch, for plaintext mode only: on a protected file the editor would
	// show the masked rendering, and saving that back would overwrite the real values.
	const [showRawEditor, setShowRawEditor] = useState(false);
	if (showRawEditor && !isProtected) {
		return (
			<>
				<TextEditorView />
				<Button
					type="button"
					variant="defaultOutline"
					size="sm"
					className="absolute top-11 right-4 z-10"
					onClick={() => setShowRawEditor(false)}
				>
					<Table2Icon /> Secrets view
				</Button>
			</>
		);
	}

	return (
		<div className="pt-12 px-4 pb-8 max-w-4xl">
			<div className="mb-4">
				<h2 className="text-lg font-semibold text-foreground">{openedEntry?.name}</h2>
				<p className="text-sm text-muted-foreground">
					{isProtected
						? (
							<>
								<ShieldCheckIcon className="inline-block size-4 me-1 align-text-bottom" />
								This Harper version protects environment secrets: values stay on the instance and are edited by key —
								they can be replaced or removed, but never read back.
							</>
						)
						: 'Values are masked to prevent accidental disclosure. Revealing one is a deliberate action.'}
				</p>
				{!isProtected && updatedFileContent !== undefined && (
					<p className="text-sm text-muted-foreground mt-1">
						Showing unsaved changes from the text editor — saving a secret writes those too.
					</p>
				)}
			</div>
			<SecretsManager
				rows={rows}
				isFetching={isFetching}
				onRefresh={onRefresh}
				canManage={canManage}
				selectedName={selectedName}
				onSelectName={setSelectedName}
				addDescription={isProtected
					? `The value is written to this application’s env file on the instance. It can be replaced${
						canDelete ? ' or removed' : ''
					} later, but never read back.`
					: `The value is written to ${openedEntry?.name ?? 'this env file'} in this application.`}
				editDescription={isProtected
					? `The current value can’t be shown — this Harper version never returns secret values. Enter a new value to replace it${
						canDelete ? ', or delete the secret' : ''
					}.`
					: 'Reveal the current value, or enter a replacement.'}
				onSet={onSet}
				onDelete={canDelete ? onDelete : undefined}
			>
				{!isProtected && canManage && (
					<Button variant="defaultOutline" onClick={() => setShowRawEditor(true)}>
						<CodeIcon />
						<span className="hidden lg:inline-block">Edit as text</span>
					</Button>
				)}
			</SecretsManager>
		</div>
	);
}

interface HeldKeyWrite extends Pick<InstanceClientIdConfig, 'entityId'> {
	/** The instance's sign-out generation when the person asked for the write, so a sign-out while offline drops it. */
	signOutGeneration: number;
}

/** A key write held like a save, inside its mutation, so one paused offline holds nothing until it runs. */
function useHeldKeyWrite<T extends { project: string; file: string }>(send: (request: T) => Promise<EnvValueResponse>) {
	return useMutation({
		mutationFn: (request: T & HeldKeyWrite) =>
			holdForWrite(request.entityId, `${request.project}/${request.file}`, () => send(request), {
				signOutGeneration: request.signOutGeneration,
			}),
	}).mutateAsync;
}
