import { DataTable } from '@/components/DataTable';
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from '@/components/ui/alertDialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { useUpgradeRoutesServed } from '@/features/admin/components/AdminShell';
import {
	NotificationDraft,
	useCreateNotificationMutation,
	useDeleteNotificationMutation,
	useUpdateNotificationMutation,
} from '@/features/admin/notifications/mutations/useNotificationMutations';
import { organizationNoticeMutationKey } from '@/features/admin/notifications/mutations/useOrganizationNoticeMutation';
import {
	parseWindowBound,
	toInputValue,
	WINDOW_INPUT_MAX,
	WINDOW_INPUT_MIN,
} from '@/features/admin/notifications/notificationWindowInput';
import { OrganizationNoticeForm } from '@/features/admin/notifications/OrganizationNoticeForm';
import { NotificationLink } from '@/features/notifications/components/NotificationLink';
import { useNotifications } from '@/features/notifications/hooks';
import { getSeverityConfig, parseNotificationLink, toMs } from '@/features/notifications/notificationHelpers';
import { hasStaffPermission, useCloudAuth } from '@/hooks/useAuth';
import { SystemStatusNotification } from '@/integrations/api/api.patch';
import { ColumnDef } from '@/lib/table';
import { useIsMutating } from '@tanstack/react-query';
import { PencilIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

const TYPE_OPTIONS = [
	{ value: 'error', label: 'Error / Outage' },
	{ value: 'warning', label: 'Warning' },
	{ value: 'maintenance', label: 'Maintenance' },
	{ value: 'info', label: 'Info' },
];

function formatWindow(notification: SystemStatusNotification): string {
	const start = toMs(notification.startAt);
	const end = toMs(notification.endAt);
	if (start === null && end === null) { return 'Always'; }
	const fmt = (ms: number | null) => (ms === null ? '—' : new Date(ms).toLocaleString());
	return `${fmt(start)} → ${fmt(end)}`;
}

export function NotificationsAdminIndex() {
	const { data, isLoading } = useNotifications();
	const [formOpen, setFormOpen] = useState(false);
	const [editing, setEditing] = useState<SystemStatusNotification | null>(null);
	const [deleteTarget, setDeleteTarget] = useState<SystemStatusNotification | null>(null);
	const deleteMutation = useDeleteNotificationMutation();

	const openCreate = useCallback(() => {
		setEditing(null);
		setFormOpen(true);
	}, []);
	const openEdit = useCallback((notification: SystemStatusNotification) => {
		setEditing(notification);
		setFormOpen(true);
	}, []);

	const columns = useMemo<ColumnDef<SystemStatusNotification>[]>(
		() => buildColumns({ openEdit, onDelete: setDeleteTarget }),
		[openEdit],
	);

	return (
		<div className="max-w-5xl">
			<div className="flex items-start justify-between gap-4">
				<div>
					<h1 className="text-2xl font-light">Notifications</h1>
					<p className="mt-2 text-sm text-muted-foreground">
						System-wide notices shown to all users in the notification center. Times are stored in UTC.
					</p>
				</div>
				<Button variant="submit" onClick={openCreate} className="shrink-0">
					<PlusIcon />
					New notification
				</Button>
			</div>

			<div className="mt-6">
				{isLoading ? <Skeleton className="h-40 w-full" /> : <DataTable columns={columns} data={data ?? []} />}
			</div>

			<NotificationFormDialog open={formOpen} onOpenChange={setFormOpen} editing={editing} />

			<AlertDialog open={!!deleteTarget} onOpenChange={(open) => !open && setDeleteTarget(null)}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>Delete notification?</AlertDialogTitle>
						<AlertDialogDescription>
							This removes it for everyone immediately. This can't be undone.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>Cancel</AlertDialogCancel>
						<AlertDialogAction
							disabled={deleteMutation.isPending}
							onClick={(event) => {
								event.preventDefault();
								if (!deleteTarget) { return; }
								deleteMutation.mutate(deleteTarget.id, { onSuccess: () => setDeleteTarget(null) });
							}}
						>
							{deleteMutation.isPending ? 'Deleting…' : 'Delete'}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
}

function buildColumns(
	{ openEdit, onDelete }: {
		openEdit: (notification: SystemStatusNotification) => void;
		onDelete: (notification: SystemStatusNotification) => void;
	},
): ColumnDef<SystemStatusNotification>[] {
	return [
		{
			header: 'Type',
			accessorKey: 'type',
			size: 12,
			cell: ({ row }) => {
				const { label, badgeVariant } = getSeverityConfig(row.original.type);
				return <Badge variant={badgeVariant}>{row.original.type || label}</Badge>;
			},
		},
		{
			header: 'Message',
			accessorKey: 'message',
			size: 40,
			cell: ({ row }) => <span className="line-clamp-2 break-words">{row.original.message}</span>,
		},
		{
			header: 'Active window (local)',
			size: 28,
			cell: ({ row }) => <span className="text-sm text-muted-foreground">{formatWindow(row.original)}</span>,
		},
		{
			header: 'Link',
			size: 8,
			cell: ({ row }) =>
				row.original.url
					? <NotificationLink url={row.original.url} className="text-sm text-primary hover:underline dark:text-white" />
					: <span className="text-muted-foreground">—</span>,
		},
		{
			header: '',
			id: 'actions',
			size: 12,
			cell: ({ row }) => (
				<div className="flex justify-end gap-1">
					<Button variant="ghost" size="icon" aria-label="Edit" onClick={() => openEdit(row.original)}>
						<PencilIcon />
					</Button>
					<Button
						variant="destructiveGhost"
						size="icon"
						aria-label="Delete"
						onClick={() => onDelete(row.original)}
					>
						<Trash2Icon />
					</Button>
				</div>
			),
		},
	];
}

function NotificationFormDialog({
	open,
	onOpenChange,
	editing,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	editing: SystemStatusNotification | null;
}) {
	const createMutation = useCreateNotificationMutation();
	const updateMutation = useUpdateNotificationMutation();
	const { user } = useCloudAuth();
	// An organization audience posts through a route that arrived with the automatic-upgrade ones, and picks the
	// organization from the admin organization search (org:read).
	const served = useUpgradeRoutesServed(user);
	const offered = served && hasStaffPermission(user, 'org:read');
	const [audience, setAudience] = useState<'everyone' | 'organization'>('everyone');
	const [noticeNonce, setNoticeNonce] = useState(() => crypto.randomUUID());
	// Once chosen, the organization form stays: a failed refresh must never swap it for the form that posts to everyone.
	const audiences = !editing && (offered || audience === 'organization');
	const noticePending = useIsMutating({ mutationKey: organizationNoticeMutationKey }) > 0;
	const isPending = createMutation.isPending || updateMutation.isPending || noticePending;

	const [type, setType] = useState('error');
	const [message, setMessage] = useState('');
	const [url, setUrl] = useState('');
	const [startAt, setStartAt] = useState('');
	const [endAt, setEndAt] = useState('');
	const startInputRef = useRef<HTMLInputElement>(null);
	const endInputRef = useRef<HTMLInputElement>(null);
	const [error, setError] = useState<string | null>(null);

	// Reset the form to the edited row (or blanks for create) each time the dialog opens.
	useEffect(() => {
		if (!open) { return; }
		setAudience('everyone');
		setNoticeNonce(crypto.randomUUID());
		setType(editing?.type ?? 'error');
		setMessage(editing?.message ?? '');
		setUrl(editing?.url ?? '');
		setStartAt(toInputValue(editing?.startAt));
		setEndAt(toInputValue(editing?.endAt));
		setError(null);
	}, [open, editing]);

	const submit = () => {
		const trimmedMessage = message.trim();
		if (!trimmedMessage) {
			setError('Message is required.');
			return;
		}
		const start = parseWindowBound(startAt, 'start', startInputRef.current?.validity.badInput);
		if (!start.ok) {
			setError(start.error);
			return;
		}
		const end = parseWindowBound(endAt, 'end', endInputRef.current?.validity.badInput);
		if (!end.ok) {
			setError(end.error);
			return;
		}
		if (start.iso && end.iso && Date.parse(end.iso) <= Date.parse(start.iso)) {
			setError('End time must be after start time.');
			return;
		}
		// Validate the link with the same parser the UI renders with, so the form can't save a URL the
		// notification would then silently drop (an unsafe scheme, or a typo'd `htp://…`).
		const trimmedUrl = url.trim();
		if (trimmedUrl && !parseNotificationLink(trimmedUrl)) {
			setError('Link must be an http(s) URL, a mailto: address, or a path starting with “/”.');
			return;
		}
		setError(null);

		const draft: NotificationDraft = {
			type,
			message: trimmedMessage,
			url: trimmedUrl || null,
			startAt: start.iso,
			endAt: end.iso,
		};
		const onSuccess = () => onOpenChange(false);
		if (editing) {
			updateMutation.mutate({ id: editing.id, draft }, { onSuccess });
		} else {
			createMutation.mutate(draft, { onSuccess });
		}
	};

	return (
		<Dialog open={open} onOpenChange={(next) => (next || !isPending) && onOpenChange(next)}>
			<DialogContent className="max-h-[90vh] overflow-y-auto">
				<DialogHeader>
					<DialogTitle>{editing ? 'Edit notification' : 'New notification'}</DialogTitle>
					<DialogDescription>
						{audience === 'organization'
							? 'Shown to one organization’s members in Studio, and by email or webhook if you choose.'
							: 'Shown to all users. Leave start/end empty for an open-ended window.'}
					</DialogDescription>
				</DialogHeader>

				{audiences && (
					<div className="flex flex-col gap-2">
						<Label htmlFor="notification-audience">Audience</Label>
						<Select
							value={audience}
							disabled={isPending}
							onValueChange={(value) => setAudience(value as typeof audience)}
						>
							<SelectTrigger id="notification-audience" className="w-full">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="everyone">Everyone</SelectItem>
								<SelectItem value="organization">One organization, or one of its clusters</SelectItem>
							</SelectContent>
						</Select>
					</div>
				)}

				{audiences && audience === 'organization'
					? (
						<OrganizationNoticeForm
							dialogNonce={noticeNonce}
							served={served}
							clusterSearch={hasStaffPermission(user, 'cluster:read')}
							onClose={() => onOpenChange(false)}
						/>
					)
					: (
						<>
							<div className="flex flex-col gap-4">
								<div className="flex flex-col gap-2">
									<Label htmlFor="notification-type">Type</Label>
									<Select value={type} onValueChange={setType}>
										<SelectTrigger id="notification-type" className="w-full">
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											{TYPE_OPTIONS.map((option) => (
												<SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
											))}
										</SelectContent>
									</Select>
								</div>

								<div className="flex flex-col gap-2">
									<Label htmlFor="notification-message">Message</Label>
									<Textarea
										id="notification-message"
										rows={3}
										value={message}
										onChange={(event) => setMessage(event.target.value)}
										placeholder="The Fabric control plane will be undergoing maintenance…"
									/>
								</div>

								<div className="flex flex-col gap-2">
									<Label htmlFor="notification-url">Link (optional)</Label>
									<Input
										id="notification-url"
										value={url}
										onChange={(event) => setUrl(event.target.value)}
										placeholder="https://status.harper.io  or  /organizations"
									/>
									<p className="text-xs text-muted-foreground">
										An absolute URL opens in a new tab; a path like <code>/organizations</code> links inside Studio.
									</p>
								</div>

								<div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
									<div className="flex flex-col gap-2">
										<Label htmlFor="notification-start">Start (local time)</Label>
										<Input
											id="notification-start"
											ref={startInputRef}
											type="datetime-local"
											min={WINDOW_INPUT_MIN}
											max={WINDOW_INPUT_MAX}
											value={startAt}
											onChange={(event) => setStartAt(event.target.value)}
										/>
									</div>
									<div className="flex flex-col gap-2">
										<Label htmlFor="notification-end">End (local time)</Label>
										<Input
											id="notification-end"
											ref={endInputRef}
											type="datetime-local"
											min={WINDOW_INPUT_MIN}
											max={WINDOW_INPUT_MAX}
											value={endAt}
											onChange={(event) => setEndAt(event.target.value)}
										/>
									</div>
								</div>

								{error && <p className="text-sm text-destructive">{error}</p>}
							</div>

							<DialogFooter>
								<Button variant="ghostOutline" onClick={() => onOpenChange(false)} disabled={isPending}>
									Cancel
								</Button>
								<Button variant="submit" onClick={submit} disabled={isPending}>
									{isPending ? 'Saving…' : editing ? 'Save changes' : 'Create'}
								</Button>
							</DialogFooter>
						</>
					)}
			</DialogContent>
		</Dialog>
	);
}
