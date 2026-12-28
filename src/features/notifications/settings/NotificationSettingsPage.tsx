import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ServerRefusal } from '@/components/ServerRefusal';
import { isStale, StaleNotice } from '@/components/StaleNotice';
import { SubNavMenu } from '@/components/SubNavMenu';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import {
	MAX_NOTIFICATION_EMAILS,
	type NotificationSettings,
	notificationSettingsQueryKey,
	notificationSettingsQueryOptions,
	saveNotificationSettings,
} from '@/features/notifications/settings/notificationSettings';
import { OrgPageLayout } from '@/features/organization/components/OrgPageLayout';
import { SettingsSection } from '@/features/organization/settings/SettingsSection';
import { canManageNotificationSettings, useUpgradesAvailable } from '@/features/upgrades/hooks';
import { upgradeScheduleQueryOptions } from '@/features/upgrades/queries';
import { useCloudAuth } from '@/hooks/useAuth';
import { writeToClipboard } from '@/hooks/useCopyToClipboard';
import { errorStatus } from '@/lib/errorStatus';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { CheckIcon, CopyIcon, PlusIcon, XIcon } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Where an organization's notices go besides Studio: extra email addresses and one signed webhook. Organization
 * admins only (central manager's `PUT` is admin-only), and only while the organization's automatic upgrades are on:
 * the routes answer whatever the mode, so the schedule gate is what keeps this page dark (docs/automatic-upgrades.md).
 */
export function NotificationSettingsPage() {
	const { organizationId } = useParams({ strict: false }) as { organizationId: string };
	const { user } = useCloudAuth();
	const gate = useQuery(upgradeScheduleQueryOptions(organizationId));
	const available = useUpgradesAvailable(organizationId);
	const canManage = canManageNotificationSettings(user, organizationId);

	let content: ReactNode;
	if (gate.isPending) {
		content = <Skeleton role="status" aria-label="Loading the notification settings" className="h-48 w-full" />;
	} else if (!available && gate.error) {
		content = (
			<ServerRefusal
				title="Automatic upgrades couldn't be checked"
				error={gate.error}
				onRetry={() => void gate.refetch()}
				retrying={gate.isFetching}
			/>
		);
	} else if (!available) {
		content = (
			<p className="text-sm text-muted-foreground">Notification settings aren't available for this organization.</p>
		);
	} else if (!canManage) {
		content = (
			<p className="text-sm text-muted-foreground">Only organization admins can change notification settings.</p>
		);
	} else {
		// Keyed by organization, so nothing typed or revealed for one organization carries into another's page.
		content = <NotificationSettingsEditor key={organizationId} organizationId={organizationId} />;
	}

	return (
		<>
			<SubNavMenu />
			<OrgPageLayout>
				<div className="max-w-3xl space-y-6 pb-12 text-foreground">
					<div>
						<h2 className="text-2xl font-light">Notification delivery</h2>
						<p className="text-sm text-muted-foreground">
							Where this organization's notices go besides Studio, such as automatic upgrade reminders. Each member
							chooses whether they get them by email on{' '}
							<Link to="/notifications" className="text-primary underline underline-offset-2 dark:text-white">
								their Notifications page
							</Link>
							.
						</p>
					</div>
					{content}
				</div>
			</OrgPageLayout>
		</>
	);
}

function NotificationSettingsEditor({ organizationId }: { organizationId: string }) {
	const settingsQuery = useQuery(notificationSettingsQueryOptions(organizationId, true));
	const { data: settings, error, isPending, isFetching } = settingsQuery;
	// Shown once: central manager returns a signing secret only in the response that created it.
	const [newSecret, setNewSecret] = useState<string | null>(null);
	const retry = () => void settingsQuery.refetch();

	if (isPending) {
		return <Skeleton role="status" aria-label="Loading the notification settings" className="h-48 w-full" />;
	}
	if (error && !settings) {
		return (
			<ServerRefusal title="The settings couldn't be loaded" error={error} onRetry={retry} retrying={isFetching} />
		);
	}
	if (!settings) {
		return (
			<p className="text-sm text-muted-foreground">Notification settings aren't available for this organization.</p>
		);
	}
	return (
		<>
			{/* Keyed by the secret, so a replacement never inherits the previous one's "Copied". */}
			{newSecret && <SecretReveal key={newSecret} secret={newSecret} onDone={() => setNewSecret(null)} />}
			{/* A failed refetch keeps the form, and any draft in it, on the settings already read. */}
			{isStale(settingsQuery) && (
				<StaleNotice
					what="the notification settings"
					readAt={settingsQuery.dataUpdatedAt}
					onRetry={retry}
					retrying={isFetching}
				/>
			)}
			<SettingsForm organizationId={organizationId} settings={settings} onSecret={setNewSecret} />
		</>
	);
}

type Confirming = 'remove' | 'rotate' | null;

/** A save Studio stopped before sending, for a reason the admin can act on. */
class SaveStopped extends Error {}

function SettingsForm({
	organizationId,
	settings,
	onSecret,
}: {
	organizationId: string;
	settings: NotificationSettings;
	onSecret: (secret: string) => void;
}) {
	const queryClient = useQueryClient();
	// The stored settings the fields started from.
	const [shown, setShown] = useState(settings);
	const [emails, setEmails] = useState(settings.emails);
	const [draftEmail, setDraftEmail] = useState('');
	const [webhookUrl, setWebhookUrl] = useState(settings.webhookUrl ?? '');
	const [rotate, setRotate] = useState(false);
	const [emailProblem, setEmailProblem] = useState<string | null>(null);
	const [urlProblem, setUrlProblem] = useState<string | null>(null);
	// Save was pressed with an address typed but not added: the admin adds it or leaves it out first.
	const [draftPending, setDraftPending] = useState(false);
	const [confirming, setConfirming] = useState<Confirming>(null);
	const showStored = (stored: NotificationSettings) => {
		setShown(stored);
		setEmails(stored.emails);
		setWebhookUrl(stored.webhookUrl ?? '');
		setRotate(false);
	};

	const save = useMutation({
		// The one-time signing secret goes straight to the caller's state, never into the mutation's data.
		mutationFn: async (savedEmails: string[]) => {
			// CM's PUT replaces both fields, so a field the admin left alone goes as CM holds it now, read just before the
			// save, not as first shown: another admin's change to it since then survives this save. Without that read
			// (failed, or cancelled by a sign-out) nothing is sent.
			const latest = await queryClient
				.fetchQuery({ ...notificationSettingsQueryOptions(organizationId, true), staleTime: 0 })
				.catch((error: unknown) => {
					throw new SaveStopped("The latest settings couldn't be read, so nothing was saved. Try again.", {
						cause: error,
					});
				});
			if (!latest) { throw new SaveStopped("Notification settings aren't available any more, so nothing was saved."); }
			const emailsEdited = savedEmails.join('\n') !== shown.emails.join('\n');
			const urlEdited = webhookUrl !== (shown.webhookUrl ?? '');
			const url = (urlEdited ? webhookUrl.trim() : latest.webhookUrl) || null;
			// A removal or a new secret was confirmed for the URL the admin saw; another admin's URL is not theirs to change.
			const removing = urlEdited && !url;
			if ((removing || (rotate && !urlEdited)) && latest.webhookUrl !== shown.webhookUrl) {
				throw new SaveStopped(
					'The webhook URL changed since you opened this page, so nothing was saved. Load the latest settings and try again.',
				);
			}
			const { settings: saved, webhookSecret } = await saveNotificationSettings(organizationId, {
				emails: emailsEdited ? savedEmails : latest.emails,
				webhookUrl: url,
				...(rotate && url ? { rotateWebhookSecret: true } : {}),
			});
			if (webhookSecret) { onSecret(webhookSecret); }
			return saved;
		},
		meta: { skipGlobalErrorToast: true },
		// A read already out could answer after the save and put the old settings back.
		onMutate: () => queryClient.cancelQueries({ queryKey: notificationSettingsQueryKey(organizationId) }),
		onError: (error) => {
			// A refusal is shown inline as central manager words it; anything else is also reported.
			if (!(error instanceof SaveStopped) && (errorStatus(error) ?? 500) >= 500) { console.error(error); }
		},
		onSuccess: async (saved) => {
			// Again: a read that started while the save was out would answer with what it replaced.
			await queryClient.cancelQueries({ queryKey: notificationSettingsQueryKey(organizationId) });
			// A save that answers late never replaces a newer record read since.
			const cached = queryClient.getQueryData<NotificationSettings>(notificationSettingsQueryKey(organizationId));
			const older = Date.parse(saved.updatedAt ?? '') < Date.parse(cached?.updatedAt ?? '');
			if (!older) {
				queryClient.setQueryData(notificationSettingsQueryKey(organizationId), saved);
				showStored(saved);
			}
			setRotate(false);
		},
	});

	// A save replaces the whole record, so the fields follow the stored settings until they are edited, and say so when
	// another change lands after that. A typed address not yet added counts as an edit.
	const edited = rotate || draftEmail.trim() !== '' || webhookUrl !== (shown.webhookUrl ?? '')
		|| emails.join('\n') !== shown.emails.join('\n');
	if (settings !== shown && !edited && !save.isPending) { showStored(settings); }
	const changedElsewhere = edited && settings.updatedAt !== shown.updatedAt;

	// "Saved." describes the settings as saved, so it goes with the first edit after.
	const edit = () => {
		if (!save.isPending) { save.reset(); }
	};

	const full = emails.length >= MAX_NOTIFICATION_EMAILS;
	/** Adds the typed address; false, with the reason shown, when it can't be added. */
	const addEmail = (): string[] | null => {
		const email = draftEmail.trim();
		if (!EMAIL.test(email)) {
			setEmailProblem('Enter an email address, such as ops@example.com.');
			return null;
		}
		if (emails.some((existing) => existing.toLowerCase() === email.toLowerCase())) {
			setEmailProblem(`${email} is already in the list.`);
			return null;
		}
		if (full) {
			setEmailProblem(`The list is full at ${MAX_NOTIFICATION_EMAILS} addresses. Remove one to add another.`);
			return null;
		}
		const next = [...emails, email];
		setEmailProblem(null);
		setEmails(next);
		setDraftEmail('');
		setDraftPending(false);
		edit();
		return next;
	};

	const storedUrl = shown.webhookUrl ?? '';
	const submit = (savedEmails: string[], { confirmed = false } = {}) => {
		const url = webhookUrl.trim();
		if (url && !url.startsWith('https://')) {
			setUrlProblem('The webhook URL must start with https://.');
			return;
		}
		setUrlProblem(null);
		if (!confirmed) {
			// Removing the URL deletes the secret, and a new secret stops the old one verifying: both need saying first.
			if (!url && storedUrl && settings.webhookSecretSet) {
				setConfirming('remove');
				return;
			}
			if (rotate && url) {
				setConfirming('rotate');
				return;
			}
		}
		save.mutate(savedEmails);
	};

	const onSubmit = (event: FormEvent) => {
		event.preventDefault();
		if (draftEmail.trim()) {
			setDraftPending(true);
			return;
		}
		submit(emails);
	};

	return (
		<form onSubmit={onSubmit} className="space-y-6">
			{changedElsewhere && (
				<Alert variant="warning">
					<AlertTitle className="line-clamp-none">These settings changed since you opened them</AlertTitle>
					<AlertDescription>
						<p>Saving applies your edits; anything you didn't change keeps its latest stored value.</p>
						<Button
							type="button"
							size="sm"
							variant="outline"
							className="mt-2"
							disabled={save.isPending}
							onClick={() => {
								setDraftEmail('');
								setDraftPending(false);
								showStored(settings);
							}}
						>
							Discard edits and load the latest
						</Button>
					</AlertDescription>
				</Alert>
			)}
			<fieldset disabled={save.isPending} className="space-y-6">
				<SettingsSection title="Email addresses">
					<p className="text-sm text-muted-foreground">
						These addresses get every emailed notice, besides the members who choose email.
					</p>
					{emails.length > 0 && (
						<ul aria-label="Extra email addresses" className="mt-3 divide-y rounded-md border">
							{emails.map((email) => (
								<li key={email} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
									<span className="min-w-0 break-words">{email}</span>
									<Button
										type="button"
										variant="ghost"
										size="sm"
										aria-label={`Remove ${email}`}
										onClick={() => {
											setEmails((current) =>
												current.filter((existing) =>
													existing !== email
												)
											);
											edit();
										}}
									>
										<XIcon />
									</Button>
								</li>
							))}
						</ul>
					)}
					<div className="mt-3 space-y-1">
						<Label htmlFor="notification-email">Add an email address</Label>
						<div className="flex gap-2">
							<Input
								id="notification-email"
								type="email"
								placeholder="ops@example.com"
								aria-describedby={emailProblem
									? 'notification-email-help notification-email-problem'
									: 'notification-email-help'}
								aria-invalid={emailProblem ? true : undefined}
								value={draftEmail}
								disabled={full}
								onChange={(event) => {
									setDraftEmail(event.target.value);
									setEmailProblem(null);
									edit();
								}}
								onKeyDown={(event) => {
									if (event.key === 'Enter') {
										event.preventDefault();
										addEmail();
									}
								}}
							/>
							<Button
								type="button"
								variant="positiveOutline"
								disabled={full || !draftEmail.trim()}
								onClick={addEmail}
							>
								<PlusIcon />
								Add
							</Button>
						</div>
						<p id="notification-email-help" className="text-xs text-muted-foreground">
							{emails.length} of {MAX_NOTIFICATION_EMAILS} addresses
							{full && '. The list is full: remove an address to add another'}.
						</p>
						{emailProblem && (
							<p id="notification-email-problem" role="alert" className="text-sm text-destructive">{emailProblem}</p>
						)}
					</div>
				</SettingsSection>

				<SettingsSection title="Webhook">
					<div className="space-y-2">
						<Label htmlFor="notification-webhook">Webhook URL</Label>
						<Input
							id="notification-webhook"
							type="url"
							placeholder="https://hooks.example.com/harper"
							aria-describedby={urlProblem
								? 'notification-webhook-help notification-webhook-problem'
								: 'notification-webhook-help'}
							aria-invalid={urlProblem ? true : undefined}
							value={webhookUrl}
							onChange={(event) => {
								setWebhookUrl(event.target.value);
								setUrlProblem(null);
								edit();
							}}
						/>
						<p id="notification-webhook-help" className="text-sm text-muted-foreground">
							Harper posts each notice here as JSON, signed using Standard Webhooks with the signing secret. Leave it
							empty for no webhook; that also deletes the secret.
						</p>
						{urlProblem && (
							<p id="notification-webhook-problem" role="alert" className="text-sm text-destructive">{urlProblem}</p>
						)}
					</div>
					<div className="mt-4 text-sm">
						{settings.webhookSecretSet
							? (
								<label className="flex items-center gap-2">
									<input
										type="checkbox"
										checked={rotate}
										disabled={!webhookUrl.trim()}
										onChange={(event) => {
											setRotate(event.target.checked);
											edit();
										}}
									/>
									Replace the signing secret when I save
								</label>
							)
							: (
								<p className="text-muted-foreground">
									Saving a webhook URL creates its signing secret, which is shown once.
								</p>
							)}
					</div>
				</SettingsSection>
			</fieldset>

			{draftPending && draftEmail.trim() && (
				<Alert variant="warning">
					<AlertTitle className="line-clamp-none">{draftEmail.trim()} isn't added yet</AlertTitle>
					<AlertDescription>
						<p>Add it to the list before saving, or save without it.</p>
						<div className="mt-2 flex flex-wrap gap-2">
							<Button
								type="button"
								size="sm"
								variant="positive"
								onClick={() => {
									const next = addEmail();
									if (next) { submit(next); }
								}}
							>
								Add it and save
							</Button>
							<Button
								type="button"
								size="sm"
								variant="outline"
								onClick={() => {
									setDraftEmail('');
									setDraftPending(false);
									setEmailProblem(null);
									submit(emails);
								}}
							>
								Save without it
							</Button>
						</div>
					</AlertDescription>
				</Alert>
			)}
			{save.isError && <ServerRefusal title="The settings weren't saved" error={save.error} />}
			<div className="flex items-center gap-3">
				<Button type="submit" variant="positive" disabled={save.isPending}>
					{save.isPending ? 'Saving…' : 'Save'}
				</Button>
				{save.isSuccess && <span role="status" className="text-sm text-muted-foreground">Saved.</span>}
			</div>
			<ConfirmDialog
				open={confirming !== null}
				onOpenChange={(open) => !open && setConfirming(null)}
				title={confirming === 'remove' ? 'Remove the webhook?' : 'Replace the signing secret?'}
				confirmLabel={confirming === 'remove' ? 'Remove the webhook and save' : 'Replace the secret and save'}
				destructive
				onConfirm={() => {
					setConfirming(null);
					submit(emails, { confirmed: true });
				}}
			>
				{confirming === 'remove'
					? (
						<p>
							Harper stops posting notices to <strong className="break-all">{storedUrl}</strong>{' '}
							and deletes its signing secret. Adding a webhook later creates a new secret.
						</p>
					)
					: (
						<>
							<p>
								The secret for <strong className="break-all">{webhookUrl.trim()}</strong>{' '}
								changes as soon as you save, and requests signed with the old one stop verifying.
							</p>
							<p>Update your receiver with the new secret, which Studio shows only once, right after saving.</p>
						</>
					)}
			</ConfirmDialog>
		</form>
	);
}

/**
 * The new signing secret, shown once: it scrolls into view and takes focus, says when it is copied, and asks before
 * it is dismissed uncopied.
 */
function SecretReveal({ secret, onDone }: { secret: string; onDone: () => void }) {
	const panel = useRef<HTMLDivElement>(null);
	const [copied, setCopied] = useState(false);
	const [confirmingDone, setConfirmingDone] = useState(false);
	useEffect(() => {
		panel.current?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
		panel.current?.focus();
	}, []);
	return (
		<div ref={panel} tabIndex={-1} className="focus:outline-none">
			<Alert variant="warning">
				<AlertTitle className="line-clamp-none">Copy the webhook signing secret now</AlertTitle>
				<AlertDescription>
					<p>Studio shows it only this once. Replace it on this page if it is lost.</p>
					<code className="mt-1 block rounded bg-muted px-2 py-1 font-mono text-xs break-all select-all">
						{secret}
					</code>
					<div className="mt-2 flex flex-wrap items-center gap-2">
						<Button
							type="button"
							size="sm"
							variant="outline"
							onClick={() => void writeToClipboard(secret).then((done) => setCopied(done))}
						>
							{copied ? <CheckIcon /> : <CopyIcon />}
							{copied ? 'Copied' : 'Copy'}
						</Button>
						<Button
							type="button"
							size="sm"
							variant="ghost"
							onClick={() => (copied ? onDone() : setConfirmingDone(true))}
						>
							Done
						</Button>
						<span role="status" className="text-xs text-muted-foreground">
							{copied ? 'The secret is on your clipboard.' : ''}
						</span>
					</div>
				</AlertDescription>
			</Alert>
			<ConfirmDialog
				open={confirmingDone}
				onOpenChange={setConfirmingDone}
				title="Close without copying the secret?"
				confirmLabel="Close it"
				destructive
				onConfirm={onDone}
			>
				<p>Studio can't show this secret again. If you didn't save it elsewhere, you'll need to replace it.</p>
			</ConfirmDialog>
		</div>
	);
}
