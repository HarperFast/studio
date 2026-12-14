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
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import {
	ChangedRelease,
	HarperRelease,
	offersRollback,
	ReleaseChange,
	ReleaseRollback,
	useAddReleaseMutation,
	useChangeReleaseMutation,
} from '@/features/admin/upgrades/releases/releasesApi';
import { sessionChangedSince, withSession } from '@/features/admin/upgrades/staffWrite';
import { fromUtcInput, toUtcInput } from '@/features/admin/upgrades/upgradeFormat';
import { describeError } from '@/react-query/queryClient';
import { ReactNode, useId, useRef, useState } from 'react';

type Safety = 'unknown' | 'safe' | 'unsafe';
const toSafety = (value?: boolean | null): Safety => (value === true ? 'safe' : value === false ? 'unsafe' : 'unknown');
const fromSafety = (value: Safety) => (value === 'safe' ? true : value === 'unsafe' ? false : null);

/** Comma-separated labels, trimmed, blanks and repeats dropped. */
function parseLabels(text: string): string[] {
	return [...new Set(text.split(',').map((label) => label.trim()).filter(Boolean))];
}

function ErrorLine({ error }: { error: unknown }) {
	return <p role="alert" className="text-sm text-destructive">{describeError(error).message}</p>;
}

function Field({ label, children, hint }: { label: string; children: (id: string) => ReactNode; hint?: ReactNode }) {
	const id = useId();
	return (
		<div className="flex flex-col gap-2">
			<Label htmlFor={id}>{label}</Label>
			{children(id)}
			{hint && <p className="text-xs text-muted-foreground">{hint}</p>}
		</div>
	);
}

function SafetySelect({ id, value, onChange }: { id: string; value: Safety; onChange: (value: Safety) => void }) {
	return (
		<Select value={value} onValueChange={(next) => onChange(next as Safety)}>
			<SelectTrigger id={id} className="w-full">
				<SelectValue />
			</SelectTrigger>
			<SelectContent>
				<SelectItem value="unknown">Unknown (counts as unsafe)</SelectItem>
				<SelectItem value="safe">Safe</SelectItem>
				<SelectItem value="unsafe">Unsafe</SelectItem>
			</SelectContent>
		</Select>
	);
}

function RollbackFields({ rollback, onChange }: {
	rollback: { withinMinor: Safety; toPreviousMinor: Safety; notes: string };
	onChange: (rollback: { withinMinor: Safety; toPreviousMinor: Safety; notes: string }) => void;
}) {
	return (
		<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
			<Field label="Rolling back within its minor">
				{(id) => (
					<SafetySelect
						id={id}
						value={rollback.withinMinor}
						onChange={(withinMinor) => onChange({ ...rollback, withinMinor })}
					/>
				)}
			</Field>
			<Field label="Rolling back to the previous minor">
				{(id) => (
					<SafetySelect
						id={id}
						value={rollback.toPreviousMinor}
						onChange={(toPreviousMinor) => onChange({ ...rollback, toPreviousMinor })}
					/>
				)}
			</Field>
			<div className="sm:col-span-2">
				<Field label="Rollback notes">
					{(id) => (
						<Textarea
							id={id}
							rows={2}
							value={rollback.notes}
							onChange={(event) => onChange({ ...rollback, notes: event.target.value })}
						/>
					)}
				</Field>
			</div>
		</div>
	);
}

const toRollback = (rollback: { withinMinor: Safety; toPreviousMinor: Safety; notes: string }): ReleaseRollback => ({
	withinMinor: fromSafety(rollback.withinMinor),
	toPreviousMinor: fromSafety(rollback.toPreviousMinor),
	notes: rollback.notes.trim() || null,
});

