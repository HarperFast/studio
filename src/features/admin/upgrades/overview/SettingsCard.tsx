import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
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
import { Switch } from '@/components/ui/switch';
import { isEditable, SettingDraft, settingsChanges, toDraft } from '@/features/admin/upgrades/overview/settingsDraft';
import { formatSetting, groupSettings, settingMeta } from '@/features/admin/upgrades/overview/settingsMeta';
import { withSession } from '@/features/admin/upgrades/staffWrite';
import {
	upgradeSettingsChangeKey,
	UpgradeSettingsView,
	UpgradeSettingValue,
	useChangeUpgradeSettingsMutation,
} from '@/features/admin/upgrades/upgradesAdminApi';
import { describeError } from '@/react-query/queryClient';
import { useIsMutating } from '@tanstack/react-query';
import { useId, useState } from 'react';

export function SettingsCard({ view, canManage }: { view: UpgradeSettingsView; canManage: boolean }) {
	const [editing, setEditing] = useState(false);
	const saving = useIsMutating({ mutationKey: upgradeSettingsChangeKey }) > 0;
	const groups = groupSettings(Object.keys(view.settings));
	return (
		<Card>
			<CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
				<div className="space-y-1.5">
					<CardTitle>Settings</CardTitle>
					<CardDescription>
						The settings in force. A setting missing from the stored row reads as its default.
					</CardDescription>
				</div>
				{canManage && (
					<Button variant="outline" className="shrink-0" disabled={saving} onClick={() => setEditing(true)}>
						Edit settings
					</Button>
				)}
			</CardHeader>
			<CardContent className="space-y-5">
				{groups.map((group) => (
					<section key={group.title} aria-label={group.title} className="space-y-1">
						<h3 className="text-sm font-medium">{group.title}</h3>
						<dl className="grid grid-cols-1 gap-x-6 text-sm md:grid-cols-2">
							{group.keys.map((key) => {
								const meta = settingMeta(key);
								return (
									<div key={key} className="flex justify-between gap-3 border-b border-border/50 py-1.5">
										<dt className="text-muted-foreground" title={meta ? key : undefined}>
											{meta?.label ?? <span className="font-mono text-xs">{key}</span>}
										</dt>
										<dd className="text-right">{formatSetting(key, view.settings[key])}</dd>
									</div>
								);
							})}
						</dl>
					</section>
				))}
			</CardContent>
			{editing && <SettingsDialog settings={view.settings} onClose={() => setEditing(false)} />}
		</Card>
	);
}

