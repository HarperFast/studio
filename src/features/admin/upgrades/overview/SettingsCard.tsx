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
import {
	SETTING_CHOICES,
	SettingDraft,
	settingsChanges,
	toDraft,
} from '@/features/admin/upgrades/overview/settingsDraft';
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

const formatValue = (value: UpgradeSettingValue) =>
	value === null ? '—' : typeof value === 'boolean' ? (value ? 'on' : 'off') : String(value);

export function SettingsCard({ view, canManage }: { view: UpgradeSettingsView; canManage: boolean }) {
	const [editing, setEditing] = useState(false);
	const saving = useIsMutating({ mutationKey: upgradeSettingsChangeKey }) > 0;
	const entries = Object.entries(view.settings).sort(([a], [b]) => a.localeCompare(b));
	return (
		<Card>
			<CardHeader className="flex flex-row items-start justify-between gap-3">
				<div className="space-y-1.5">
					<CardTitle>Settings</CardTitle>
					<CardDescription>
						The settings in force. A setting missing from the stored row reads as its default.
					</CardDescription>
				</div>
				{canManage && (
					<Button variant="outline" disabled={saving} onClick={() => setEditing(true)}>Edit settings</Button>
				)}
			</CardHeader>
			<CardContent>
				<dl className="grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-2 xl:grid-cols-3">
					{entries.map(([key, value]) => (
						<div key={key} className="flex justify-between gap-3 border-b border-border/50 py-1">
							<dt className="font-mono text-xs text-muted-foreground break-all">{key}</dt>
							<dd className="text-right">{formatValue(value)}</dd>
						</div>
					))}
				</dl>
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
		Object.fromEntries(Object.entries(settings).map(([key, value]) => [key, toDraft(value)]))
	);
	const [formError, setFormError] = useState<string | null>(null);
	const mutation = useChangeUpgradeSettingsMutation();
	const keys = Object.keys(settings).sort((a, b) => a.localeCompare(b));

	const save = () => {
		const { changes, error } = settingsChanges(settings, drafts);
		setFormError(error);
		if (error) { return; }
		if (Object.keys(changes).length === 0) {
			onClose();
			return;
		}
		mutation.mutate(withSession({ settings: changes, openedWith: settings }), { onSuccess: onClose });
	};

	return (
		<Dialog open onOpenChange={(open) => !open && !mutation.isPending && onClose()}>
			<DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle>Edit upgrade settings</DialogTitle>
					<DialogDescription>Only the settings you change are sent. Central manager checks each one.</DialogDescription>
				</DialogHeader>
				<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
					{keys.map((key) => (
						<SettingInput
							key={key}
							name={key}
							original={settings[key]}
							draft={drafts[key]}
							onChange={(draft) => setDrafts((current) => ({ ...current, [key]: draft }))}
						/>
					))}
				</div>
				{(formError || mutation.isError) && (
					<p role="alert" className="text-sm text-destructive">
						{formError ?? describeError(mutation.error).message}
					</p>
				)}
				<DialogFooter>
					<Button variant="ghostOutline" onClick={onClose} disabled={mutation.isPending}>Cancel</Button>
					<Button variant="submit" onClick={save} disabled={mutation.isPending}>
						{mutation.isPending ? 'Saving…' : 'Save settings'}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function SettingInput({ name, original, draft, onChange }: {
	name: string;
	original: UpgradeSettingValue;
	draft: SettingDraft;
	onChange: (draft: SettingDraft) => void;
}) {
	const id = useId();
	if (typeof original === 'boolean') {
		return (
			<div className="flex items-center justify-between gap-3 rounded-md border px-3 py-2">
				<Label htmlFor={id} className="font-mono text-xs break-all">{name}</Label>
				<Switch id={id} checked={draft === true} onCheckedChange={onChange} />
			</div>
		);
	}
	const choices = SETTING_CHOICES[name];
	if (choices) {
		const options = choices.includes(String(draft)) ? choices : [...choices, String(draft)];
		return (
			<div className="flex flex-col gap-1">
				<Label htmlFor={id} className="font-mono text-xs break-all">{name}</Label>
				<Select value={String(draft)} onValueChange={onChange}>
					<SelectTrigger id={id} className="w-full">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{options.map((option) => <SelectItem key={option} value={option}>{option}</SelectItem>)}
					</SelectContent>
				</Select>
			</div>
		);
	}
	return (
		<div className="flex flex-col gap-1">
			<Label htmlFor={id} className="font-mono text-xs break-all">{name}</Label>
			<Input
				id={id}
				inputMode={typeof original === 'number' ? 'numeric' : undefined}
				value={String(draft)}
				placeholder={original === null ? 'not set' : undefined}
				onChange={(event) => onChange(event.target.value)}
			/>
		</div>
	);
}
