import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useInstanceClientIdParams } from '@/config/useInstanceClient';
import { newApplication } from '@/features/instance/applications/components/ApplicationsSidebar/specialItems';
import { isProtectedPath } from '@/features/instance/applications/context/isProtectedComponentPackage';
import {
	invalidateApplicationConfiguration,
	useApplicationsBranchedDatabases,
	useDiscardsDroppedBranches,
} from '@/features/instance/applications/hooks/useBranchedDatabases';
import { useEditorView } from '@/features/instance/applications/hooks/useEditorView';
import { deleteSelectedItems } from '@/features/instance/applications/lib/deleteSelectedItems';
import { describeDeletion } from '@/features/instance/applications/lib/deletion';
import { forgetDeletedPath } from '@/features/instance/applications/lib/editorPathState';
import { useInstanceOperationPermission } from '@/hooks/useInstanceOperationPermission';
import {
	branchStorageMessage,
	describeBranchedDatabases,
} from '@/integrations/api/instance/applications/branchedDatabases';
import { dropComponent } from '@/integrations/api/instance/applications/dropComponent';
import { attemptToRestoreFocus } from '@/lib/attemptToRestoreFocus';
import { setWatchedValue, useWatchedValue } from '@/lib/events/watcher';
import { pluralize } from '@/lib/pluralize';
import { errorHandler } from '@/react-query/queryClient';
import { useQueryClient } from '@tanstack/react-query';
import { Trash } from 'lucide-react';
import { MouseEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';

const NOTHING = describeDeletion(undefined, [], []);

export function DeleteDirectoryOrFileModal() {
	const { entityId } = useInstanceClientIdParams();
	// Keyed so that going to another instance closes the dialog: the same paths can exist there.
	return <DeleteDialog key={entityId} />;
}

function DeleteDialog() {
	const { value: isModalOpen, trigger } = useWatchedValue('ShowDeleteDirectoryOrFileModal', false);
	const canDrop = useInstanceOperationPermission('drop_component');

	const instanceParams = useInstanceClientIdParams();
	const queryClient = useQueryClient();
	const { focusedItem, reloadRootEntries, rootEntries, setFocusedItem, setSelectedItems, selectedItems } =
		useEditorView();

	// Kept from the moment the dialog opens. A delete, import or rename that finishes behind it moves the focus and the
	// selection, at worst from a file to its whole application.
	const isRequested = isModalOpen && canDrop;
	const [wasRequested, setWasRequested] = useState(false);
	const [{ paths, action, thing, hasTarget }, setDeletion] = useState(NOTHING);
	if (wasRequested !== isRequested) {
		setWasRequested(isRequested);
		if (isRequested) { setDeletion(describeDeletion(focusedItem, selectedItems, rootEntries)); }
	}
	const isOpen = isRequested && hasTarget;
	useEffect(() => {
		if (isModalOpen && !isOpen) {
			setWatchedValue('ShowDeleteDirectoryOrFileModal', false);
		}
	}, [isModalOpen, isOpen]);

	const droppedApplications = useMemo(() => paths.filter(path => !path.includes('/')), [paths]);
	const { settings, known } = useApplicationsBranchedDatabases(droppedApplications);
	const privateCopies = known ? settings : [];
	const discardsDropped = useDiscardsDroppedBranches(isOpen && privateCopies.length > 0);
	const plural = privateCopies.length > 1;
	const copies = plural ? 'those copies' : 'that copy';
	const droppedCopyFate = discardsDropped === true
		? `Harper discards ${copies} by itself once no worker has ${
			plural ? 'those applications' : 'the application'
		} loaded, usually after the next restart. Until then, an application deployed under the same name with a private`
			+ ' copy picks it up again.'
		: discardsDropped === false
		? `Harper keeps ${copies} on disk when it removes an application without a restart, and an application deployed`
			+ ' under the same name later with a private copy picks it up again.'
		: `Harper may leave ${copies} on disk, depending on its version.`;

	const closeModal = useCallback(() => {
		setWatchedValue('ShowDeleteDirectoryOrFileModal', false);
		attemptToRestoreFocus(trigger);
	}, [trigger]);

	const handleDeleteFolderOrFile = useCallback(async () => {
		closeModal();

		// Reached by a global Cmd+Delete shortcut that checks no capability, and can delete a whole selection
		// — so refuse here, at the mutation.
		const protectedSelection = paths.filter(path => isProtectedPath(rootEntries, path));
		if (protectedSelection.length) {
			toast.error(`${action} refused`, {
				description: `${protectedSelection.join(', ')} is managed by Harper and keeps this instance in the `
					+ 'load balancer. Remove it from the selection to continue.',
			});
			return;
		}

		let canceled = false;
		const branchNotes: string[] = [];
		const id = 'deleting-files';
		const total = pluralize(paths.length, 'item', 'items');
		const toastOKAction = {
			label: 'OK',
			onClick: () => undefined,
		};

		// Delete bottom-up so removing a child doesn't shift the path of a parent
		// still queued for deletion. Copy first — `paths` is state.
		const result = await deleteSelectedItems(paths.slice().reverse(), {
			dropItem: async (project, file) => {
				const dropped = await dropComponent({ file, project, ...instanceParams }).finally(() => {
					// A later application of this name must not inherit the dropped one's setting from the cache, and a drop
					// whose answer was lost may still have removed it.
					if (!file) {
						void invalidateApplicationConfiguration(queryClient, instanceParams.entityId);
					}
				});
				const branchNote = file ? undefined : branchStorageMessage(dropped);
				if (branchNote) {
					branchNotes.push(branchNote);
				}
				forgetDeletedPath(queryClient, instanceParams.entityId, file ? `${project}/${file}` : project);
				return dropped;
			},
			onProgress: (deleted) => {
				toast.loading(`${action} in progress...`, {
					id,
					description: `${deleted} of ${total}`,
					action: {
						label: 'Cancel',
						onClick: () => {
							canceled = true;
						},
					},
				});
			},
			isCanceled: () => canceled,
		});

		const description = branchNotes.join('\n');
		if (result.error) {
			// Replace the spinner so it can't hang, then surface the real error.
			toast.dismiss(id);
			errorHandler(result.error);
			if (description) {
				toast.warning('Private database copy left on disk', { description });
			}
		} else if (result.canceled) {
			toast.warning(`${action} canceled!`, { id, description, action: toastOKAction });
		} else if (description) {
			toast.warning(`${action} completed, private database copy left on disk`, {
				id,
				description,
				action: toastOKAction,
				duration: Infinity,
			});
		} else {
			toast.success(`${action} completed!`, { id, description: '', action: toastOKAction });
		}

		if (result.lastSplit.length) {
			const itemToFocus = result.lastSplit.slice(0, -1).join('/');
			setFocusedItem(itemToFocus || undefined);
			setSelectedItems(itemToFocus ? [itemToFocus] : []);
			void reloadRootEntries();
			// Land keyboard focus on the parent directory of what was just deleted. Without one, the tree focuses its first row.
			setWatchedValue('FocusFileTree', itemToFocus || newApplication);
		}
	}, [
		action,
		closeModal,
		instanceParams,
		paths,
		queryClient,
		reloadRootEntries,
		rootEntries,
		setFocusedItem,
		setSelectedItems,
	]);

	const onClickYes = useCallback((e: MouseEvent) => {
		e.preventDefault();
		void handleDeleteFolderOrFile();
	}, [handleDeleteFolderOrFile]);

	return (
		<Dialog onOpenChange={closeModal} open={isOpen}>
			<DialogContent aria-describedby={undefined} className="text-popover-foreground">
				<DialogHeader>
					<DialogTitle>{action} {thing}</DialogTitle>
					<DialogDescription>
						Are you sure you want to {action.toLowerCase()}{' '}
						{paths.length > 1 ? `these ${paths.length} items` : `this ${thing.toLowerCase()}`}?
					</DialogDescription>
					<DialogDescription className="whitespace-pre">{paths.join('\n')}</DialogDescription>
					{privateCopies.length > 0 && (
						<DialogDescription>
							{privateCopies
								.map(({ project, setting }) =>
									`${project} runs on a private copy of ${describeBranchedDatabases(setting)}.`
								)
								.join(' ')} {droppedCopyFate}
						</DialogDescription>
					)}
				</DialogHeader>

				<div className="flex w-full gap-4">
					<Button type="button" variant="ghostOutline" className="w-full" onClick={closeModal}>
						Cancel
					</Button>
					<Button
						variant="destructiveOutline"
						type="button"
						className="w-full"
						autoFocus={true}
						onClick={onClickYes}
					>
						<Trash /> {action} {thing}
					</Button>
				</div>
			</DialogContent>
		</Dialog>
	);
}