function DialogShell({ title, description, pending, error, onClose, footer, children }: {
	title: string;
	description: ReactNode;
	pending: boolean;
	error: unknown;
	onClose: () => void;
	footer: ReactNode;
	children: ReactNode;
}) {
	return (
		<Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
			<DialogContent className="max-h-[90vh] overflow-y-auto">
				<DialogHeader>
					<DialogTitle>{title}</DialogTitle>
					<DialogDescription>{description}</DialogDescription>
				</DialogHeader>
				<div className="flex flex-col gap-4">{children}</div>
				{error != null && <ErrorLine error={error} />}
				<DialogFooter>
					<Button variant="ghostOutline" onClick={onClose} disabled={pending}>Cancel</Button>
					{footer}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

export function AddReleaseDialog({ onClose }: { onClose: () => void }) {
	const mutation = useAddReleaseMutation();
	const releasedRef = useRef<HTMLInputElement>(null);
	const [version, setVersion] = useState('');
	const [releasedAt, setReleasedAt] = useState('');
	const [recommended, setRecommended] = useState<'default' | 'yes' | 'no'>('default');
	const [minimum, setMinimum] = useState(false);
	const [labels, setLabels] = useState('');
	const [rollback, setRollback] = useState({
		withinMinor: 'unknown' as Safety,
		toPreviousMinor: 'unknown' as Safety,
		notes: '',
	});
	const [formError, setFormError] = useState<string | null>(null);

	const save = () => {
		const released = fromUtcInput(releasedAt, releasedRef.current?.validity.badInput);
		if (!version.trim()) { return setFormError('Name the version, such as 5.4.2.'); }
		if (!released.ok) { return setFormError('The release time is incomplete. Finish it, or clear it.'); }
		setFormError(null);
		const names = parseLabels(labels);
		mutation.mutate(
			withSession({
				release: {
					version: version.trim(),
					releasedAt: released.iso,
					...(recommended === 'default' ? {} : { recommended: recommended === 'yes' }),
					...(minimum ? { minimum } : {}),
					...(names.length ? { names } : {}),
					rollback: toRollback(rollback),
				},
			}),
			{ onSuccess: onClose },
		);
	};

	return (
		<DialogShell
			title="Add a Harper release"
			description="Records a build in the release table. A stable build is recommended unless you say otherwise, so upgrade cycles deliver it."
			pending={mutation.isPending}
			error={formError ?? (mutation.isError ? mutation.error : null)}
			onClose={onClose}
			footer={
				<Button variant="submit" onClick={save} disabled={mutation.isPending}>
					{mutation.isPending ? 'Adding…' : 'Add release'}
				</Button>
			}
		>
			<Field label="Version">
				{(id) => (
					<Input
						id={id}
						value={version}
						placeholder="5.4.2"
						onChange={(event) => setVersion(event.target.value)}
					/>
				)}
			</Field>
			<Field label="Released (UTC, optional)">
				{(id) => (
					<Input
						id={id}
						ref={releasedRef}
						type="datetime-local"
						value={releasedAt}
						onChange={(event) => setReleasedAt(event.target.value)}
					/>
				)}
			</Field>
			<Field label="Recommended">
				{(id) => (
					<Select value={recommended} onValueChange={(value) => setRecommended(value as typeof recommended)}>
						<SelectTrigger id={id} className="w-full">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="default">Central manager's default (yes for a stable build)</SelectItem>
							<SelectItem value="yes">Yes: upgrade cycles deliver it</SelectItem>
							<SelectItem value="no">No</SelectItem>
						</SelectContent>
					</Select>
				)}
			</Field>
			<Field
				label="Labels (comma separated)"
				hint="Each label names one build, so it moves off the build that had it. “stable” makes this build the default for new clusters."
			>
				{(id) => (
					<Input
						id={id}
						value={labels}
						placeholder="next"
						onChange={(event) => setLabels(event.target.value)}
					/>
				)}
			</Field>
			<SwitchRow
				label="Minimum: the oldest build of its major a cluster may be created with or updated to"
				checked={minimum}
				onChange={setMinimum}
			/>
			<RollbackFields rollback={rollback} onChange={setRollback} />
		</DialogShell>
	);
}

function SwitchRow(
	{ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void },
) {
	const id = useId();
	return (
		<div className="flex items-center gap-3">
			<Switch id={id} checked={checked} onCheckedChange={onChange} />
			<Label htmlFor={id}>{label}</Label>
		</div>
	);
}

/** Labels, recommended, minimum and the release time; only what changed is sent. */
export function EditReleaseDialog({ release: opened, onClose }: { release: HarperRelease; onClose: () => void }) {
	const mutation = useChangeReleaseMutation();
	const releasedRef = useRef<HTMLInputElement>(null);
	const [release] = useState(opened);
	const [openedLabels] = useState((release.names ?? []).join(', '));
	const [labels, setLabels] = useState(openedLabels);
	const [recommended, setRecommended] = useState(release.recommended === true);
	const [minimum, setMinimum] = useState(release.minimum === true);
	const [releasedAt, setReleasedAt] = useState(toUtcInput(release.releasedAt));
	const [formError, setFormError] = useState<string | null>(null);

	const commaLabel = (release.names ?? []).some((name) => name.includes(','));

	const save = () => {
		const badInput = releasedRef.current?.validity.badInput === true;
		const timeChanged = badInput || releasedAt !== toUtcInput(release.releasedAt);
		const released = timeChanged ? fromUtcInput(releasedAt, badInput) : null;
		if (released && !released.ok) { return setFormError('The release time is incomplete. Finish it, or clear it.'); }
		const names = parseLabels(labels);
		const namesChanged = labels !== openedLabels;
		if (namesChanged && commaLabel) {
			return setFormError(
				'A label of this release holds a comma, which this editor cannot keep apart from the others.',
			);
		}
		setFormError(null);
		const change: ReleaseChange = {
			...(namesChanged ? { names } : {}),
			...(recommended === (release.recommended === true) ? {} : { recommended }),
			...(minimum === (release.minimum === true) ? {} : { minimum }),
			...(released?.ok ? { releasedAt: released.iso } : {}),
		};
		if (Object.keys(change).length === 0) { return onClose(); }
		mutation.mutate(withSession({ version: release.id, change, openedWith: release }), { onSuccess: onClose });
	};

	return (
		<DialogShell
			title={`Change ${release.id}`}
			description="Only what you change is sent."
			pending={mutation.isPending}
			error={formError ?? (mutation.isError ? mutation.error : null)}
			onClose={onClose}
			footer={
				<Button variant="submit" onClick={save} disabled={mutation.isPending}>
					{mutation.isPending ? 'Saving…' : 'Save'}
				</Button>
			}
		>
			<Field
				label="Labels (comma separated)"
				hint="Replaces its labels. Each label names one build; “stable” makes this build the default for new clusters."
			>
				{(id) => <Input id={id} value={labels} onChange={(event) => setLabels(event.target.value)} />}
			</Field>
			<SwitchRow label="Recommended: upgrade cycles deliver it" checked={recommended} onChange={setRecommended} />
			<SwitchRow label="Minimum: the oldest build of its major allowed" checked={minimum} onChange={setMinimum} />
			<Field label="Released (UTC)">
				{(id) => (
					<Input
						id={id}
						ref={releasedRef}
						type="datetime-local"
						value={releasedAt}
						onChange={(event) => setReleasedAt(event.target.value)}
					/>
				)}
			</Field>
		</DialogShell>
	);
}

export function RollbackSafetyDialog({ release: opened, onClose }: { release: HarperRelease; onClose: () => void }) {
	const mutation = useChangeReleaseMutation();
	const [release] = useState(opened);
	const [opening] = useState({
		withinMinor: toSafety(release.rollback?.withinMinor),
		toPreviousMinor: toSafety(release.rollback?.toPreviousMinor),
		notes: release.rollback?.notes ?? '',
	});
	const [rollback, setRollback] = useState(opening);
	const unchanged = rollback.withinMinor === opening.withinMinor
		&& rollback.toPreviousMinor === opening.toPreviousMinor && rollback.notes === opening.notes;
	return (
		<DialogShell
			title={`Rollback safety of ${release.id}`}
			description="Whether moving a cluster back from this build is known to be safe. Unknown counts as unsafe."
			pending={mutation.isPending}
			error={mutation.isError ? mutation.error : null}
			onClose={onClose}
			footer={
				<Button
					variant="submit"
					disabled={mutation.isPending}
					onClick={() =>
						unchanged
							? onClose()
							: mutation.mutate(
								withSession({
									version: release.id,
									change: {
										rollback: {
											...toRollback(rollback),
											// Notes left alone go back exactly as stored.
											...(rollback.notes === opening.notes ? { notes: release.rollback?.notes ?? null } : {}),
										},
									},
									openedWith: release,
								}),
								{ onSuccess: onClose },
							)}
				>
					{mutation.isPending ? 'Saving…' : 'Save'}
				</Button>
			}
		>
			<RollbackFields rollback={rollback} onChange={setRollback} />
		</DialogShell>
	);
}

export function PauseReleaseDialog({ release: opened, canRollBackStages, onClose }: {
	release: HarperRelease;
	/** upgrade:run: rolling stage clusters back starts upgrades. */
	canRollBackStages: boolean;
	onClose: () => void;
}) {
	const mutation = useChangeReleaseMutation();
	const [release] = useState(opened);
	const [reason, setReason] = useState('');
	const [rollbackStages, setRollbackStages] = useState(false);
	const [result, setResult] = useState<ChangedRelease | null>(null);
	// Fixed when the dialog opens, so a pause confirmed with its rollback is never sent without it.
	const [offered] = useState(canRollBackStages && offersRollback(release));

	if (result?.stageRollback) {
		return <StageRollbackResult version={release.id} rollback={result.stageRollback} onClose={onClose} />;
	}
	return (
		<DialogShell
			title={`Pause ${release.id}`}
			description="A paused build is never pinned by a cycle, never served as stable, not listed to customers and not deployable."
			pending={mutation.isPending}
			error={mutation.isError ? mutation.error : null}
			onClose={onClose}
			footer={
				<Button
					variant="destructive"
					disabled={mutation.isPending || !reason.trim()}
					onClick={() =>
						mutation.mutate(
							withSession({
								version: release.id,
								change: {
									paused: true,
									pauseReason: reason.trim(),
									...(offered && rollbackStages ? { rollbackStages } : {}),
								},
								openedWith: release,
							}),
							{
								onSuccess: (answer, { session }) =>
									answer.stageRollback && !sessionChangedSince(session) ? setResult(answer) : onClose(),
							},
						)}
				>
					{mutation.isPending ? 'Pausing…' : 'Pause'}
				</Button>
			}
		>
			<Field label="Why">
				{(id) => <Textarea id={id} rows={3} value={reason} onChange={(event) => setReason(event.target.value)} />}
			</Field>
			{offered && (
				<SwitchRow
					label="Also roll back the stage clusters this month's cycles finished on it (a stage whose production also finished on it stays)"
					checked={rollbackStages}
					onChange={setRollbackStages}
				/>
			)}
		</DialogShell>
	);
}

function StageRollbackResult({ version, rollback, onClose }: {
	version: string;
	rollback: NonNullable<ChangedRelease['stageRollback']>;
	onClose: () => void;
}) {
	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>{version} is paused</DialogTitle>
					<DialogDescription>
						{rollback.rolledBack.length} stage cluster{rollback.rolledBack.length === 1 ? '' : 's'} rolling back.
					</DialogDescription>
				</DialogHeader>
				{rollback.notRolledBack.length > 0 && (
					<ul aria-label="Not rolled back" className="space-y-1 text-sm">
						{rollback.notRolledBack.map((entry) => (
							<li key={entry.clusterId}>
								<span className="font-mono text-xs">{entry.clusterId}</span>: {entry.reason ?? 'not rolled back'}
							</li>
						))}
					</ul>
				)}
				<DialogFooter>
					<Button variant="submit" onClick={onClose}>Done</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

export function UnpauseReleaseDialog({ release, onClose }: { release: HarperRelease; onClose: () => void }) {
	const mutation = useChangeReleaseMutation();
	return (
		<AlertDialog open onOpenChange={(open) => !open && !mutation.isPending && onClose()}>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Unpause {release.id}?</AlertDialogTitle>
					<AlertDialogDescription>
						Cycles may pin it again, customers see it listed, and clusters can be created with it.
					</AlertDialogDescription>
				</AlertDialogHeader>
				{mutation.isError && <ErrorLine error={mutation.error} />}
				<AlertDialogFooter>
					<AlertDialogCancel disabled={mutation.isPending}>Cancel</AlertDialogCancel>
					<AlertDialogAction
						disabled={mutation.isPending}
						onClick={(event) => {
							event.preventDefault();
							mutation.mutate(withSession({ version: release.id, change: { paused: false }, openedWith: release }), {
								onSuccess: onClose,
							});
						}}
					>
						{mutation.isPending ? 'Unpausing…' : 'Unpause'}
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
