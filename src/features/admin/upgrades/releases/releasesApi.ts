import { apiClient } from '@/config/apiClient';
import {
	assertSameSession,
	inlineWriteMeta,
	readAgain,
	reportWriteFailure,
	SessionBound,
	WriteNotSent,
} from '@/features/admin/upgrades/staffWrite';
import { UnconfirmedWriteError } from '@/integrations/api/unansweredWrite';
import { errorStatus } from '@/lib/errorStatus';
import { compareVersions } from '@/lib/string/wasAReleasedBeforeB';
import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query';

const releasesQueryKey = ['fabric-admin', 'upgrades', 'releases'] as const;

/** Each flag is true (safe), false (unsafe) or null (unknown, which counts as unsafe). */
export interface ReleaseRollback {
	withinMinor: boolean | null;
	toPreviousMinor: boolean | null;
	notes?: string | null;
}

export interface HarperRelease {
	id: string;
	prerelease?: string | null;
	releasedAt?: string | null;
	recommended?: boolean | null;
	minimum?: boolean | null;
	latest?: boolean | null;
	stable?: boolean | null;
	pausedAt?: string | null;
	pausedBy?: string | null;
	pauseReason?: string | null;
	rollback?: ReleaseRollback | null;
	names?: string[] | null;
	updatedAt?: string | null;
}

/** Central manager lets a pause roll stage clusters back only for a release that marks some rollback safe. */
export const offersRollback = (release: HarperRelease) =>
	release.rollback?.withinMinor === true || release.rollback?.toPreviousMinor === true;

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

const text = (value: unknown) => (typeof value === 'string' ? value : null);

/** Only the shapes the page renders, so an odd field from the server can never reach React as a child. */
function toRelease(row: Record<string, unknown>): HarperRelease {
	const rollback = isRecord(row.rollback) ? row.rollback : null;
	const flag = (value: unknown) => (typeof value === 'boolean' ? value : null);
	return {
		...(row as unknown as HarperRelease),
		releasedAt: text(row.releasedAt),
		pausedAt: text(row.pausedAt),
		pausedBy: text(row.pausedBy),
		pauseReason: text(row.pauseReason),
		updatedAt: text(row.updatedAt),
		names: Array.isArray(row.names) ? row.names.filter((name): name is string => typeof name === 'string') : [],
		rollback: rollback
			? {
				withinMinor: flag(rollback.withinMinor),
				toPreviousMinor: flag(rollback.toPreviousMinor),
				notes: text(rollback.notes),
			}
			: null,
	};
}

/** `null` where central manager does not serve the release table yet. */
export function releasesQueryOptions() {
	return queryOptions({
		queryKey: releasesQueryKey,
		queryFn: async ({ signal }) => {
			try {
				const { data }: { data: unknown } = await apiClient.get('/Admin/HarperRelease/', { signal });
				if (!Array.isArray(data)) {
					throw new Error('Central manager answered with something that is not a list of releases.');
				}
				return data.filter((row) => isRecord(row) && typeof row.id === 'string').map(toRelease);
			} catch (error) {
				if (errorStatus(error) === 404) { return null; }
				throw error;
			}
		},
		retry: false,
		meta: { reportsOwnFailure: true },
	});
}

interface NewRelease {
	version: string;
	releasedAt?: string | null;
	recommended?: boolean;
	minimum?: boolean;
	rollback?: ReleaseRollback;
	names?: string[];
}

export interface ReleaseChange {
	releasedAt?: string | null;
	recommended?: boolean;
	minimum?: boolean;
	rollback?: ReleaseRollback | null;
	paused?: boolean;
	pauseReason?: string;
	rollbackStages?: boolean;
	names?: string[];
}

interface StageRollback {
	rolledBack: Array<{ clusterId?: string; upgradeId?: string } & Record<string, unknown>>;
	notRolledBack: Array<{ clusterId: string; reason?: string | null }>;
}

export type ChangedRelease = HarperRelease & { stageRollback?: StageRollback };

