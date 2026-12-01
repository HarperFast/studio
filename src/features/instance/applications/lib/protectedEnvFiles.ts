/**
 * Why a rename or move refuses a protected `.env` file: see DESIGN.md. Harper >= 5.2 answers a read of one with
 * `protected: true` and a masked rendering, whatever encoding is asked for (harper
 * `v5.4.2:components/operations.ts:1705`); `set_component_file` writes whatever it is sent (`:1745`); and
 * `get_components` flags the same files (`:1576`).
 */
import type { DirectoryEntry } from '@/features/instance/applications/context/directoryEntry';
import type { FileEntry } from '@/features/instance/applications/context/fileEntry';
import { isDirectory } from '@/features/instance/applications/context/isDirectory';
import { getComponentFile } from '@/integrations/api/instance/applications/getComponentFile';

const VALUES_STAY = "Harper keeps its values on the instance and never sends them, so Studio can't copy them";

function firstProtectedFile(entry: DirectoryEntry | FileEntry): FileEntry | undefined {
	if (!isDirectory(entry)) {
		return entry.protected ? entry : undefined;
	}
	for (const child of entry.entries) {
		const found = firstProtectedFile(child);
		if (found) {
			return found;
		}
	}
	return undefined;
}

/** Why the entry, or a file under it, can't be renamed or moved; undefined when it can. */
export function protectedMoveRefusal(entry: DirectoryEntry | FileEntry): string | undefined {
	const file = firstProtectedFile(entry);
	if (!file) {
		return undefined;
	}
	if (file === entry) {
		return `${entry.name} is a protected .env file. ${VALUES_STAY}, and renaming or moving the file would lose them.`;
	}
	const shown = file.path.slice(entry.path.length - entry.name.length);
	return `${entry.name} holds a protected .env file, ${shown}. ${VALUES_STAY}, and renaming or moving the folder would `
		+ 'lose them.';
}

/** Reads a file to copy it to its new path, and throws before anything is written if Harper withheld its contents. */
export async function readFileToMove(request: Parameters<typeof getComponentFile>[0]) {
	const contents = await getComponentFile(request);
	if (contents.protected) {
		throw new Error(`${request.project}/${request.file} is a protected .env file. ${VALUES_STAY}. It wasn't moved.`);
	}
	return contents;
}
