import type { DirectoryEntry } from './directoryEntry';
import type { FileEntry } from './fileEntry';
import { isDirectory } from './isDirectory';

export function entryAt(
	entries: ReadonlyArray<DirectoryEntry | FileEntry>,
	path: string,
): DirectoryEntry | FileEntry | undefined {
	for (const entry of entries) {
		if (entry.path === path) {
			return entry;
		}
		if (isDirectory(entry) && path.startsWith(`${entry.path}/`)) {
			return entryAt(entry.entries, path);
		}
	}
	return undefined;
}