/** An answer that is not the release written leaves the outcome unknown, not a success. */
function confirmedRelease(data: unknown, version: string, rollbackStages = false): ChangedRelease {
	const stages = isRecord(data) ? data.stageRollback : undefined;
	if (
		!isRecord(data) || data.id !== version
		|| (rollbackStages
			&& !(isRecord(stages) && Array.isArray(stages.rolledBack) && Array.isArray(stages.notRolledBack)))
	) {
		throw new UnconfirmedWriteError(`Central manager answered the change to ${version} with something unexpected.`);
	}
	const answer = toRelease(data);
	if (!rollbackStages) { return { ...answer, stageRollback: undefined }; }
	const report = stages as { rolledBack: unknown[]; notRolledBack: unknown[] };
	const notRolledBack = report.notRolledBack.flatMap((entry) =>
		isRecord(entry) && typeof entry.clusterId === 'string'
			? [{ clusterId: entry.clusterId, reason: text(entry.reason) }]
			: []
	);
	// A report that does not hold up entry by entry says nothing reliable about what was rolled back.
	if (!report.rolledBack.every(isRecord) || notRolledBack.length !== report.notRolledBack.length) {
		throw new UnconfirmedWriteError(
			`Central manager paused ${version} but answered with an unreadable rollback report.`,
		);
	}
	return { ...answer, stageRollback: { rolledBack: report.rolledBack as StageRollback['rolledBack'], notRolledBack } };
}

const releasePath = (version: string) =>
	`/Admin/HarperRelease/${encodeURIComponent(version)}` as '/Admin/HarperRelease/{version}';

const CHECKED_FIELDS = ['names', 'recommended', 'minimum', 'releasedAt', 'rollback'] as const;
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * Central manager has no compare-and-swap, and replaces `rollback` whole, so a change is checked against a fresh read
 * first: a field it sends that someone else changed since the dialog opened is refused here rather than reverted there.
 */
function assertReleaseUnchanged(
	version: string,
	change: ReleaseChange,
	openedWith: HarperRelease,
	latest: HarperRelease | undefined,
) {
	if (!latest) { throw new WriteNotSent(`Central manager did not answer with ${version}, so nothing was sent.`); }
	// A pause and unpause in between leave pausedAt as it was, so the record's own stamp is compared too where both reads
	// carry it; it moves on any change, which refuses more than it must but never sends over a newer decision.
	const touched = !!latest.updatedAt && !!openedWith.updatedAt && latest.updatedAt !== openedWith.updatedAt;
	const pausedMoved = change.paused !== undefined && (latest.pausedAt !== openedWith.pausedAt || touched);
	if (
		pausedMoved
		|| CHECKED_FIELDS.some((field) => change[field] !== undefined && !same(latest[field], openedWith[field]))
	) {
		throw new WriteNotSent(`${version} was changed since this dialog opened. Close it and open it again.`);
	}
}

/** The release as read just now, in the shape the page read, so a field the server leaves out compares as shown. */
async function readRelease(version: string) {
	const { data }: { data: unknown } = await apiClient.get(releasePath(version));
	return isRecord(data) && data.id === version ? toRelease(data) : undefined;
}

/** The release table for a check of what a save moves; one row this page cannot read refuses the save. */
async function readCatalog() {
	const { data }: { data: unknown } = await apiClient.get('/Admin/HarperRelease/');
	const readable = (row: unknown) =>
		isRecord(row) && typeof row.id === 'string'
		&& (row.names == null || (Array.isArray(row.names) && row.names.every((name) => typeof name === 'string')));
	if (!Array.isArray(data) || !data.every(readable)) {
		throw new WriteNotSent(
			'Central manager did not answer with a release table this page can check, so nothing was sent.',
		);
	}
	return data.map(toRelease);
}

export const majorOf = (version: string) => version.split('.')[0];

/** The newest build of `version`'s major marked minimum: the oldest a cluster of that major may run. */
export function minimumOf(releases: HarperRelease[], version: string) {
	return releases
		.filter((release) => release.minimum && majorOf(release.id) === majorOf(version))
		.map((release) => release.id)
		.sort(compareVersions)
		.at(-1) ?? null;
}

