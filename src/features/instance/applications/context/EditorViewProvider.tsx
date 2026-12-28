import { useEntityRestURL } from '@/config/useEntityRestURL';
import { useInstanceClientIdParams } from '@/config/useInstanceClient';
import { authStore } from '@/features/auth/store/authStore';
import {
	calculateRootEntries,
} from '@/features/instance/applications/components/ApplicationsSidebar/calculateRootEntries';
import { newApplication } from '@/features/instance/applications/components/ApplicationsSidebar/specialItems';
import {
	discardEditorFileContentIfSaved,
	editorFileContentKey,
} from '@/features/instance/applications/context/editorFileContent';
import {
	editorSaveKey,
	editorSavesInFlight,
	holdForSave,
	isRenaming,
} from '@/features/instance/applications/lib/editorSaveInterlock';
import { parseReadMe } from '@/features/instance/applications/lib/parseReadMe';
import { invalidateComponentSchemas, isSchemaFile } from '@/features/instance/databases/functions/schemaRelationships';
import { useInstanceOperationPermission } from '@/hooks/useInstanceOperationPermission';
import { useSessionStorage } from '@/hooks/useSessionStorage';
import {
	getComponentFileQueryKey,
	getComponentFileQueryOptions,
	GetComponentFileResponse,
} from '@/integrations/api/instance/applications/getComponentFile';
import { getComponentsQueryOptions } from '@/integrations/api/instance/applications/getComponents';
import {
	setComponentFile,
	SetComponentFileRequest,
	useSetComponentFile,
} from '@/integrations/api/instance/applications/setComponentFile';
import { useListener } from '@/lib/events/listener';
import { setWatchedValue } from '@/lib/events/watcher';
import type { SessionStorageKeys } from '@/lib/storage/sessionStorageKeys';
import { isBinaryFile } from '@/lib/string/binaryFileType';
import { type QueryClient, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import {
	PropsWithChildren,
	useCallback,
	useEffect,
	useInsertionEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from 'react';
import { TreeItemIndex } from 'react-complex-tree/src/types';
import { toast } from 'sonner';
import { DirectoryEntry } from './directoryEntry';
import { EditorViewContext, EditorViewContextValue } from './EditorViewContext';
import { FileEntry } from './fileEntry';
import { isDirectory } from './isDirectory';
import { isProtectedEntry } from './isProtectedComponentPackage';

interface LoadedContents {
	entryKey: string | undefined;
	contents: string | undefined;
}

// The router keeps this page mounted across a switch to another instance, so a path alone can name
// two files.
function entryKeyOf(entityId: string, path: string | undefined) {
	return path === undefined ? undefined : `${entityId}:${path}`;
}

// Sign-out clears the mutation cache, and nothing from before it may reach the next session.
function signedOutSince(queryClient: QueryClient, saved: SetComponentFileRequest) {
	return !queryClient.getMutationCache().getAll().some(mutation => mutation.state.variables === saved);
}

/** A save that waited for another tab past the end of its session: nothing was sent, so nothing settles. */
const notSent = Symbol('not sent');

interface SaveRefusal {
	id: string;
	title: string;
	description: string;
	/** A save of the same text is already in flight, so nothing is lost. */
	quiet: boolean;
}

function savedEntryKeyOf({ entityId, project, file }: SetComponentFileRequest) {
	return entryKeyOf(entityId, `${project}/${file}`);
}

/**
 * `useSessionStorage` with a setter that does nothing once `key` names another instance. A delete, rename or import can
 * finish after the page has moved there, where the same paths can exist.
 */
function useInstanceSessionStorage<T, K extends keyof SessionStorageKeys>(key: K, defaultValue: T) {
	const [value, setLatestValue] = useSessionStorage(key, defaultValue);
	const latestKey = useRef(key);
	useInsertionEffect(() => {
		latestKey.current = key;
	}, [key]);
	const setValue = useCallback<typeof setLatestValue>(next => {
		if (latestKey.current === key) {
			setLatestValue(next);
		}
	}, [key, setLatestValue]);
	return [value, setValue] as const;
}

export function EditorViewProvider({ children }: PropsWithChildren) {
	const navigate = useNavigate();
	const instanceParams = useInstanceClientIdParams();
	const [openedEntry, setOpenedEntry] = useState<DirectoryEntry | FileEntry | undefined>(undefined);
	const openedEntryKey = entryKeyOf(instanceParams.entityId, openedEntry?.path);
	// Committed entries only: a render can be discarded before it commits.
	const openedEntryKeyRef = useRef(openedEntryKey);
	useLayoutEffect(() => {
		openedEntryKeyRef.current = openedEntryKey;
	}, [openedEntryKey]);
	// Contents are scoped to the entry (instance and path) they were loaded for.
	const [loadedContents, setLoadedContents] = useState<LoadedContents>({ entryKey: undefined, contents: undefined });
	const openedEntryContents = loadedContents.entryKey === openedEntryKey ? loadedContents.contents : undefined;
	const setOpenedEntryContents = useCallback<EditorViewContextValue['setOpenedEntryContents']>(contents => {
		if (openedEntryKeyRef.current !== openedEntryKey) {
			return;
		}
		setLoadedContents(previous => ({
			entryKey: openedEntryKey,
			contents: typeof contents === 'function'
				? contents(previous.entryKey === openedEntryKey ? previous.contents : undefined)
				: contents,
		}));
	}, [openedEntryKey]);
	const baseURL = useEntityRestURL();
	const queryClient = useQueryClient();
	const { open }: { open?: string } = useSearch({ strict: false });

	/*
	 Create our structured view from the relational API data.
	 */
	const { data: apiComponents } = useQuery(getComponentsQueryOptions(instanceParams));
	const mappedData = useMemo(() => {
		if (!apiComponents) {
			return {
				rootEntries: [],
				pathsRegistry: new Map(),
				allEntries: new Map(),
			};
		}
		return calculateRootEntries(apiComponents.entries);
	}, [apiComponents]);

	// Callers can outlive the editor; a reload from before a sign-out refuses to fill the next session's cache. One that a
	// sign-out overtakes refuses its answer too: the sign-out's sweep leaves the tree an open editor reads, so its read
	// still lands, and a caller waiting on it must not act on the previous session's tree.
	const signOutGeneration = authStore.getSignOutGeneration(instanceParams.entityId);
	const reloadRootEntries = useCallback(async () => {
		const signedOut = () => authStore.getSignOutGeneration(instanceParams.entityId) !== signOutGeneration;
		const refusal = () => new Error(`Signed out before the component tree of ${instanceParams.entityId} reloaded.`);
		if (signedOut()) {
			throw refusal();
		}
		void invalidateComponentSchemas(queryClient);
		const tree = await queryClient.fetchQuery({ ...getComponentsQueryOptions(instanceParams), networkMode: 'online' });
		if (signedOut()) {
			throw refusal();
		}
		return tree;
	}, [queryClient, instanceParams, signOutGeneration]);

	useListener('ReloadApplicationRootEntries', reloadRootEntries, [reloadRootEntries]);

	const entryExists = useCallback((path: string) => {
		return mappedData.pathsRegistry.has(path);
	}, [mappedData.pathsRegistry]);

	const defaultFolderExpansions = mappedData.rootEntries.filter(rootEntry =>
		!rootEntry.package && rootEntry.path !== newApplication
	).map<TreeItemIndex>(rootEntry => rootEntry.name);
	let defaultFocusedItem = defaultFolderExpansions[0];
	let defaultSelectedItem = defaultFolderExpansions.slice(0, 1);
	if (!defaultFocusedItem && apiComponents) {
		defaultFocusedItem = newApplication;
		defaultSelectedItem = [newApplication];
	}
	const [focusedItem, setFocusedItem] = useInstanceSessionStorage(
		`FileFocused/${instanceParams.entityId}` as 'FileFocused/{entityId}',
		defaultFocusedItem as TreeItemIndex | undefined,
	);
	const [expandedItems, setExpandedItems] = useInstanceSessionStorage(
		`FolderOpened/${instanceParams.entityId}` as 'FolderOpened/{entityId}',
		defaultFolderExpansions,
	);
	const [selectedItems, setSelectedItems] = useInstanceSessionStorage(
		`FileSelected/${instanceParams.entityId}` as 'FileSelected/{entityId}',
		defaultSelectedItem,
	);

	/*
	 Support URL links to files.
	 */
	useEffect(() => {
		if (open?.length) {
			// ./schema.graphql?AddSchemaTable=true
			// ./schemas?ShowAddDirectoryOrFileModalType=file (the app template READMEs in create-harper)
			const [ref, ...rest] = open.split('?');
			const action = rest.join('?');
			const refParts = ref.split('/');

			if (action === 'AddSchemaTable=true') {
				setWatchedValue('AddSchemaTable', true);
			} else if (action === 'ShowAddDirectoryOrFileModalType=file') {
				setWatchedValue('ShowAddDirectoryOrFileModalType', 'file');
			}
			setExpandedItems(expandedItems => {
				const expansion = new Set(expandedItems);
				for (let i = 1; i < refParts.length; i++) {
					expansion.add(refParts.slice(0, i).join('/'));
				}
				return [...expansion];
			});

			setSelectedItems([ref]);
			setFocusedItem(ref);

			void navigate({ search: undefined });
		}
	}, [navigate, open, setExpandedItems, setFocusedItem, setSelectedItems]);

	/*
	 Load the selected file contents.
	 */
	const pathToLoad = openedEntry && (isDirectory(openedEntry) ? openedEntry.overviewEntry?.path : openedEntry.path)
		|| '';
	const projectToLoad =
		openedEntry && (isDirectory(openedEntry) ? openedEntry.overviewEntry?.project : openedEntry.project) || '';
	const loadedOverviewEntry = openedEntry && (isDirectory(openedEntry) ? !!openedEntry.overviewEntry?.path : false)
		|| false;
	// Binary files (archives, fonts, etc.) are shown as a placeholder, so don't
	// fetch their contents — decoding a large archive as text wastes bandwidth and
	// risks choking the editor. Leave the file undefined to disable the query.
	const isBinaryEntry = !!openedEntry && !isDirectory(openedEntry) && isBinaryFile(openedEntry.name);
	const canReadFiles = useInstanceOperationPermission('get_component_file');
	const fileToLoad = isBinaryEntry || !canReadFiles ? undefined : pathToLoad?.split('/').slice(1).join('/');
	const { data: getComponentFileQueryData, isError: openedEntryReadFailed } = useQuery(
		getComponentFileQueryOptions(
			{
				file: fileToLoad,
				project: projectToLoad,
				...instanceParams,
			},
		),
	);
	useEffect(function setOpenedEntryContentsFromAPIResponse() {
		const loadedPath = getComponentFileQueryData?.project + '/' + getComponentFileQueryData?.file;
		let contents = getComponentFileQueryData?.message;
		if (loadedPath !== pathToLoad) {
			contents = undefined;
		} else if (contents !== undefined && loadedOverviewEntry && baseURL && getComponentFileQueryData) {
			contents = parseReadMe(contents, baseURL, getComponentFileQueryData);
		}
		// eslint-disable-next-line react-hooks/set-state-in-effect
		setLoadedContents(previous =>
			previous.entryKey === openedEntryKey && previous.contents === contents
				? previous
				: { entryKey: openedEntryKey, contents }
		);
	}, [getComponentFileQueryData, pathToLoad, loadedOverviewEntry, instanceParams, openedEntryKey]);

	/*
	 Save changes.
	 */
	const settleSave = useCallback(async (response: unknown, saved: SetComponentFileRequest) => {
		const { entityId, instanceClient, project, file, payload } = saved;
		if (response === notSent || payload === undefined) {
			return;
		}
		if (signedOutSince(queryClient, saved)) {
			return;
		}
		const queryKey = getComponentFileQueryKey({ entityId, instanceClient, project, file });
		// A read sent before the save landed would otherwise put the old contents back.
		await queryClient.cancelQueries({ queryKey, exact: true });
		if (signedOutSince(queryClient, saved)) {
			return;
		}
		// With the file's identity, which a cache entry that was never read lacks. The response reports no
		// size or time: the size is what was written, in UTF-8 as Harper writes it, and the time is unknown.
		queryClient.setQueryData<GetComponentFileResponse>(
			queryKey,
			previous =>
				({
					...previous,
					project,
					file,
					message: payload,
					size: new TextEncoder().encode(payload).byteLength,
					mtime: undefined,
				}) as GetComponentFileResponse,
		);
		discardEditorFileContentIfSaved(editorFileContentKey(entityId, `${project}/${file}`), payload);
		const savedKey = savedEntryKeyOf(saved);
		if (openedEntryKeyRef.current === savedKey) {
			// '' included: an emptied file is loaded, not unknown.
			setLoadedContents({ entryKey: savedKey, contents: payload });
		}
	}, [queryClient]);
	const { mutate: saveComponentFile, mutateAsync: writeComponentFile } = useSetComponentFile({
		mutationKey: editorSaveKey,
		mutationFn: request => {
			const signOutGeneration = authStore.getSignOutGeneration(request.entityId);
			const sessionEnded = () =>
				signedOutSince(queryClient, request)
				|| authStore.getSignOutGeneration(request.entityId) !== signOutGeneration;
			return holdForSave(
				request.entityId,
				`${request.project}/${request.file}`,
				async () =>
					sessionEnded() ? notSent : setComponentFile(request).finally(() => {
						if (isSchemaFile(request.file)) {
							void invalidateComponentSchemas(queryClient);
						}
					}),
			);
		},
		onSuccess: settleSave,
	});
	const savingEntryKeys = useMutationState({
		filters: { mutationKey: editorSaveKey, status: 'pending' },
		select: mutation => savedEntryKeyOf(mutation.state.variables as SetComponentFileRequest),
	});
	const isSavingFile = openedEntryKey !== undefined && savingEntryKeys.includes(openedEntryKey);
	const isSavingAnyFile = savingEntryKeys.some(key => key?.startsWith(`${instanceParams.entityId}:`));
	const refusalOf = useCallback((data: SetComponentFileRequest): SaveRefusal | undefined => {
		const savedKey = savedEntryKeyOf(data);
		const name = data.file.split('/').at(-1);
		if (isRenaming(queryClient, data.entityId)) {
			return {
				id: `save-during-rename:${savedKey}`,
				title: `${name} was not saved`,
				description: 'A rename is in progress. Save again once it finishes.',
				quiet: false,
			};
		}
		const inFlight = editorSavesInFlight(queryClient).filter(saving => savedEntryKeyOf(saving) === savedKey);
		if (inFlight.length > 0) {
			return {
				id: `save-in-flight:${savedKey}`,
				title: `${name} is still saving`,
				description: 'Your newer changes were not saved. Save again once this save finishes.',
				quiet: inFlight.some(saving => saving.payload === data.payload),
			};
		}
	}, [queryClient]);
	const saveFile = useCallback(
		(data: SetComponentFileRequest) => {
			const refusal = refusalOf(data);
			if (refusal) {
				if (!refusal.quiet) {
					toast.info(refusal.title, { id: refusal.id, description: refusal.description });
				}
				return;
			}
			saveComponentFile(data);
		},
		[refusalOf, saveComponentFile],
	);
	const writeFile = useCallback(
		async (data: SetComponentFileRequest) => {
			const refusal = refusalOf(data);
			if (refusal) {
				throw new Error(`${refusal.title}. ${refusal.description}`);
			}
			if (await writeComponentFile(data) === notSent) {
				throw new Error(`${data.file.split('/').at(-1)} was not saved. The session ended before it was sent.`);
			}
		},
		[refusalOf, writeComponentFile],
	);

	const restrictPackageModification = useMemo(() => isProtectedEntry(openedEntry), [openedEntry]);

	/*
	 Memoize the tracked state.
	 */
	const value = useMemo<EditorViewContextValue>(() => {
		return {
			rootEntries: mappedData.rootEntries,
			reloadRootEntries,
			entryExists,

			focusedItem,
			setFocusedItem,
			expandedItems,
			setExpandedItems,
			selectedItems,
			setSelectedItems,

			restrictPackageModification,
			openedEntry,
			setOpenedEntry,

			openedEntryContents,
			setOpenedEntryContents,
			openedEntryReadFailed,
			canReadFiles,

			saveFile,
			writeFile,
			isSavingFile,
			isSavingAnyFile,
		};
	}, [
		mappedData.rootEntries,
		reloadRootEntries,
		entryExists,

		focusedItem,
		setFocusedItem,
		expandedItems,
		setExpandedItems,
		selectedItems,
		setSelectedItems,

		restrictPackageModification,
		openedEntry,
		setOpenedEntry,

		openedEntryContents,
		setOpenedEntryContents,
		openedEntryReadFailed,
		canReadFiles,

		saveFile,
		writeFile,
		isSavingFile,
		isSavingAnyFile,
	]);
	return <EditorViewContext.Provider value={value}>{children}</EditorViewContext.Provider>;
}
