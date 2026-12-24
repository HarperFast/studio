import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { Form } from '@/components/ui/form/Form';
import { FormField } from '@/components/ui/form/FormField';
import { FormItem } from '@/components/ui/form/FormItem';
import { FormLabel } from '@/components/ui/form/FormLabel';
import { FormMessage } from '@/components/ui/form/FormMessage';
import { LengthLimitedInput } from '@/components/ui/form/LengthLimitedInput';
import { useInstanceClientIdParams } from '@/config/useInstanceClient';
import { authStore } from '@/features/auth/store/authStore';
import { isDirectory } from '@/features/instance/applications/context/isDirectory';
import { useEditorView } from '@/features/instance/applications/hooks/useEditorView';
import { forgetReplacedPath } from '@/features/instance/applications/lib/editorPathState';
import { setComponentFileHeld } from '@/features/instance/applications/lib/holdForWrite';
import { useInstanceOperationPermission } from '@/hooks/useInstanceOperationPermission';
import {
	type SetComponentFileRequest,
	useSetComponentFile,
} from '@/integrations/api/instance/applications/setComponentFile';
import { excludeFalsy } from '@/lib/arrays/excludeFalsy';
import { attemptToRestoreFocus } from '@/lib/attemptToRestoreFocus';
import { setWatchedValue, useWatchedValue } from '@/lib/events/watcher';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useCallback, useEffect, useRef } from 'react';
import { useForm } from 'react-hook-form';
import z from 'zod';
import { confirmOverwrite } from './confirmOverwrite';

const notSent = Symbol('not sent');

type NewEntryRequest = SetComponentFileRequest & { signOutGeneration: number };

