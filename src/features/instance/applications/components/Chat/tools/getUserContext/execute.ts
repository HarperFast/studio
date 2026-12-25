import { readSessionValue } from '@/lib/storage/sessionStorageStore';
import { currentUrlAfterHash } from '@/lib/urls/currentUrlAfterHash';
import { inputSchema } from '@harperfast/agent-tools/tools/getUserContext/inputSchema';
import type { TreeItemIndex } from 'react-complex-tree';
import { z } from 'zod';
import { ExecuteParams } from '../../types/executeParams';
import { Output } from './output';

export async function execute(
	{ instanceClientParams, params }: ExecuteParams<z.infer<typeof inputSchema>>,
): Promise<Output> {
	const url = currentUrlAfterHash();
	const [path] = url.split('?');

	if (path.includes('/databases')) {
		const { databaseName, tableName } = params;
		return {
			success: true,
			description: 'viewing the database',
			data: {
				databaseName,
				tableName,
			},
		};
	}

	if (path.endsWith('/apis')) {
		return {
			success: true,
			description: 'viewing the APIs',
		};
	}

	if (path.endsWith('/operations')) {
		return {
			success: true,
			description: 'sending raw requests from the operations API console',
		};
	}

	if (path.endsWith('/status')) {
		return {
			success: true,
			description: 'viewing the status graphs',
		};
	}

	if (path.endsWith('/logs')) {
		return {
			success: true,
			description: 'viewing the logs',
		};
	}

	if (path.includes('/config/')) {
		return {
			success: true,
			description: 'viewing the configuration pages',
		};
	}

	const focusedItem = readSessionValue(
		`FileFocused/${instanceClientParams.entityId}` as 'FileFocused/{entityId}',
		undefined as TreeItemIndex | undefined,
	);
	const expandedItems = readSessionValue(
		`FolderOpened/${instanceClientParams.entityId}` as 'FolderOpened/{entityId}',
		[] as TreeItemIndex[],
	);
	const selectedItems = readSessionValue(
		`FileSelected/${instanceClientParams.entityId}` as 'FileSelected/{entityId}',
		[] as TreeItemIndex[],
	);

	if (focusedItem) {
		return {
			success: true,
			description: 'editing application files',
			data: {
				openedPath: focusedItem,
				expandedItems,
				selectedItems,
			},
		};
	}

	return {
		success: true,
		description: url,
	};
}
