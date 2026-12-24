import {
	importedApplications,
	newApplication,
} from '@/features/instance/applications/components/ApplicationsSidebar/specialItems';
import type { DirectoryEntry } from '@/features/instance/applications/context/directoryEntry';
import { entryAt } from '@/features/instance/applications/context/entryAt';
import type { FileEntry } from '@/features/instance/applications/context/fileEntry';
import { isDirectory } from '@/features/instance/applications/context/isDirectory';
import type { TreeItemIndex } from 'react-complex-tree';

interface Deletion {
	paths: string[];
	action: 'Delete' | 'Remove';
	thing: 'Imported Application' | 'Application' | 'Directory' | 'File' | 'Item' | 'Items';
	/** False for the rows the tree adds itself, which `isProtectedPath` refuses when they're selected along with others. */
	hasTarget: boolean;
}

export function deletionScope(item: TreeItemIndex, selectedItems: TreeItemIndex[]): TreeItemIndex[] {
	return selectedItems.includes(item) ? selectedItems : [item];
}

function thingOf(entry: DirectoryEntry | FileEntry | undefined): Exclude<Deletion['thing'], 'Items'> {
	if (!entry) {
		return 'Item';
	}
	const isRoot = entry.path === entry.project;
	// Every entry inside an imported application carries its package too.
	if (isRoot && entry.package) {
		return 'Imported Application';
	}
	if (!isDirectory(entry)) {
		return 'File';
	}
	return isRoot ? 'Application' : 'Directory';
}

export function describeDeletion(
	focusedItem: TreeItemIndex | undefined,
	selectedItems: TreeItemIndex[],
	rootEntries: ReadonlyArray<DirectoryEntry | FileEntry>,
): Deletion {
	const paths = (focusedItem === undefined ? selectedItems : deletionScope(focusedItem, selectedItems)).map(String);
	const things = paths.map(path => thingOf(entryAt(rootEntries, path)));
	return {
		paths,
		action: things.every(thing => thing === 'Imported Application') ? 'Remove' : 'Delete',
		thing: things.length === 1 ? things[0] : 'Items',
		hasTarget: paths.some(path => path !== newApplication && path !== importedApplications),
	};
}
