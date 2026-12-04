import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import {
	agentSettingsQueryOptions,
	SettingChange,
	useSaveAgentSettingsMutation,
} from '@/features/admin/agent/agentAdminApi';
import { parseConfigValue } from '@/features/admin/configuration/index';
import { AdminConfigurationEntry } from '@/integrations/api/api.patch';
import { shouldToastOwnFailure } from '@/react-query/queryClient';
import { useQuery } from '@tanstack/react-query';
import { LockIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

type Kind = 'boolean' | 'number' | 'string' | 'json';

function kindOf(value: unknown): Kind {
	if (typeof value === 'boolean') { return 'boolean'; }
	if (typeof value === 'number') { return 'number'; }
	if (typeof value === 'string') { return 'string'; }
	return 'json';
}

/** The text a control of `kind` shows for `value`: the value's own kind unless a restarted draft kept another. */
function draftOf(value: unknown, kind: Kind = kindOf(value)): string | boolean {
	switch (kind) {
		case 'boolean':
			return value as boolean;
		case 'number':
			return String(value);
		case 'string':
			return value as string;
		default:
			return JSON.stringify(value ?? null, null, 2);
	}
}

type ParsedDraft = { ok: true; value: unknown } | { ok: false; error: string };

export function parseDraft(kind: Kind, draft: string | boolean): ParsedDraft {
	if (kind === 'boolean') { return { ok: true, value: draft === true }; }
	const text = String(draft);
	if (kind === 'string') { return { ok: true, value: text }; }
	if (kind === 'number') {
		const number = text.trim() === '' ? Number.NaN : Number(text);
		if (!Number.isFinite(number)) { return { ok: false, error: 'Enter a number.' }; }
		// Configuration's rule: an integer past 2^53 has already been rounded, so it would save a different value.
		if (Number.isInteger(number) && !Number.isSafeInteger(number)) {
			return { ok: false, error: 'Too large to save exactly.' };
		}
		return { ok: true, value: number };
	}
	const parsed = parseConfigValue(text);
	return parsed.ok ? { ok: true, value: parsed.value } : { ok: false, error: parsed.error };
}

/** Grouped by what a key's name says it is, so a key the server adds lands in a group without a change here. */
export function settingGroup(name: string): string {
	if (/SLACK/.test(name)) { return 'Slack'; }
	if (name.endsWith('_URL')) { return 'Data sources'; }
	if (/BUDGET|_USD/.test(name)) { return 'Budgets'; }
	if (name.endsWith('ENABLED')) { return 'Switches'; }
	return 'Other';
}
const GROUP_ORDER = ['Switches', 'Budgets', 'Other', 'Slack', 'Data sources'];

/** An edit in progress, pinned to the value it started from so a refetch never moves the concurrent-edit baseline. */
interface SettingDraft {
	text: string | boolean;
	expected: unknown;
	/** The control the edit started in; a draft restarted over a landed save keeps it, so its text keeps its meaning. */
	kind?: Kind;
}
const draftKind = (draft: SettingDraft) => draft.kind ?? kindOf(draft.expected);
type SettingDrafts = Record<string, SettingDraft>;

export function startDraft(entry: AdminConfigurationEntry, text: string | boolean): SettingDraft {
	return { text, expected: entry.value ?? null, kind: kindOf(entry.value ?? null) };
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** The server already holds what the draft says, so a further edit starts over from the server's value. */
export function isSettled(draft: SettingDraft, entry: AdminConfigurationEntry): boolean {
	const parsed = parseDraft(draftKind(draft), draft.text);
	return parsed.ok && sameJson(parsed.value, entry.value);
}

/** The changed keys only, each carrying the value its edit started from, so a concurrent edit is refused, not overwritten. */
export function changedSettings(
	settings: AdminConfigurationEntry[],
	drafts: SettingDrafts,
): { changes: SettingChange[]; errors: Record<string, string>; movedUnder: string[] } {
	const changes: SettingChange[] = [];
	const errors: Record<string, string> = {};
	const movedUnder: string[] = [];
	for (const entry of settings) {
		const draft = drafts[entry.name];
		if (!draft) { continue; }
		// A save that landed without an answer: nothing to send, nothing to flag.
		if (isSettled(draft, entry)) { continue; }
		const parsed = parseDraft(draftKind(draft), draft.text);
		if (!sameJson(entry.value, draft.expected)) { movedUnder.push(entry.name); }
		if (!parsed.ok) {
			errors[entry.name] = parsed.error;
		} else if (!sameJson(parsed.value, draft.expected)) {
			changes.push({ name: entry.name, value: parsed.value, expected: draft.expected });
		}
	}
	return { changes, errors, movedUnder };
}

function SettingControl(
	{ entry, kind, draft, disabled, onChange }: {
		entry: AdminConfigurationEntry;
		kind: Kind;
		draft: string | boolean;
		disabled: boolean;
		onChange: (draft: string | boolean) => void;
	},
) {
	const label = entry.name;
	switch (kind) {
		case 'boolean':
			return <Switch checked={draft === true} disabled={disabled} aria-label={label} onCheckedChange={onChange} />;
		case 'number':
			return (
				<Input
					type="number"
					inputMode="decimal"
					step="any"
					value={String(draft)}
					disabled={disabled}
					aria-label={label}
					onChange={(e) => onChange(e.target.value)}
					className="w-40"
				/>
			);
		case 'string':
			return (
				<Input
					value={String(draft)}
					disabled={disabled}
					aria-label={label}
					onChange={(e) => onChange(e.target.value)}
					className="max-w-xl"
				/>
			);
		default:
			return (
				<Textarea
					value={String(draft)}
					disabled={disabled}
					aria-label={`${label} (JSON)`}
					onChange={(e) => onChange(e.target.value)}
					className="min-h-24 max-w-xl font-mono text-xs"
					spellCheck={false}
				/>
			);
	}
}

/**
 * Drafts and the save, held by the page rather than the form: the Settings tab unmounts when another tab is shown,
 * and a save that settles after that must still clear the drafts it saved.
 */
export function useAgentSettingsEditor({ canRead }: { canRead: boolean }) {
	const [drafts, setDrafts] = useState<SettingDrafts>({});
	// What each save whose outcome is unknown sent, by key: from the moment it is sent, since a poll can see it land
	// before the answer comes, until that key saves again, is refused, or the drafts are discarded. A later save of
	// another key must not forget it.
	const [unanswered, setUnanswered] = useState<Record<string, unknown>>({});
	const unansweredNow = useRef(unanswered);
	unansweredNow.current = unanswered;
	// One save runs at a time, so one snapshot of what the keys it sends had recorded before it.
	const beforeSend = useRef<Record<string, { had: boolean; value: unknown }>>({});
	const save = useSaveAgentSettingsMutation({
		onSend: (changes) => {
			beforeSend.current = Object.fromEntries(
				changes.map(({ name }) => [name, { had: name in unansweredNow.current, value: unansweredNow.current[name] }]),
			);
			setUnanswered((current) => ({
				...current,
				...Object.fromEntries(changes.map(({ name, value }) => [name, value])),
			}));
		},
		// Settled at once, before the refreshes. A saved or refused key is known; an unanswered one stays unknown; a key
		// the batch never reached goes back to what an earlier save left. Failures toast through the global handler; an
		// unanswered one is only "outcome unknown".
		onOutcome: ({ sent, saved, failed }) =>
			setUnanswered((current) => {
				const unknown = failed && !shouldToastOwnFailure(failed.error) ? failed.change.name : undefined;
				const next = { ...current };
				for (const name of sent) {
					if (name === unknown) { continue; }
					const earlier = beforeSend.current[name];
					if (saved.includes(name) || name === failed?.change.name || !earlier?.had) {
						delete next[name];
					} else {
						next[name] = earlier.value;
					}
				}
				return next;
			}),
		// A refused key keeps its draft so the operator sees what did not land.
		onSettledSave: ({ saved }) =>
			setDrafts((current) => Object.fromEntries(Object.entries(current).filter(([name]) => !saved.includes(name)))),
	});
	const forget = (name: string) =>
		setUnanswered((current) => Object.fromEntries(Object.entries(current).filter(([key]) => key !== name)));
	// Once the server is seen holding what an unanswered save sent, that save is done: drop its draft, or a later
	// revert by someone else would leave the draft out of date, unflagged, and sent with the next save. Watched here,
	// at page level, so a landing seen while another tab is open counts too.
	// Only while a save's outcome is unknown; the Settings tab reads the same query whenever it is open.
	const { data: settings } = useQuery({
		...agentSettingsQueryOptions(),
		enabled: canRead && Object.keys(unanswered).length > 0,
	});
	const landedDrafts = (settings ?? []).filter((entry) =>
		drafts[entry.name] && entry.name in unanswered && sameJson(unanswered[entry.name], entry.value)
		&& isSettled(drafts[entry.name], entry)
	).map((entry) => entry.name).join(',');
	useEffect(() => {
		if (!landedDrafts) { return; }
		const names = landedDrafts.split(',');
		setDrafts((current) => Object.fromEntries(Object.entries(current).filter(([name]) => !names.includes(name))));
		setUnanswered((current) => Object.fromEntries(Object.entries(current).filter(([name]) => !names.includes(name))));
	}, [landedDrafts]);
	const discard = () => {
		setDrafts({});
		setUnanswered({});
		save.reset();
	};
	return { drafts, setDrafts, unanswered, forget, discard, save };
}
type AgentSettingsEditor = ReturnType<typeof useAgentSettingsEditor>;

/**
 * The agent's Configuration rows as one form. Saves go through Admin → Configuration's write, one changed key at a
 * time, under its rules: config:write to edit at all, and a super-user-only key only for the core super user.
 */
export function AgentSettingsForm(
	{ settings, canWrite, isCoreSuperUser, editor }: {
		settings: AdminConfigurationEntry[];
		canWrite: boolean;
		isCoreSuperUser: boolean;
		editor: AgentSettingsEditor;
	},
) {
	const { drafts, setDrafts, unanswered, forget, discard, save: { mutate, isPending } } = editor;
	const { changes, errors, movedUnder } = changedSettings(settings, drafts);
	const canSave = canWrite && !isPending && changes.length > 0 && Object.keys(errors).length === 0;
	// A draft restarts from the server's value only when the server holds exactly what an unanswered save of that key
	// sent; a draft that merely matches a value someone else saved keeps its baseline, so the next save is refused.
	const landed = (entry: AdminConfigurationEntry) =>
		entry.name in unanswered && sameJson(unanswered[entry.name], entry.value);

	if (settings.length === 0) {
		return <p className="text-sm text-muted-foreground">Central manager lists no agent settings.</p>;
	}

	const groups = new Map<string, AdminConfigurationEntry[]>();
	for (const entry of settings) {
		const group = settingGroup(entry.name);
		groups.set(group, [...(groups.get(group) ?? []), entry]);
	}
	const ordered = [...groups.entries()].sort(([a], [b]) => GROUP_ORDER.indexOf(a) - GROUP_ORDER.indexOf(b));

	const save = () => mutate(changes);

	return (
		<form
			aria-label="Agent settings"
			onSubmit={(event) => {
				event.preventDefault();
				if (canSave) { save(); }
			}}
		>
			{!canWrite && (
				<p className="mb-4 text-sm text-muted-foreground">Changing these needs the config:write permission.</p>
			)}
			<div className="max-w-3xl space-y-6">
				{ordered.map(([group, entries]) => (
					<fieldset key={group} className="min-w-0 rounded-lg border bg-card p-4 sm:p-5">
						<legend className="px-1 text-sm font-medium">{group}</legend>
						<div className="space-y-4">
							{entries.map((entry) => {
								const editable = canWrite && (!entry.superUserOnly || isCoreSuperUser);
								const draft = drafts[entry.name];
								return (
									<div key={entry.name} className="flex flex-col gap-1.5">
										<span className="inline-flex flex-wrap items-center gap-2 break-all font-mono text-sm">
											{entry.name}
											{entry.superUserOnly && (
												<Badge variant="secondary" className="text-[10px]">
													<LockIcon />Super user
												</Badge>
											)}
										</span>
										{entry.description && <span className="text-xs text-muted-foreground">{entry.description}</span>}
										<SettingControl
											entry={entry}
											kind={draft ? draftKind(draft) : kindOf(entry.value)}
											draft={draft ? draft.text : draftOf(entry.value)}
											disabled={!editable || isPending}
											onChange={(next) => {
												const current = drafts[entry.name];
												const draft = {
													...(current && !landed(entry)
														? current
														: { ...startDraft(entry, next), kind: current?.kind ?? kindOf(entry.value) }),
													text: next,
												};
												// Typed back to exactly where it started, with the server still there: nothing is pending, so a
												// later change elsewhere shows. Text in the draft's own control, so `1.0` on the way to `1.05`
												// is kept.
												const backToStart = next === draftOf(draft.expected, draftKind(draft))
													&& sameJson(entry.value, draft.expected);
												if (landed(entry) || backToStart) { forget(entry.name); }
												setDrafts((all) =>
													backToStart
														? Object.fromEntries(
															Object.entries(all).filter(([name]) =>
																name !== entry.name
															),
														)
														: { ...all, [entry.name]: draft }
												);
											}}
										/>
										{movedUnder.includes(entry.name) && (
											<span className="text-xs text-yellow-600 dark:text-yellow-400">
												{landed(entry)
													? 'Your last save got no answer and may have landed. Discard to see the current value.'
													: 'Changed by someone else since you started editing. Discard to see the current value.'}
											</span>
										)}
										{errors[entry.name] && <span className="text-xs text-destructive">{errors[entry.name]}</span>}
									</div>
								);
							})}
						</div>
					</fieldset>
				))}
			</div>
			{canWrite && (
				<div className="mt-4 flex flex-wrap items-center gap-3">
					<Button
						type="submit"
						variant="submit"
						disabled={!canSave}
					>
						{isPending
							? 'Saving…'
							: changes.length
							? `Save ${changes.length} change${changes.length === 1 ? '' : 's'}`
							: 'Save'}
					</Button>
					{Object.keys(drafts).length > 0 && (
						<Button
							type="button"
							variant="outline"
							disabled={isPending}
							onClick={discard}
						>
							Discard
						</Button>
					)}
				</div>
			)}
		</form>
	);
}
