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
import { ClusterRef } from '@/features/admin/upgrades/components/EntityRefs';
import { LIST_PAGE_SIZE, Pager, usePaged } from '@/features/admin/upgrades/components/Pager';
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
import { currentUtcMonth, upgradePlanQueryOptions } from '@/features/admin/upgrades/upgradesAdminApi';
import { compareVersions } from '@/lib/string/wasAReleasedBeforeB';
import { describeError } from '@/react-query/queryClient';
import { useQuery } from '@tanstack/react-query';
import { ReactNode, useId, useMemo, useRef, useState } from 'react';

type Safety = 'unknown' | 'safe' | 'unsafe';
const toSafety = (value?: boolean | null): Safety => (value === true ? 'safe' : value === false ? 'unsafe' : 'unknown');
const fromSafety = (value: Safety) => (value === 'safe' ? true : value === 'unsafe' ? false : null);

function parseLabels(text: string): string[] {
	return [...new Set(text.split(',').map((label) => label.trim()).filter(Boolean))];
}

const majorOf = (version: string) => version.split('.')[0];

const STRICT_SEMVER =
	/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-(0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(\.(0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$/;

/** As central manager computes the floor (`releases.js` `minimumOf`), which skips an id that is not strict SemVer. */
function minimumOf(releases: HarperRelease[], version: string) {
	return releases
		.filter((release) =>
			release.minimum === true && STRICT_SEMVER.test(release.id) && majorOf(release.id) === majorOf(version)
		)
		.map((release) => release.id)
		.sort(compareVersions)
		.at(-1) ?? null;
}

const floorAfter = (releases: HarperRelease[], version: string, minimum: boolean) =>
	minimumOf(
		releases.filter((release) => release.id !== version).concat(minimum ? [{ id: version, minimum: true }] : []),
		version,
	);

/**
 * Central manager takes each label a save sends off every other build holding it, and the newest minimum is the floor,
 * so a save can change other rows. This is read from the table as last loaded; Central Manager decides at the write.
 */
function releaseEffects(
	releases: HarperRelease[],
	version: string,
	{ names, minimum }: { names?: string[]; minimum?: boolean },
): string[] {
	const effects: string[] = [];
	for (const name of names ?? []) {
		const holders = releases
			.filter((release) => release.id !== version && (release.names ?? []).includes(name))
			.map((release) => release.id)
			.sort();
		if (name === 'stable' && releases.find((release) => release.id === version)?.pausedAt) {
			effects.push('A paused build cannot become the default for new clusters; Central Manager refuses this save.');
			continue;
		}
		if (!holders.length) { continue; }
		// Central manager marks the default it serves `stable: true`; only taking the label off that build moves it.
		const takesDefault = name === 'stable'
			&& releases.some((release) => release.stable === true && holders.includes(release.id));
		effects.push(
			takesDefault
				? `The default for new clusters moves to ${version}, off ${holders.join(' and ')}.`
				: `The label “${name}” moves off ${holders.join(' and ')}.`,
		);
	}
	if (minimum !== undefined) {
		const after = floorAfter(releases, version, minimum);
		if (minimumOf(releases, version) !== after) {
			effects.push(
				`The oldest ${majorOf(version)}.x build a cluster may be created with or updated to ${
					after ? `becomes ${after}` : 'is no longer set'
				}.`,
			);
		}
	}
	return effects;
}

function Effects({ effects }: { effects: string[] }) {
	if (!effects.length) { return null; }
	return (
		<div className="rounded-md border border-warning/50 p-3 text-sm" role="status">
			<p className="font-medium">Saving also changes, as the table was last read:</p>
			<ul className="mt-1 list-disc space-y-1 pl-5">
				{effects.map((effect) => <li key={effect}>{effect}</li>)}
			</ul>
		</div>
	);
}

function ErrorLine({ error }: { error: unknown }) {
	return <p role="alert" className="text-sm text-destructive">{describeError(error).message}</p>;
}

function Field({ label, children, hint }: {
	label: string;
	children: (id: string, describedBy?: string) => ReactNode;
	hint?: ReactNode;
}) {
	const id = useId();
	return (
		<div className="flex flex-col gap-2">
			<Label htmlFor={id}>{label}</Label>
			{children(id, hint ? `${id}-hint` : undefined)}
			{hint && <p id={`${id}-hint`} className="text-xs text-muted-foreground">{hint}</p>}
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

function DialogShell({ title, description, pending, error, onClose, footer, children, effects = [] }: {
	title: string;
	description: ReactNode;
	pending: boolean;
	error: unknown;
	onClose: () => void;
	footer: ReactNode;
	children: ReactNode;
	effects?: string[];
}) {
	return (
		<Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
			<DialogContent className="max-h-[90vh] overflow-y-auto">
				<DialogHeader>
					<DialogTitle>{title}</DialogTitle>
					<DialogDescription>{description}</DialogDescription>
				</DialogHeader>
				<div className="flex flex-col gap-4">{children}</div>
				<Effects effects={effects} />
				{error != null && <ErrorLine error={error} />}
				<DialogFooter>
					<Button variant="ghostOutline" onClick={onClose} disabled={pending}>Cancel</Button>
					{footer}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

export function AddReleaseDialog({ releases, onClose }: { releases: HarperRelease[]; onClose: () => void }) {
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
			effects={version.trim()
				? releaseEffects(releases, version.trim(), { names: parseLabels(labels), minimum: minimum || undefined })
				: []}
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
			<Field
				label="Recommended for automatic upgrades"
				hint="Upgrade cycles deliver only a recommended build. Central Manager's default recommends a stable build and not a prerelease."
			>
				{(id, describedBy) => (
					<Select
						value={recommended}
						onValueChange={(value) => setRecommended(value as typeof recommended)}
					>
						<SelectTrigger id={id} className="w-full" aria-describedby={describedBy}>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="default">Central Manager's default</SelectItem>
							<SelectItem value="yes">Yes</SelectItem>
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
export function EditReleaseDialog({ release: opened, releases, onClose }: {
	release: HarperRelease;
	releases: HarperRelease[];
	onClose: () => void;
}) {
	const mutation = useChangeReleaseMutation();
	const releasedRef = useRef<HTMLInputElement>(null);
	const [release] = useState(opened);
	const [openedLabels] = useState((release.names ?? []).join(', '));
	const [labels, setLabels] = useState(openedLabels);
	const [recommended, setRecommended] = useState(release.recommended === true);
	const [minimum, setMinimum] = useState(release.minimum === true);
	const [releasedAt, setReleasedAt] = useState(toUtcInput(release.releasedAt));
	// A half-typed time reads as an empty value, so whether the box holds one is tracked as it is typed.
	const [badTime, setBadTime] = useState(false);
	const [formError, setFormError] = useState<string | null>(null);

	const commaLabel = (release.names ?? []).some((name) => name.includes(','));
	const namesChanged = labels !== openedLabels
		&& JSON.stringify(parseLabels(labels)) !== JSON.stringify(release.names ?? []);
	const minimumChanged = minimum !== (release.minimum === true);
	const unchanged = !namesChanged && !minimumChanged && recommended === (release.recommended === true)
		&& releasedAt === toUtcInput(release.releasedAt) && !badTime;
	const effects = releaseEffects(releases, release.id, {
		names: namesChanged ? parseLabels(labels) : undefined,
		minimum: minimumChanged ? minimum : undefined,
	});

	const save = () => {
		const badInput = releasedRef.current?.validity.badInput === true;
		const timeChanged = badInput || releasedAt !== toUtcInput(release.releasedAt);
		const released = timeChanged ? fromUtcInput(releasedAt, badInput) : null;
		if (released && !released.ok) { return setFormError('The release time is incomplete. Finish it, or clear it.'); }
		const names = parseLabels(labels);
		if (namesChanged && commaLabel) {
			return setFormError(
				'A label of this release holds a comma, which this editor cannot keep apart from the others.',
			);
		}
		setFormError(null);
		const change: ReleaseChange = {
			...(namesChanged ? { names } : {}),
			...(recommended === (release.recommended === true) ? {} : { recommended }),
			...(minimumChanged ? { minimum } : {}),
			...(released?.ok ? { releasedAt: released.iso } : {}),
		};
		if (Object.keys(change).length === 0) { return; }
		mutation.mutate(
			withSession({
				version: release.id,
				change,
				openedWith: release,
			}),
			{ onSuccess: onClose },
		);
	};

	return (
		<DialogShell
			title={`Labels and flags of ${release.id}`}
			description="Only what you change is sent."
			pending={mutation.isPending}
			error={formError ?? (mutation.isError ? mutation.error : null)}
			onClose={onClose}
			effects={effects}
			footer={
				<Button variant="submit" onClick={save} disabled={mutation.isPending || unchanged}>
					{mutation.isPending ? 'Saving…' : unchanged ? 'No changes to save' : 'Save'}
				</Button>
			}
		>
			<Field
				label="Labels (comma separated)"
				hint="Replaces its labels. Each label names one build; “stable” makes this build the default for new clusters."
			>
				{(id, describedBy) => (
					<Input
						id={id}
						aria-describedby={describedBy}
						value={labels}
						onChange={(event) => setLabels(event.target.value)}
					/>
				)}
			</Field>
			<SwitchRow
				label="Recommended for automatic upgrades: cycles may deliver it"
				checked={recommended}
				onChange={setRecommended}
			/>
			<SwitchRow
				label="Minimum: the oldest build of its major a cluster may be created with or updated to"
				checked={minimum}
				onChange={setMinimum}
			/>
			<Field label="Released (UTC)">
				{(id) => (
					<Input
						id={id}
						ref={releasedRef}
						type="datetime-local"
						value={releasedAt}
						onChange={(event) => {
							setReleasedAt(event.target.value);
							setBadTime(event.target.validity.badInput);
						}}
						onInput={(event) => setBadTime(event.currentTarget.validity.badInput)}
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
					disabled={mutation.isPending || unchanged}
					onClick={() =>
						unchanged
							? undefined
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
					{mutation.isPending ? 'Saving…' : unchanged ? 'No changes to save' : 'Save'}
				</Button>
			}
		>
			<RollbackFields rollback={rollback} onChange={setRollback} />
		</DialogShell>
	);
}

const LISTED_CLUSTERS = 20;

function MoreLine({ count }: { count: number }) {
	return count > 0 ? <li className="text-muted-foreground">and {count} more</li> : null;
}

interface StageCandidate {
	clusterId: string;
	organizationId: string | null;
}

/**
 * The stage clusters this month's plan shows finished on `version` in a live cycle: those Central Manager considers when
 * a pause rolls stages back. It decides each again at the pause (one that no longer runs the build, or whose production
 * also finished on it, stays), so this is what to expect, not a promise.
 */
function useStageCandidates(version: string, enabled: boolean) {
	const { data: plan, isError } = useQuery({ ...upgradePlanQueryOptions(currentUtcMonth()), enabled });
	const candidates = useMemo(() => {
		const byCluster = new Map<string, StageCandidate>();
		for (const cycle of plan?.cycles ?? []) {
			if (cycle.dryRun) { continue; }
			for (const upgrade of cycle.upgrades) {
				if (upgrade.role === 'stage' && upgrade.status === 'done' && upgrade.toVersion === version) {
					byCluster.set(upgrade.clusterId, {
						clusterId: upgrade.clusterId,
						organizationId: upgrade.organizationId ?? cycle.organizationId,
					});
				}
			}
		}
		return byCluster;
	}, [plan, version]);
	const listed = useMemo(() => [...candidates.values()].slice(0, LISTED_CLUSTERS), [candidates]);
	// A read not answered yet, paused offline say, is no evidence that nothing is eligible.
	return { candidates, listed, isLoading: enabled && !plan && !isError, isError };
}

export function PauseReleaseDialog({ release: opened, canRollBackStages, onClose }: {
	release: HarperRelease;
	/** upgrade:run: rolling stage clusters back starts upgrades. */
	canRollBackStages: boolean;
	onClose: () => void;
}) {
	const id = useId();
	const mutation = useChangeReleaseMutation();
	const [release] = useState(opened);
	const [reason, setReason] = useState('');
	const [result, setResult] = useState<ChangedRelease | null>(null);
	// Fixed when the dialog opens, so a pause confirmed with its rollback is never sent without it.
	const [offered] = useState(canRollBackStages && offersRollback(release));
	const stages = useStageCandidates(release.id, offered);

	const pause = (rollbackStages: boolean) =>
		mutation.mutate(
			withSession({
				version: release.id,
				change: { paused: true, pauseReason: reason.trim(), ...(rollbackStages ? { rollbackStages } : {}) },
				openedWith: release,
			}),
			{
				onSuccess: (answer, { session }) =>
					answer.stageRollback && !sessionChangedSince(session) ? setResult(answer) : onClose(),
			},
		);

	if (result?.stageRollback) {
		return (
			<StageRollbackResult
				version={release.id}
				rollback={result.stageRollback}
				organizationOf={(clusterId) => stages.candidates.get(clusterId)?.organizationId ?? null}
				onClose={onClose}
			/>
		);
	}
	return (
		<DialogShell
			title={`Pause ${release.id}`}
			description="A paused build is never pinned by a cycle, never served as stable, not listed to customers and not deployable. Clusters already on it keep running it."
			pending={mutation.isPending}
			error={mutation.isError ? mutation.error : null}
			onClose={onClose}
			footer={
				<>
					<Button
						variant={offered ? 'destructiveOutline' : 'destructive'}
						disabled={mutation.isPending || !reason.trim()}
						onClick={() => pause(false)}
					>
						{mutation.isPending && !mutation.variables?.change.rollbackStages ? 'Pausing…' : 'Pause'}
					</Button>
					{offered && (
						<Button
							variant="destructive"
							disabled={mutation.isPending || !reason.trim()}
							onClick={() => pause(true)}
						>
							{mutation.isPending && mutation.variables?.change.rollbackStages
								? 'Pausing and rolling back…'
								: 'Pause and start stage rollbacks'}
						</Button>
					)}
				</>
			}
		>
			<Field label="Reason">
				{(fieldId) => (
					<Textarea
						id={fieldId}
						rows={3}
						value={reason}
						onChange={(event) => setReason(event.target.value)}
					/>
				)}
			</Field>
			{offered && (
				<section aria-labelledby={`${id}-stages`} className="space-y-2 rounded-md border p-3 text-sm">
					<h3 id={`${id}-stages`} className="font-medium">Stage rollbacks</h3>
					<p className="text-muted-foreground">
						<strong>Pause and start stage rollbacks</strong>{' '}
						also moves back each stage cluster this month's cycles finished on {release.id}{' '}
						that still runs it. A stage whose production cluster also finished on it stays.
					</p>
					{stages.isLoading
						? <p className="text-muted-foreground">Reading this month's plan…</p>
						: stages.isError
						? (
							<p className="text-muted-foreground">
								Couldn't read this month's plan; Central Manager decides at the pause.
							</p>
						)
						: stages.candidates.size === 0
						? (
							<p>
								<strong>None in this month's plan:</strong> it shows no stage cluster finished on {release.id}.
							</p>
						)
						: (
							<>
								<p>
									This month's plan shows {stages.candidates.size}{' '}
									that finished on it; Central Manager decides each again at the pause.
								</p>
								<ul className="max-h-48 space-y-1 overflow-y-auto" aria-label="Stage clusters in this month's plan">
									{stages.listed.map((candidate) => (
										<li key={candidate.clusterId}>
											<ClusterRef organizationId={candidate.organizationId} clusterId={candidate.clusterId} />
										</li>
									))}
									<MoreLine count={stages.candidates.size - LISTED_CLUSTERS} />
								</ul>
							</>
						)}
				</section>
			)}
		</DialogShell>
	);
}

function StageRollbackResult({ version, rollback, organizationOf, onClose }: {
	version: string;
	rollback: NonNullable<ChangedRelease['stageRollback']>;
	organizationOf: (clusterId: string) => string | null;
	onClose: () => void;
}) {
	const started = rollback.rolledBack.filter((entry): entry is typeof entry & { clusterId: string } =>
		typeof entry.clusterId === 'string'
	);
	const unnamed = rollback.rolledBack.length - started.length;
	// What Central Manager did is the operator's to act on, so every row stays reachable, a page at a time.
	const startedPages = usePaged(started, LIST_PAGE_SIZE);
	const stayedPages = usePaged(rollback.notRolledBack, LIST_PAGE_SIZE);
	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="max-h-[90vh] overflow-y-auto">
				<DialogHeader>
					<DialogTitle>{version} is paused</DialogTitle>
					<DialogDescription>
						{rollback.rolledBack.length === 0 && rollback.notRolledBack.length === 0
							? `No stage cluster was eligible: none finished on ${version} this month.`
							: `Rollback started for ${rollback.rolledBack.length}, not for ${rollback.notRolledBack.length}.`}
					</DialogDescription>
				</DialogHeader>
				{rollback.rolledBack.length > 0 && (
					<section className="space-y-1 text-sm">
						<h3 className="font-medium">Rollback started ({rollback.rolledBack.length})</h3>
						<ul aria-label="Rollback started" className="space-y-1">
							{startedPages.visible.map((entry) => (
								<li key={entry.clusterId}>
									<ClusterRef organizationId={organizationOf(entry.clusterId)} clusterId={entry.clusterId} />
								</li>
							))}
							{unnamed > 0 && <li className="text-muted-foreground">{unnamed} more, unnamed in the answer</li>}
						</ul>
						<Pager label="Rollback started" paged={startedPages} />
					</section>
				)}
				{rollback.notRolledBack.length > 0 && (
					<section className="space-y-1 text-sm">
						<h3 className="font-medium">No rollback started ({rollback.notRolledBack.length})</h3>
						<ul aria-label="No rollback started" className="space-y-2">
							{stayedPages.visible.map((entry, index) => (
								<li key={`${entry.clusterId}:${stayedPages.page * stayedPages.pageSize + index}`}>
									{entry.clusterId
										? <ClusterRef organizationId={organizationOf(entry.clusterId)} clusterId={entry.clusterId} />
										: <span className="block text-muted-foreground italic">A cluster the answer did not name</span>}
									<span className="block text-muted-foreground">{entry.reason ?? 'No reason given.'}</span>
								</li>
							))}
						</ul>
						<Pager label="No rollback started" paged={stayedPages} />
					</section>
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
						Cycles may pin {release.id}{' '}
						again{release.recommended ? '' : ' once it is recommended'}, customers see it listed, and clusters can be
						created with it.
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