function SettingsDialog({ settings: current, onClose }: {
	settings: Record<string, UpgradeSettingValue>;
	onClose: () => void;
}) {
	// The settings as the dialog opened on: a refresh while it is open must not turn another operator's change into
	// one this save reverts.
	const [settings] = useState(current);
	const [drafts, setDrafts] = useState<Record<string, SettingDraft>>(() =>
		Object.fromEntries(
			Object.entries(settings).filter(([, value]) => isEditable(value)).map(([key, value]) => [
				key,
				toDraft(value),
			]),
		)
	);
	const [shownErrors, setShownErrors] = useState<Record<string, string>>({});
	const mutation = useChangeUpgradeSettingsMutation();
	const groups = groupSettings(Object.keys(settings));
	const { changes, errors } = settingsChanges(settings, drafts);
	const unchanged = Object.keys(changes).length === 0 && Object.keys(errors).length === 0;

	const save = () => {
		setShownErrors(errors);
		if (Object.keys(errors).length || unchanged) { return; }
		mutation.mutate(withSession({ settings: changes, openedWith: settings }), { onSuccess: onClose });
	};

	return (
		<Dialog open onOpenChange={(open) => !open && !mutation.isPending && onClose()}>
			<DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
				<DialogHeader>
					<DialogTitle>Edit upgrade settings</DialogTitle>
					<DialogDescription>Only the settings you change are sent. Central manager checks each one.</DialogDescription>
				</DialogHeader>
				{groups.map((group) => (
					<fieldset key={group.title} className="space-y-3">
						<legend className="mb-2 text-sm font-medium">{group.title}</legend>
						<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
							{group.keys.map((key) =>
								isEditable(settings[key])
									? (
										<SettingInput
											key={key}
											name={key}
											original={settings[key]}
											draft={drafts[key]}
											error={shownErrors[key]}
											onChange={(draft) => setDrafts((current) => ({ ...current, [key]: draft }))}
										/>
									)
									: (
										<p key={key} className="text-sm text-muted-foreground">
											<span className="font-mono text-xs">{key}</span>: {formatSetting(key, settings[key])}{' '}
											(not editable here)
										</p>
									)
							)}
						</div>
					</fieldset>
				))}
				{Object.keys(shownErrors).length > 0 && (
					<p role="alert" className="text-sm text-destructive">Fix the settings marked above.</p>
				)}
				{mutation.isError && (
					<p role="alert" className="text-sm text-destructive">{describeError(mutation.error).message}</p>
				)}
				<DialogFooter>
					<Button variant="ghostOutline" onClick={onClose} disabled={mutation.isPending}>Cancel</Button>
					<Button variant="submit" onClick={save} disabled={mutation.isPending || unchanged}>
						{mutation.isPending ? 'Saving…' : unchanged ? 'No changes to save' : 'Save settings'}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function SettingInput({ name, original, draft, error, onChange }: {
	name: string;
	original: UpgradeSettingValue;
	draft: SettingDraft;
	error?: string;
	onChange: (draft: SettingDraft) => void;
}) {
	const id = useId();
	const meta = settingMeta(name);
	const label = meta?.label ?? name;
	const hint = [
		meta?.unit && `In ${meta.unit[1]}.`,
		meta?.hourUtc && 'An hour of the day, 0 to 24, in UTC.',
		meta?.zero && `0: ${meta.zero}.`,
		meta?.none && `Empty: ${meta.none}.`,
		meta?.help,
	].filter(Boolean).join(' ');
	const described = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ') || undefined;
	const labelClass = meta ? undefined : 'font-mono text-xs';
	const notes = (
		<>
			{hint && <p id={`${id}-hint`} className="text-xs text-muted-foreground">{hint}</p>}
			{error && <p id={`${id}-error`} className="text-xs text-destructive">{error}</p>}
		</>
	);
	if (typeof original === 'boolean') {
		return (
			<div className="space-y-1 rounded-md border px-3 py-2">
				<div className="flex items-center justify-between gap-3">
					<Label htmlFor={id} className={labelClass}>{label}</Label>
					<Switch id={id} checked={draft === true} aria-describedby={described} onCheckedChange={onChange} />
				</div>
				{notes}
			</div>
		);
	}
	const choices = meta?.choices;
	if (choices) {
		// An empty value is how Radix shows the placeholder; an item may not have it.
		const options = draft === '' || choices.some(([choice]) => choice === draft)
			? choices
			: [...choices, [String(draft), String(draft)] as const];
		return (
			<div className="flex flex-col gap-1">
				<Label htmlFor={id} className={labelClass}>{label}</Label>
				<Select value={String(draft)} onValueChange={onChange}>
					<SelectTrigger id={id} className="w-full" aria-describedby={described}>
						<SelectValue placeholder={meta?.none ? `Not set: ${meta.none}` : 'Not set'} />
					</SelectTrigger>
					<SelectContent>
						{options.map(([option, text]) => <SelectItem key={option} value={option}>{text}</SelectItem>)}
					</SelectContent>
				</Select>
				{notes}
			</div>
		);
	}
	return (
		<div className="flex flex-col gap-1">
			<Label htmlFor={id} className={labelClass}>{label}</Label>
			<Input
				id={id}
				inputMode={typeof original === 'number' ? 'numeric' : undefined}
				value={String(draft)}
				placeholder={original === null ? 'Not set' : undefined}
				aria-invalid={error ? true : undefined}
				aria-describedby={described}
				onChange={(event) => onChange(event.target.value)}
			/>
			{notes}
		</div>
	);
}