export function AddDirectoryOrFileModal() {
	const { value: type, trigger } = useWatchedValue('ShowAddDirectoryOrFileModalType', false);
	const canWrite = useInstanceOperationPermission('set_component_file');
	const cancelOnClose = useRef<AbortController>(undefined);
	useEffect(() => {
		if (type && !canWrite) {
			cancelOnClose.current?.abort();
			setWatchedValue('ShowAddDirectoryOrFileModalType', false);
		}
	}, [type, canWrite]);
	useEffect(() => () => cancelOnClose.current?.abort(), []);

	const closeModal = useCallback(() => {
		cancelOnClose.current?.abort();
		setWatchedValue('ShowAddDirectoryOrFileModalType', false);
		attemptToRestoreFocus(trigger);
	}, [trigger]);

	const {
		openedEntry,
		entryExists,
		reloadRootEntries,
		setFocusedItem,
		setSelectedItems,
		setExpandedItems,
	} = useEditorView();
	const instanceParams = useInstanceClientIdParams();
	const queryClient = useQueryClient();
	const { mutate: addFolderFile, isPending } = useSetComponentFile<NewEntryRequest>({
		mutationFn: ({ signOutGeneration, ...request }) => {
			const signal = cancelOnClose.current?.signal;
			return setComponentFileHeld(request, { signal, signOutGeneration }).catch((error: unknown) => {
				if (signal?.aborted && error === signal.reason) {
					return notSent;
				}
				throw error;
			});
		},
		// Here rather than in `mutate()`'s `onSuccess`, which is dropped if the modal unmounts first. The
		// instance comes from the request, since the page can have moved to another one by then.
		onSuccess: (written, { entityId, project, file, payload }) => {
			if (written !== notSent && payload !== undefined) {
				forgetReplacedPath(queryClient, entityId, `${project}/${file}`);
			}
		},
	});
	const NewFileFolderSchema = z.object({
		name: z
			.string()
			.nonempty({ error: 'Please enter a valid name.' })
			.regex(/^[a-zA-Z0-9_\- .]*$/, {
				error: 'Names can only contain letters, numbers, underscores, hyphens, periods, and spaces.',
			})
			.max(50, { error: 'Names cannot be longer than 50 characters.' })
			.trim(),
	});

	const form = useForm({
		resolver: zodResolver(NewFileFolderSchema),
		defaultValues: {
			name: '',
		},
	});

	const submitForm = useCallback(async (data: z.infer<typeof NewFileFolderSchema>) => {
		if (!openedEntry || !type) {
			return;
		}
		const signOutGeneration = authStore.getSignOutGeneration(instanceParams.entityId);
		const splitPath = openedEntry.path.split('/');
		const filePath = (
			isDirectory(openedEntry)
				? splitPath.slice(1)
				: splitPath.slice(1, -1)
		).join('/');
		const file = filePath ? `${filePath}/${data.name}` : data.name;
		const fullPath = `${openedEntry.project}/${file}`;
		const cancellation = new AbortController();
		cancelOnClose.current = cancellation;
		// A name collision is no longer a hard error: let the user confirm overwriting the
		// existing file (or merging into the existing directory) instead.
		if (entryExists(fullPath)) {
			const confirmed = await confirmOverwrite({
				files: type === 'file' ? [fullPath] : [],
				directories: type === 'directory' ? [fullPath] : [],
			});
			if (!confirmed || cancellation.signal.aborted) {
				return;
			}
		}
		addFolderFile(
			{
				file,
				project: openedEntry.project,
				payload: type === 'directory' ? undefined : '',
				...instanceParams,
				signOutGeneration,
			},
			{
				onSuccess: written => {
					if (written === notSent) {
						return;
					}
					void reloadRootEntries();
					closeModal();
					form.reset();
					const treeId = [openedEntry.project, filePath, data.name].filter(excludeFalsy).join('/');
					setFocusedItem(treeId);
					setSelectedItems([treeId]);
					if (type === 'directory') {
						// With the folders above it, or it would have no row to focus.
						const folders = treeId.split('/').map((_, i, parts) => parts.slice(0, i + 1).join('/'));
						setExpandedItems(expandedItems => [...new Set([...expandedItems, ...folders])]);
						// Land keyboard focus on the new directory in the tree.
						setWatchedValue('FocusFileTree', treeId);
					} else {
						// Land keyboard focus in the editor, now showing the new file.
						setWatchedValue('FocusEditor', true);
					}
				},
			},
		);
	}, [
		addFolderFile,
		form,
		closeModal,
		instanceParams,
		openedEntry,
		entryExists,
		reloadRootEntries,
		setExpandedItems,
		setFocusedItem,
		setSelectedItems,
		type,
	]);

	const onCancelClick = useCallback(() => {
		closeModal();
		form.reset();
	}, [closeModal, form]);

	return (
		<Dialog onOpenChange={closeModal} open={!!type && canWrite}>
			<DialogContent
				aria-describedby={undefined}
				className="text-popover-foreground"
				// The bare `autoFocus` attribute loses a focus race here: the context menu
				// is closing as this dialog opens, and its focus teardown lands on <body>
				// after the input would have been focused. Drive focus explicitly on open
				// (deferred a frame so it wins) instead of relying on the attribute.
				onOpenAutoFocus={event => {
					event.preventDefault();
					requestAnimationFrame(() => form.setFocus('name'));
				}}
			>
				<Form {...form}>
					<form
						id={`instance-add-app-${type}-form`}
						name={`instance-add-app-${type}-form`}
						onSubmit={form.handleSubmit(submitForm)}
					>
						<DialogHeader>
							<DialogTitle>Add {type}</DialogTitle>
							<DialogDescription>
								Enter the name of the {type} you want to add{type === 'file' ? ", don't forget the extension" : ''}!
							</DialogDescription>
						</DialogHeader>

						<FormField
							control={form.control}
							name="name"
							render={({ field }) => (
								<FormItem className="my-2">
									<FormLabel>Name</FormLabel>
									<LengthLimitedInput
										disabled={isPending}
										type="text"
										autoComplete="off"
										autoCapitalize="off"
										maxLength={NewFileFolderSchema.shape.name.maxLength!}
										{...field}
									/>
									<FormMessage />
								</FormItem>
							)}
						/>

						<DialogFooter>
							<div className="flex justify-between w-full">
								<Button type="button" variant="ghostOutline" onClick={onCancelClick}>
									Cancel
								</Button>
								<Button
									variant="positiveOutline"
									type="submit"
									disabled={isPending}
								>
									<Plus /> Add {type}
								</Button>
							</div>
						</DialogFooter>
					</form>
				</Form>
			</DialogContent>
		</Dialog>
	);
}
