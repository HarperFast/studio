import { ServerRefusal } from '@/components/ServerRefusal';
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
import { useParams } from '@tanstack/react-router';
import { CopyIcon, PlusIcon, XIcon } from 'lucide-react';
import { type FormEvent, type ReactNode, useState } from 'react';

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
		content = <Skeleton className="h-48 w-full" />;
	} else if (!available && gate.error) {
		content = <ServerRefusal title="Automatic upgrades couldn't be checked" error={gate.error} />;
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
						<h2 className="text-2xl font-light">Notifications</h2>
						<p className="text-sm text-muted-foreground">
							Where this organization's notices go besides Studio, such as automatic upgrade reminders. Each member
							chooses on the Notifications page whether they get them by email.
						</p>
					</div>
					{content}
				</div>
			</OrgPageLayout>
		</>
	);
}

function NotificationSettingsEditor({ organizationId }: { organizationId: string }) {
	const { data: settings, error, isPending } = useQuery(notificationSettingsQueryOptions(organizationId, true));
	// Shown once: central manager returns a signing secret only in the response that created it.
	const [newSecret, setNewSecret] = useState<string | null>(null);

	if (isPending) { return <Skeleton className="h-48 w-full" />; }
	// A failed refetch keeps the form, and any draft in it, on the settings already read.
	if (error && !settings) { return <ServerRefusal title="The settings couldn't be loaded" error={error} />; }
	if (!settings) {
		return (
			<p className="text-sm text-muted-foreground">Notification settings aren't available for this organization.</p>
		);
	}
	return (
		<>
			{newSecret && <SecretReveal secret={newSecret} onDone={() => setNewSecret(null)} />}
			<SettingsForm organizationId={organizationId} settings={settings} onSecret={setNewSecret} />
		</>
	);
}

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
	const [problem, setProblem] = useState<string | null>(null);
	const showStored = (stored: NotificationSettings) => {
		setShown(stored);
		setEmails(stored.emails);
		setWebhookUrl(stored.webhookUrl ?? '');
		setRotate(false);
	};

	const save = useMutation({
		// The one-time signing secret goes straight to the caller's state, never into the mutation's data.
		mutationFn: async () => {
			// CM's PUT replaces both fields, so a field the admin left alone goes as CM holds it now, read just before the
			// save, not as first shown: another admin's change to it since then survives this save.
			const latest = await queryClient
				.fetchQuery({ ...notificationSettingsQueryOptions(organizationId, true), staleTime: 0 })
				.catch(() => null) ?? shown;
			const emailsEdited = emails.join('\n') !== shown.emails.join('\n');
			const urlEdited = webhookUrl !== (shown.webhookUrl ?? '');
			const url = (urlEdited ? webhookUrl.trim() : latest.webhookUrl) || null;
			const { settings: saved, webhookSecret } = await saveNotificationSettings(organizationId, {
				emails: emailsEdited ? emails : latest.emails,
				webhookUrl: url,
				// Only for the URL the admin was looking at when they asked for it.
				...(rotate && url && url === (webhookUrl.trim() || null) ? { rotateWebhookSecret: true } : {}),
			});
			if (webhookSecret) { onSecret(webhookSecret); }
			return saved;
		},
		meta: { skipGlobalErrorToast: true },
		// A read already out could answer after the save and put the old settings back.
		onMutate: () => queryClient.cancelQueries({ queryKey: notificationSettingsQueryKey(organizationId) }),
		onError: (error) => {
			// A refusal is shown inline as central manager words it; anything else is also reported.
			if ((errorStatus(error) ?? 500) >= 500) { console.error(error); }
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
	// another change lands after that.
	const edited = rotate || webhookUrl !== (shown.webhookUrl ?? '') || emails.join('\n') !== shown.emails.join('\n');
	if (settings !== shown && !edited && !save.isPending) { showStored(settings); }
	const changedElsewhere = edited && settings.updatedAt !== shown.updatedAt;

	const addEmail = () => {
		const email = draftEmail.trim();
		if (!EMAIL.test(email)) {
			setProblem('Enter an email address, such as ops@example.com.');
			return;
		}
		setProblem(null);
		setEmails((current) => (current.includes(email) ? current : [...current, email]));
		setDraftEmail('');
	};

	const onSubmit = (event: FormEvent) => {
		event.preventDefault();
		const url = webhookUrl.trim();
		if (url && !url.startsWith('https://')) {
			setProblem('The webhook URL must start with https://.');
			return;
		}
		setProblem(null);
		save.mutate();
	};

	const full = emails.length >= MAX_NOTIFICATION_EMAILS;
	return (
		<form onSubmit={onSubmit} className="space-y-6">
			{changedElsewhere && (
				<Alert variant="warning">
					<AlertTitle>These settings changed since you opened them</AlertTitle>
					<AlertDescription>
						<p>Saving replaces them with what is shown here.</p>
						<Button
							type="button"
							size="sm"
							variant="outline"
							className="mt-2"
							disabled={save.isPending}
							onClick={() => showStored(settings)}
						>
							Load the latest
						</Button>
					</AlertDescription>
				</Alert>
			)}
			<fieldset disabled={save.isPending} className="space-y-6">
				<SettingsSection title="Email addresses">
					<p className="text-sm text-muted-foreground">
						These addresses get every emailed notice, besides the members who choose email. Up to{' '}
						{MAX_NOTIFICATION_EMAILS}.
					</p>
					{emails.length > 0 && (
						<ul aria-label="Extra email addresses" className="mt-3 divide-y rounded-md border">
							{emails.map((email) => (
								<li key={email} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
									<span className="min-w-0 break-all">{email}</span>
									<Button
										type="button"
										variant="ghost"
										size="sm"
										aria-label={`Remove ${email}`}
										onClick={() =>
											setEmails((current) =>
												current.filter((existing) => existing !== email)
											)}
									>
										<XIcon />
									</Button>
								</li>
							))}
						</ul>
					)}
					<div className="mt-3 flex gap-2">
						<Label htmlFor="notification-email" className="sr-only">Email address to add</Label>
						<Input
							id="notification-email"
							type="email"
							placeholder="ops@example.com"
							value={draftEmail}
							disabled={full}
							onChange={(event) => setDraftEmail(event.target.value)}
							onKeyDown={(event) => {
								if (event.key === 'Enter') {
									event.preventDefault();
									addEmail();
								}
							}}
						/>
						<Button type="button" variant="positiveOutline" disabled={full || !draftEmail.trim()} onClick={addEmail}>
							<PlusIcon />
							Add
						</Button>
					</div>
				</SettingsSection>

				<SettingsSection title="Webhook">
					<div className="space-y-2">
						<Label htmlFor="notification-webhook">Webhook URL</Label>
						<Input
							id="notification-webhook"
							type="url"
							placeholder="https://hooks.example.com/harper"
							value={webhookUrl}
							onChange={(event) => setWebhookUrl(event.target.value)}
						/>
						<p className="text-sm text-muted-foreground">
							Harper posts each notice here as JSON, signed the Standard Webhooks way with the signing secret. Leave it
							empty for no webhook; that also deletes the secret.
						</p>
					</div>
					<div className="mt-4 text-sm">
						{settings.webhookSecretSet
							? (
								<label className="flex items-center gap-2">
									<input
										type="checkbox"
										checked={rotate}
										disabled={!webhookUrl.trim()}
										onChange={(event) => setRotate(event.target.checked)}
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

			{problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
			{save.isError && <ServerRefusal title="The settings weren't saved" error={save.error} />}
			<div className="flex items-center gap-3">
				<Button type="submit" variant="positive" disabled={save.isPending}>
					{save.isPending ? 'Saving…' : 'Save'}
				</Button>
				{save.isSuccess && <span role="status" className="text-sm text-muted-foreground">Saved.</span>}
			</div>
		</form>
	);
}

function SecretReveal({ secret, onDone }: { secret: string; onDone: () => void }) {
	return (
		<Alert variant="warning">
			<AlertTitle>Copy the webhook signing secret now</AlertTitle>
			<AlertDescription>
				<p>Studio shows it only this once. Replace it below if it is lost.</p>
				<div className="mt-2 flex flex-wrap items-center gap-2">
					<code className="rounded bg-muted px-2 py-1 font-mono text-xs break-all">{secret}</code>
					<Button type="button" size="sm" variant="outline" onClick={() => void writeToClipboard(secret)}>
						<CopyIcon />
						Copy
					</Button>
					<Button type="button" size="sm" variant="ghost" onClick={onDone}>Done</Button>
				</div>
			</AlertDescription>
		</Alert>
	);
}
