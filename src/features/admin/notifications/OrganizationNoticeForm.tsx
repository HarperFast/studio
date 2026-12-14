import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radioGroup';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { ClusterSearch } from '@/features/admin/components/ClusterSearch';
import { OrganizationPicker } from '@/features/admin/grants/components/OrganizationPicker';
import {
	NoticeSourceIds,
	OrganizationNoticeDraft,
	useCreateOrganizationNoticeMutation,
} from '@/features/admin/notifications/mutations/useOrganizationNoticeMutation';
import {
	parseWindowBound,
	WINDOW_INPUT_MAX,
	WINDOW_INPUT_MIN,
} from '@/features/admin/notifications/notificationWindowInput';
import { useNamedOrganization } from '@/features/admin/upgrades/components/EntityRefs';
import { sessionChangedSince, withSession } from '@/features/admin/upgrades/staffWrite';
import { describeError } from '@/react-query/queryClient';
import { useId, useRef, useState } from 'react';
import { toast } from 'sonner';

const TYPES = [
	{ value: 'info', label: 'Info' },
	{ value: 'maintenance', label: 'Maintenance' },
	{ value: 'warning', label: 'Warning' },
	{ value: 'critical', label: 'Critical' },
];

const TITLE_MAX = 200;
const MESSAGE_MAX = 5000;

/**
 * A notice for one organization's members (`POST /Admin/OrganizationNotification/`), optionally about one of its
 * clusters. Studio can neither list nor end these notices, so each needs an end time.
 */
/** Who receives the notice, by name, before it is posted. */
function Recipients({ organizationId, email, webhook }: { organizationId: string; email: boolean; webhook: boolean }) {
	const organization = useNamedOrganization(organizationId);
	const name = organization?.name ?? organizationId;
	const also = [email && 'by email now', webhook && "to the organization's webhooks now"].filter(Boolean);
	return (
		<p role="status" className="rounded-md border p-3 text-sm">
			Goes to every member of <strong>{name}</strong>, in Studio for the times above
			{also.length ? `, and ${also.join(' and ')}` : ''}.
		</p>
	);
}

