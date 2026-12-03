import { ProgressBar } from '@/components/ProgressBar';
import { useInstanceClientIdParams } from '@/config/useInstanceClient';
import { authStore } from '@/features/auth/store/authStore';
import {
	copyEditorFileContent,
	discardEditorFileContent,
	editorFileContentKey,
	readEditorFileContent,
} from '@/features/instance/applications/context/editorFileContent';
import { useEditorView } from '@/features/instance/applications/hooks/useEditorView';
import {
	forgetDeletedPath,
	forgetReplacedPath,
	moveEditedPath,
} from '@/features/instance/applications/lib/editorPathState';
import { startRename } from '@/features/instance/applications/lib/editorSaveInterlock';
import { readEnvFilesBeforeMoving, readFileToMove } from '@/features/instance/applications/lib/protectedEnvFiles';
import { dropComponent } from '@/integrations/api/instance/applications/dropComponent';
import { setComponentFile } from '@/integrations/api/instance/applications/setComponentFile';
import { isUnansweredWrite } from '@/integrations/api/unansweredWrite';
import { pluralize } from '@/lib/pluralize';
import { describeError } from '@/react-query/queryClient';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { ExternalToast, toast } from 'sonner';

export function refuseRenameDuringSave() {
	toast.info('Nothing was renamed', { description: 'A save is in progress. Rename again once it finishes.' });
}

interface RenameOptions {
	startedByCaller?: boolean;
	/** Gives the rename up like the toast's Cancel: before it writes anything, or once moving, before its next step. */
	signal?: AbortSignal;
}

