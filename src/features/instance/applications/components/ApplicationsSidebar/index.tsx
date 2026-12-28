import type { DirectoryEntry } from '@/features/instance/applications/context/directoryEntry';
import type { FileEntry } from '@/features/instance/applications/context/fileEntry';
import { isDirectory } from '@/features/instance/applications/context/isDirectory';
import { isProtectedPath } from '@/features/instance/applications/context/isProtectedComponentPackage';
import { useEditorView } from '@/features/instance/applications/hooks/useEditorView';
import { useRenameFiles } from '@/features/instance/applications/hooks/useRenameFiles';
import { protectedMoveRefusal } from '@/features/instance/applications/lib/protectedEnvFiles';
import { confirmOverwrite } from '@/features/instance/applications/modals/confirmOverwrite';
import { useGlobalShortcutKeys } from '@/features/instance/applications/shortcuts';
import { useInstanceOperationPermission } from '@/hooks/useInstanceOperationPermission';
import { useListener } from '@/lib/events/listener';
import { extractFileNameFromPath } from '@/lib/string/paths/extractFileNameFromPath';
import { joinPath } from '@/lib/string/paths/joinPath';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ControlledTreeEnvironment, InteractionMode, Tree, TreeItem } from 'react-complex-tree';
import './file-explorer-modern.css';
import { DraggingPosition } from 'react-complex-tree/src/types';
import { toast } from 'sonner';
import { buildItems } from './buildItems';
import { DropTarget } from './DropTarget';
import { FileTreeContextMenu } from './FileTreeContextMenu';
import { getItemTitle } from './getItemTitle';
import { ItemArrow } from './ItemArrow';
import { ItemTitle } from './ItemTitle';

export function ApplicationsSidebar() {
	const {
		rootEntries,
		openedEntry,
		setOpenedEntry,
		focusedItem,
		setFocusedItem,
		expandedItems,
		setExpandedItems,
		selectedItems,
		setSelectedItems,
		entryExists,
	} = useEditorView();
	const { items, rootId } = useMemo(() => buildItems(rootEntries), [rootEntries]);

	const canReadFiles = useInstanceOperationPermission('get_component_file');
	const canWriteFiles = useInstanceOperationPermission('set_component_file');
	const canDropFiles = useInstanceOperationPermission('drop_component');
	const canMove = canReadFiles && canWriteFiles && canDropFiles;
	useGlobalShortcutKeys();

	// Move DOM focus into the tree after a modal closes (e.g. adding a directory, or
	// deleting an entry and falling back to its parent), once the tree lists the row it named.
	// A click or key press before that calls it off: the keyboard is wanted elsewhere by then.
	const treeScrollRef = useRef<HTMLDivElement>(null);
	const [rowToFocus, setRowToFocus] = useState('');
	useListener('FocusFileTree', setRowToFocus, []);
	useEffect(function focusRequestedRow() {
		if (!rowToFocus) { return; }
		const clear = () => setRowToFocus('');
		document.addEventListener('pointerdown', clear, true);
		document.addEventListener('keydown', clear, true);
		// Timers fire in order, so this follows the closing dialog's own (`attemptToRestoreFocus`).
		const timer = setTimeout(() => {
			if (!items[rowToFocus]) { return; }
			// The focused row and no other: DOM focus would make another one `focusedItem`, and a delete goes by it.
			const row = treeScrollRef.current?.querySelector<HTMLElement>('[data-rct-item-focus="true"]');
			row?.focus();
			row?.scrollIntoView({ block: 'nearest' });
			clear();
		}, 1);
		return () => {
			clearTimeout(timer);
			document.removeEventListener('pointerdown', clear, true);
			document.removeEventListener('keydown', clear, true);
		};
	}, [rowToFocus, items]);

	useEffect(function setOpenedEntryFromFocusedItem() {
		if (openedEntry?.path !== focusedItem && focusedItem) {
			const item = items[focusedItem];
			const entry = item?.data as DirectoryEntry | FileEntry | undefined;
			if (entry) {
				setOpenedEntry(entry);
			}
		}
	}, [focusedItem, items, openedEntry?.path, setOpenedEntry]);

	const renameFiles = useRenameFiles();
	const onInternalDrop = useCallback(
		async (droppedItems: TreeItem<FileEntry | DirectoryEntry | undefined>[], target: DraggingPosition) => {
			if (droppedItems.some(item => isProtectedPath(rootEntries, String(item.index)))) {
				toast.error('Move refused', {
					description: 'That component is managed by Harper and keeps this instance in the load balancer.',
				});
				return;
			}
			for (const item of droppedItems) {
				const entry = items[String(item.index)]?.data;
				const refusal = entry && protectedMoveRefusal(entry);
				if (refusal) {
					toast.error('Move refused', { description: refusal });
					return;
				}
			}
			switch (target.targetType) {
				case 'item': {
					if (items[target.targetItem]?.data?.package) {
						toast.error('Read-Only Imported Application', {
							description: 'To make changes to an application, please click the "Redeploy" button and update the'
								+ ' reference.',
						});
						return;
					}
					const changes = droppedItems.map(item => ({
						from: item.index as string,
						to: joinPath(target.targetItem as string, extractFileNameFromPath(item.index as string)),
					}));
					// Confirm before clobbering anything already at a destination path (files are
					// overwritten, directories merged) instead of silently failing the move.
					const collidingFiles: string[] = [];
					const collidingDirectories: string[] = [];
					for (const change of changes) {
						if (change.from !== change.to && entryExists(change.to)) {
							const existing = items[change.to]?.data;
							(existing && isDirectory(existing) ? collidingDirectories : collidingFiles).push(change.to);
						}
					}
					if (collidingFiles.length || collidingDirectories.length) {
						const confirmed = await confirmOverwrite({ files: collidingFiles, directories: collidingDirectories });
						if (!confirmed) {
							return;
						}
					}
					return renameFiles(changes);
				}
				default:
					toast.error(`${target.targetType} drop not yet supported`);
					break;
			}
		},
		[entryExists, items, renameFiles, rootEntries],
	);

	return (
		<div ref={treeScrollRef} className="app-tree-scroll h-full overflow-auto pr-1.5 pb-18">
			<FileTreeContextMenu items={items}>
				<ControlledTreeEnvironment
					canDragAndDrop={canMove}
					canDropOnFolder={true}
					canDropOnNonFolder={false}
					canReorderItems={false}
					canSearch={true}
					canRename={false}
					defaultInteractionMode={InteractionMode.DoubleClickItemToExpand}
					getItemTitle={getItemTitle}
					items={items}
					onDrop={onInternalDrop}
					renderItemArrow={ItemArrow}
					renderItemTitle={ItemTitle}
					viewState={{ applicationsTree: { focusedItem, expandedItems, selectedItems } }}
					onFocusItem={item => setFocusedItem(item.index)}
					onExpandItem={item => setExpandedItems([...expandedItems, item.index])}
					onCollapseItem={item =>
						setExpandedItems(expandedItems.filter(expandedItemIndex => expandedItemIndex !== item.index))}
					onSelectItems={items => setSelectedItems(items)}
				>
					<Tree treeId="applicationsTree" rootItem={rootId} treeLabel="Applications file tree" />
				</ControlledTreeEnvironment>
			</FileTreeContextMenu>

			{canWriteFiles && <DropTarget />}
		</div>
	);
}