export function OrganizationNoticeForm({ sourceIds, served, clusterSearch, onClose }: {
	/** Kept by the dialog, which stays mounted, so a resend from a reopened dialog is still the same notice. */
	sourceIds: NoticeSourceIds;
	/** Whether central manager still answers the routes; the draft stays, but nothing is sent while it does not. */
	served: boolean;
	/** Picking a cluster searches clusters, which needs cluster:read. */
	clusterSearch: boolean;
	onClose: () => void;
}) {
	const id = useId();
	const mutation = useCreateOrganizationNoticeMutation();
	const startRef = useRef<HTMLInputElement>(null);
	const endRef = useRef<HTMLInputElement>(null);
	const [target, setTarget] = useState<'organization' | 'cluster'>('organization');
	const [organizationId, setOrganizationId] = useState('');
	const [cluster, setCluster] = useState<{ clusterId: string; organizationId: string; label: string } | null>(null);
	const [type, setType] = useState('info');
	const [title, setTitle] = useState('');
	const [message, setMessage] = useState('');
	const [url, setUrl] = useState('');
	const [startAt, setStartAt] = useState('');
	const [endAt, setEndAt] = useState('');
	const [email, setEmail] = useState(false);
	const [webhook, setWebhook] = useState(false);
	const [formError, setFormError] = useState<string | null>(null);

	const chosen = target === 'cluster' ? cluster?.organizationId : organizationId;

	const submit = () => {
		const organization = chosen;
		if (!organization) { return setFormError(target === 'cluster' ? 'Pick the cluster.' : 'Pick the organization.'); }
		if (!title.trim() || title.trim().length > TITLE_MAX) {
			return setFormError(`Give a title of at most ${TITLE_MAX} characters.`);
		}
		if (!message.trim() || message.trim().length > MESSAGE_MAX) {
			return setFormError(`Give a message of at most ${MESSAGE_MAX} characters.`);
		}
		const link = url.trim();
		if (link && !/^https:\/\/[^\s]+$/i.test(link)) { return setFormError('The link must be an https:// address.'); }
		const start = parseWindowBound(startAt, 'start', startRef.current?.validity.badInput);
		if (!start.ok) { return setFormError(start.error); }
		const end = parseWindowBound(endAt, 'end', endRef.current?.validity.badInput);
		if (!end.ok) { return setFormError(end.error); }
		if (!end.iso) { return setFormError('Give an end time: this page cannot end an organization notice later.'); }
		// Central manager starts a notice with no start time now, so the end must be after that.
		if (Date.parse(end.iso) <= (start.iso ? Date.parse(start.iso) : Date.now())) {
			return setFormError(start.iso ? 'End time must be after start time.' : 'End time must be in the future.');
		}
		setFormError(null);
		const draft: OrganizationNoticeDraft = {
			organizationId: organization,
			...(target === 'cluster' && cluster ? { clusterId: cluster.clusterId } : {}),
			type,
			title: title.trim(),
			message: message.trim(),
			...(link ? { url: link } : {}),
			...(start.iso ? { startAt: start.iso } : {}),
			endAt: end.iso,
			channels: ['studio', ...(email ? ['email'] : []), ...(webhook ? ['webhook'] : [])],
		};
		const write = withSession({ draft });
		mutation.mutate({ ...write, sourceId: sourceIds.sourceIdFor(draft, write.session) }, {
			onSuccess: (_answer, { sourceId, session }) => {
				sourceIds.forget(sourceId);
				if (sessionChangedSince(session)) { return; }
				toast.success('Notice posted', {
					description: start.iso
						? `The organization’s members see it in Studio from ${new Date(start.iso).toLocaleString()}.`
						: 'The organization’s members see it in Studio now.',
				});
				onClose();
			},
		});
	};

	return (
		<>
			<div className="flex flex-col gap-4">
				{clusterSearch && (
					<RadioGroup
						aria-label="What the notice is about"
						value={target}
						onValueChange={(value) => setTarget(value as typeof target)}
					>
						<div className="flex items-center gap-2">
							<RadioGroupItem id={`${id}-organization`} value="organization" />
							<Label htmlFor={`${id}-organization`}>About the organization</Label>
						</div>
						<div className="flex items-center gap-2">
							<RadioGroupItem id={`${id}-cluster`} value="cluster" />
							<Label htmlFor={`${id}-cluster`}>About one of its clusters</Label>
						</div>
					</RadioGroup>
				)}
				{target === 'organization'
					? (
						<div className="flex flex-col gap-2">
							<Label htmlFor={`${id}-org`}>Organization</Label>
							<OrganizationPicker id={`${id}-org`} value={organizationId} onChange={setOrganizationId} />
						</div>
					)
					: cluster
					? (
						<div className="flex items-center justify-between gap-2 rounded-md border p-2 text-sm">
							<span>{cluster.label}</span>
							<Button variant="ghost" size="sm" onClick={() => setCluster(null)}>Change</Button>
						</div>
					)
					: (
						<ClusterSearch
							onPick={(match) =>
								setCluster({
									clusterId: match.clusterId,
									organizationId: match.organizationId,
									label: `${match.clusterName} (${match.clusterId}), ${match.organizationName}`,
								})}
						/>
					)}
				<p className="text-xs text-muted-foreground">
					Every member of the organization sees it, whichever cluster it is about.
				</p>
				<div className="flex flex-col gap-2">
					<Label htmlFor={`${id}-type`}>Type</Label>
					<Select value={type} onValueChange={setType}>
						<SelectTrigger id={`${id}-type`} className="w-full">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{TYPES.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
						</SelectContent>
					</Select>
				</div>
				<div className="flex flex-col gap-2">
					<Label htmlFor={`${id}-title`}>Title</Label>
					<Input
						id={`${id}-title`}
						value={title}
						maxLength={TITLE_MAX}
						onChange={(event) => setTitle(event.target.value)}
					/>
				</div>
				<div className="flex flex-col gap-2">
					<Label htmlFor={`${id}-message`}>Message</Label>
					<Textarea
						id={`${id}-message`}
						rows={3}
						value={message}
						onChange={(event) => setMessage(event.target.value)}
					/>
				</div>
				<div className="flex flex-col gap-2">
					<Label htmlFor={`${id}-url`}>Link (optional)</Label>
					<Input
						id={`${id}-url`}
						value={url}
						placeholder="https://status.harper.io"
						onChange={(event) => setUrl(event.target.value)}
					/>
				</div>
				<div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
					<div className="flex flex-col gap-2">
						<Label htmlFor={`${id}-start`}>Shown in Studio from (local time, optional)</Label>
						<Input
							id={`${id}-start`}
							ref={startRef}
							type="datetime-local"
							min={WINDOW_INPUT_MIN}
							max={WINDOW_INPUT_MAX}
							value={startAt}
							onChange={(event) => setStartAt(event.target.value)}
						/>
					</div>
					<div className="flex flex-col gap-2">
						<Label htmlFor={`${id}-end`}>Shown in Studio until (local time)</Label>
						<Input
							id={`${id}-end`}
							ref={endRef}
							type="datetime-local"
							min={WINDOW_INPUT_MIN}
							max={WINDOW_INPUT_MAX}
							value={endAt}
							onChange={(event) => setEndAt(event.target.value)}
						/>
					</div>
				</div>
				<div className="flex flex-col gap-2">
					<span className="text-sm font-medium">Also send it now by</span>
					<p className="text-xs text-muted-foreground">
						Email and webhook go out when the notice is posted, whatever its start.
					</p>
					<div className="flex items-center gap-2">
						<Switch id={`${id}-email`} checked={email} onCheckedChange={setEmail} />
						<Label htmlFor={`${id}-email`}>Email</Label>
					</div>
					<div className="flex items-center gap-2">
						<Switch id={`${id}-webhook`} checked={webhook} onCheckedChange={setWebhook} />
						<Label htmlFor={`${id}-webhook`}>Webhook</Label>
					</div>
				</div>
				{chosen && <Recipients organizationId={chosen} email={email} webhook={webhook} />}
				{!served && (
					<p role="alert" className="text-sm text-destructive">
						Organization notices can't be posted right now: Central Manager isn't answering. The draft stays.
					</p>
				)}
				{(formError || mutation.isError) && (
					<p role="alert" className="text-sm text-destructive">{formError ?? describeError(mutation.error).message}</p>
				)}
			</div>
			<DialogFooter>
				<Button variant="ghostOutline" onClick={onClose} disabled={mutation.isPending}>Cancel</Button>
				<Button variant="submit" onClick={submit} disabled={mutation.isPending || !served}>
					{mutation.isPending ? 'Posting…' : 'Post notice'}
				</Button>
			</DialogFooter>
		</>
	);
}