export function useRenameFiles() {
	const {
		reloadRootEntries,
		setFocusedItem,
		setSelectedItems,
	} = useEditorView();

	const instanceParams = useInstanceClientIdParams();
	const queryClient = useQueryClient();

	return useCallback(async (
		changes: { from: string; to: string }[],
		{ startedByCaller = false, signal }: RenameOptions = {},
	): Promise<boolean> => {
		const actualChanges = changes.filter(change => change.from !== change.to);

		if (actualChanges.length === 0) {
			return true;
		}
		const cancellation = new AbortController();
		signal?.addEventListener('abort', () => cancellation.abort(), { once: true });
		if (signal?.aborted) {
			cancellation.abort();
		}
		const signOutGeneration = authStore.getSignOutGeneration(instanceParams.entityId);
		const signedOut = () => authStore.getSignOutGeneration(instanceParams.entityId) !== signOutGeneration;
		const givenUp = () => cancellation.signal.aborted || signedOut();
		const starting = startedByCaller
			? Promise.resolve(() => undefined)
			: startRename(queryClient, instanceParams.entityId, {
				paths: actualChanges.flatMap(change => [change.from, change.to]),
			}, cancellation.signal);
		if (!starting) {
			refuseRenameDuringSave();
			return false;
		}

		const toastTitle = `Renaming ${pluralize(actualChanges.length, 'File', 'Files')}`;
		const toastConfig: ExternalToast = {
			duration: 60_000,
			action: {
				label: 'Cancel',
				onClick: () => cancellation.abort(),
			},
		};

		toastConfig.id = toast.loading(toastTitle, {
			...toastConfig,
			description: <ProgressBar animated={true} width="0%" />,
		});

		const stepsPerFile = 3;
		const totalSteps = actualChanges.length * stepsPerFile;
		let currentStep = 0;

		function stepForward() {
			currentStep += 1;
			toast.loading(toastTitle, {
				...toastConfig,
				description: (
					<ProgressBar animated={true} width={(currentStep === 0 ? 0 : (currentStep / totalSteps * 100)) + '%'} />
				),
			});
		}

		const endRename = await starting;
		if (!endRename || givenUp()) {
			endRename?.();
			toast.warning('Rename Cancelled', { id: toastConfig.id, description: 'Nothing was renamed.', duration: 10000 });
			return false;
		}
		try {
			await readEnvFilesBeforeMoving(instanceParams, actualChanges, givenUp);
			if (givenUp()) {
				toast.warning('Rename Cancelled', { id: toastConfig.id, description: 'Nothing was renamed.', duration: 10000 });
				return false;
			}
			for (const change of actualChanges) {
				if (givenUp()) {
					break;
				}
				const oldParts = change.from.split('/');
				const oldProject = oldParts.shift()!;
				const oldFile = oldParts.join('/');
				const newParts = change.to.split('/');
				const newProject = newParts.shift()!;
				const newFile = newParts.join('/');

				const fileContents = await readFileToMove({
					...instanceParams,
					file: oldFile,
					project: oldProject,
					encoding: 'base64',
				});
				stepForward();
				if (givenUp()) {
					break;
				}

				await setComponentFile({
					...instanceParams,
					file: newFile,
					project: newProject,
					encoding: 'base64',
					payload: fileContents.message,
				});
				forgetReplacedPath(queryClient, instanceParams.entityId, change.to);
				stepForward();
				if (givenUp()) {
					break;
				}

				copyEditorFileContent(instanceParams.entityId, change.from, change.to);
				const destination = editorFileContentKey(instanceParams.entityId, change.to);
				const copied = readEditorFileContent(destination);
				// Edits typed into the destination while the drop was in flight are newer than the copy.
				try {
					await dropComponent({
						...instanceParams,
						file: oldFile,
						project: oldProject,
					});
				} catch (error) {
					if (!isUnansweredWrite(error) && readEditorFileContent(destination) === copied) {
						discardEditorFileContent(instanceParams.entityId, change.to);
					}
					throw error;
				}
				if (readEditorFileContent(destination) === copied) {
					moveEditedPath(queryClient, instanceParams.entityId, change.from, change.to);
				} else {
					forgetDeletedPath(queryClient, instanceParams.entityId, change.from);
				}
				stepForward();
			}
		} catch (error) {
			const { title, description } = isUnansweredWrite(error) ? describeError(error) : {
				title: 'Rename Failed',
				description: error instanceof Error ? error.message : 'An unexpected error occurred while renaming.',
			};
			toast.error(title, {
				id: toastConfig.id,
				description,
				duration: 10000,
				action: { label: 'OK', onClick: () => undefined },
			});
			if (!signedOut()) {
				void reloadRootEntries();
			}
			return false;
		} finally {
			endRename();
		}

		const sessionEnded = signedOut();
		if (currentStep >= totalSteps && !sessionEnded) {
			toast.success(`Renamed ${pluralize(actualChanges.length, 'File', 'Files')}`, {
				id: toastConfig.id,
				description: 'All done!',
				duration: 3000,
				action: {
					label: 'OK',
					onClick: () => {
						// ;D
					},
				},
			});
		} else {
			toast.warning(`Rename Cancelled`, {
				id: toastConfig.id,
				description: sessionEnded
					? `The session ended after ${currentStep} of ${totalSteps} steps.`
					: `${currentStep} of ${totalSteps} steps completed.`,
				duration: 10000,
				action: {
					label: 'OK',
					onClick: () => {
						// >_<
					},
				},
			});
		}

		// Even with every file moved: the tree is the ended session's, so the reload would refuse and there is nothing to
		// select in it, and a caller's next step (a folder rename dropping its old folder) mustn't run in another session.
		if (sessionEnded) {
			return false;
		}
		void reloadRootEntries();

		setSelectedItems(selectedItems => {
			const updatedSelectedItems = selectedItems.slice();
			for (const change of actualChanges) {
				const existingIndex = updatedSelectedItems.indexOf(change.from);
				if (existingIndex >= 0) {
					updatedSelectedItems.splice(existingIndex, 1, change.to);
				} else {
					updatedSelectedItems.push(change.to);
				}
			}
			return updatedSelectedItems;
		});

		setFocusedItem(focusedItem => {
			for (const change of actualChanges) {
				if (focusedItem === change.from) {
					return change.to;
				}
			}
			return focusedItem;
		});

		// false when Cancel stopped it partway, so callers don't treat a partial move as a completed rename.
		return currentStep >= totalSteps;
	}, [instanceParams, queryClient, reloadRootEntries, setFocusedItem, setSelectedItems]);
}