/** The floor of `version`'s major once `version` is marked, or unmarked, minimum. */
export const floorAfter = (releases: HarperRelease[], version: string, minimum: boolean) =>
	minimumOf(
		releases.filter((release) => release.id !== version).concat(minimum ? [{ id: version, minimum: true }] : []),
		version,
	);

interface FloorShown {
	minimum: boolean;
	shown: string | null;
}

function assertFloorAsShown(version: string, { minimum, shown }: FloorShown, catalog: HarperRelease[]) {
	const now = floorAfter(catalog, version, minimum);
	if (now !== shown) {
		throw new WriteNotSent(
			`Another minimum changed since this dialog opened: the ${majorOf(version)}.x floor would be ${
				now ?? 'unset'
			}, not ${shown ?? 'unset'}. Close it and open it again.`,
		);
	}
}

/** For each label a save gives `version`, every other build holding it: those the save takes it from. */
type LabelHolders = Record<string, string[]>;

export const labelHolders = (releases: HarperRelease[], labels: string[], version: string): LabelHolders =>
	Object.fromEntries(labels.map((label) => [
		label,
		releases
			.filter((release) => release.id !== version && (release.names ?? []).includes(label))
			.map((release) => release.id)
			.sort(),
	]));

const listed = (ids: string[]) => ids.join(' and ') || 'no build';

/** A label is taken from whichever builds hold it when the write lands, so those the dialog named must still hold it. */
function assertLabelsUnmoved(version: string, shown: LabelHolders, catalog: HarperRelease[]) {
	const labels = Object.keys(shown);
	const now = labelHolders(catalog, labels, version);
	const moved = labels.find((label) => now[label].join() !== shown[label].join());
	if (moved) {
		throw new WriteNotSent(
			`“${moved}” is on ${listed(now[moved])} now, not ${
				listed(shown[moved])
			}, since this dialog opened. Close it and open it again.`,
		);
	}
}

export function useAddReleaseMutation() {
	const queryClient = useQueryClient();
	return useMutation<
		ChangedRelease,
		Error,
		SessionBound & { release: NewRelease; holders?: LabelHolders; floor?: FloorShown }
	>({
		mutationFn: async ({ session, release, holders, floor }) => {
			assertSameSession(session);
			if ((holders && Object.keys(holders).length) || floor) {
				const catalog = await readCatalog();
				assertSameSession(session);
				if (holders) { assertLabelsUnmoved(release.version, holders, catalog); }
				if (floor) { assertFloorAsShown(release.version, floor, catalog); }
			}
			const { data } = await apiClient.post('/Admin/HarperRelease/', release);
			return confirmedRelease(data, release.version);
		},
		meta: inlineWriteMeta,
		onError: reportWriteFailure,
		// A pause or a new stable build changes the plan and the paused builds in the status report too.
		onSettled: (_data, _error, { session }) => readAgain(queryClient, ['fabric-admin', 'upgrades'], session),
	});
}

export function useChangeReleaseMutation() {
	const queryClient = useQueryClient();
	return useMutation<
		ChangedRelease,
		Error,
		SessionBound & {
			version: string;
			change: ReleaseChange;
			openedWith?: HarperRelease;
			holders?: LabelHolders;
			floor?: FloorShown;
		}
	>({
		mutationFn: async ({ session, version, change, openedWith, holders, floor }) => {
			assertSameSession(session);
			// A save that reaches other rows checks them and the release itself from one read.
			const catalog = (holders && Object.keys(holders).length) || floor ? await readCatalog() : undefined;
			const latest = openedWith && !catalog ? await readRelease(version) : undefined;
			assertSameSession(session);
			if (openedWith) {
				assertReleaseUnchanged(
					version,
					change,
					openedWith,
					catalog?.find((release) => release.id === version) ?? latest,
				);
			}
			if (holders && catalog) { assertLabelsUnmoved(version, holders, catalog); }
			if (floor && catalog) { assertFloorAsShown(version, floor, catalog); }
			const { data } = await apiClient.patch(releasePath(version), change);
			return confirmedRelease(data, version, change.rollbackStages === true);
		},
		meta: inlineWriteMeta,
		onError: reportWriteFailure,
		onSettled: (_data, _error, { session }) => readAgain(queryClient, ['fabric-admin', 'upgrades'], session),
	});
}
