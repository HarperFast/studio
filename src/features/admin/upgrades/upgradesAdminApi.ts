// The generated spec types nested objects as `Record<string, never>`, so the shapes the pages read are named here.
import { apiClient } from '@/config/apiClient';
import {
	assertSameSession,
	inlineWriteMeta,
	reportWriteFailure,
	SessionBound,
	sessionChangedSince,
	wasNotApplied,
	WriteNotSent,
} from '@/features/admin/upgrades/staffWrite';
import { UnconfirmedWriteError } from '@/integrations/api/unansweredWrite';
import { errorStatus } from '@/lib/errorStatus';
import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query';

const upgradesQueryPrefix = ['fabric-admin', 'upgrades'] as const;

export const UPGRADE_MODES = ['off', 'dry-run', 'free', 'standard', 'all'] as const;
export const LIVE_UPGRADE_MODES: readonly string[] = ['free', 'standard', 'all'];

export type UpgradeSettingValue = string | number | boolean | null;

export interface UpgradeSettingsView {
	mode: string;
	modeSetBy: string | null;
	modeSetAt: string | null;
	refusedMode: string | null;
	settings: Record<string, UpgradeSettingValue>;
	invalidSettings: string | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

const stringOrNull = (value: unknown) => (typeof value === 'string' ? value : null);

function toSettingsView(data: unknown): UpgradeSettingsView | null {
	if (!isRecord(data) || typeof data.mode !== 'string' || !isRecord(data.settings)) { return null; }
	return {
		mode: data.mode,
		modeSetBy: stringOrNull(data.modeSetBy),
		modeSetAt: stringOrNull(data.modeSetAt),
		refusedMode: stringOrNull(data.refusedMode),
		settings: data.settings as Record<string, UpgradeSettingValue>,
		invalidSettings: stringOrNull(data.invalidSettings),
	};
}

// Also whether this central manager serves the automatic-upgrade staff routes at all: every one of them arrived with
// this route, so `null`, a 404 or a body that is not the settings, hides the pages.
async function getUpgradeSettings(signal?: AbortSignal): Promise<UpgradeSettingsView | null> {
	try {
		const { data } = await apiClient.get('/Admin/UpgradeSettings/', { signal });
		return toSettingsView(data);
	} catch (error) {
		if (errorStatus(error) === 404) { return null; }
		throw error;
	}
}

export function upgradeSettingsQueryOptions() {
	return queryOptions({
		queryKey: [...upgradesQueryPrefix, 'settings'],
		queryFn: ({ signal }) => getUpgradeSettings(signal),
		retry: false,
		staleTime: 60_000,
		// The rail asks on every admin page and hides what it gates on a failure; the pages show theirs.
		meta: { quietErrors: true },
	});
}

interface UpgradeSettingsChange extends SessionBound {
	mode?: string;
	settings?: Record<string, UpgradeSettingValue>;
	openedWith?: Record<string, UpgradeSettingValue>;
}

export const upgradeSettingsChangeKey = [...upgradesQueryPrefix, 'settings', 'change'] as const;

/**
 * Central manager has no compare-and-swap, so a change is checked against a fresh read first: a setting this change
 * names that someone else changed since the editor opened is refused here rather than reverted there. A change landing
 * between that read and the write is still lost.
 */
async function changeUpgradeSettings(
	{ openedWith, session, ...change }: UpgradeSettingsChange,
): Promise<UpgradeSettingsView> {
	assertSameSession(session);
	if (change.settings && openedWith) {
		const latest = await getUpgradeSettings();
		if (!latest) { throw new WriteNotSent('Central manager did not answer with the settings, so nothing was sent.'); }
		assertSameSession(session);
		for (const key of Object.keys(change.settings)) {
			const now = latest.settings[key];
			if (now !== openedWith[key]) {
				throw new WriteNotSent(
					`${key} was changed to ${
						String(now)
					} since this editor opened. Close it and open it again to edit the current value.`,
				);
			}
		}
	}
	const { data } = await apiClient.patch('/Admin/UpgradeSettings/', change);
	const view = toSettingsView(data);
	if (!view) {
		throw new UnconfirmedWriteError('Central manager answered the change with something other than the settings.');
	}
	return view;
}

export function useChangeUpgradeSettingsMutation() {
	const queryClient = useQueryClient();
	return useMutation<UpgradeSettingsView, Error, UpgradeSettingsChange, { sentAt: number }>({
		mutationKey: upgradeSettingsChangeKey,
		mutationFn: changeUpgradeSettings,
		onMutate: () => ({ sentAt: Date.now() }),
		meta: inlineWriteMeta,
		onError: (error, { session }) => {
			reportWriteFailure(error);
			if (sessionChangedSince(session)) { return; }
			// A failed answer can still be a committed write, so a read started before it must not stand for it.
			void queryClient.invalidateQueries({ queryKey: upgradesQueryPrefix }, { cancelRefetch: !wasNotApplied(error) });
		},
		onSuccess: async (view, { session }, context) => {
			if (sessionChangedSince(session)) { return; }
			const { queryKey } = upgradeSettingsQueryOptions();
			// A read already in flight would land after this answer and put the old mode back.
			await queryClient.cancelQueries({ queryKey, exact: true });
			if (sessionChangedSince(session)) { return; }
			// A read that finished after this write was sent may hold a later change than this answer does.
			if ((queryClient.getQueryState(queryKey)?.dataUpdatedAt ?? 0) <= (context?.sentAt ?? 0)) {
				queryClient.setQueryData(queryKey, view);
			}
			// A read cancelled above may have held a later change, so a fresh one settles what is shown.
			void queryClient.invalidateQueries({ queryKey, exact: true, refetchType: 'all' });
			void queryClient.invalidateQueries({ queryKey: [...upgradesQueryPrefix, 'plan'] });
			void queryClient.invalidateQueries({ queryKey: [...upgradesQueryPrefix, 'status'] });
		},
	});
}

/** Why a production row waits on its stage cluster (central-manager#1280): `held` once the stage failed. */
interface StageWait {
	outcome: 'held' | 'waiting';
	reason: string | null;
}

export interface PlannedUpgrade {
	clusterId: string;
	organizationId?: string | null;
	role?: string | null;
	source?: string | null;
	fromVersion?: string | null;
	toVersion?: string | null;
	status: string;
	skipReason?: string | null;
	skipCode?: string | null;
	waitReason?: string | null;
	scheduledAt?: string | null;
	failureCode?: string | null;
	/** The stage cluster this row waits for, `null` for none; `undefined` from a central manager before #1280. */
	stageClusterId?: string | null;
	waitingOn?: StageWait | null;
}

interface CycleStep {
	key?: string | null;
	at?: string | null;
	message?: string | null;
}

export interface UpgradeCycle {
	id: string;
	organizationId: string | null;
	kind?: string | null;
	status: string;
	noticeAt?: string | null;
	stageAt?: string | null;
	productionAt?: string | null;
	pins?: Record<string, string | null> | null;
	skipReason?: string | null;
	dryRun?: boolean | null;
	steps?: CycleStep[] | null;
	upgrades: PlannedUpgrade[];
}

/** Something a cycle left out: a whole cycle (`clusterId` null), one cluster, or a count of clusters already current. */
export interface SkippedEntry {
	cycleId: string;
	organizationId: string | null;
	clusterId: string | null;
	status: string;
	code?: string | null;
	count?: number;
	reason?: string | null;
	month?: string;
}

interface SlotLoad {
	week: number;
	weekday: number;
	startHourUtc: number;
	organizations: number;
}

interface OverdueException {
	id: string;
	organizationId: string;
	clusterId?: string | null;
	kind: string;
	reviewDueAt: string;
	reason?: string | null;
}

interface UpgradePlan {
	mode: string;
	refusedMode: string | null;
	month: string;
	cycles: UpgradeCycle[];
	spread: SlotLoad[];
	builds: Record<string, number>;
	skipped: SkippedEntry[];
	overdueExceptions: OverdueException[];
}

const arrayOf = <T>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);

const keyedRecords = (value: unknown, key: string) =>
	arrayOf<unknown>(value).filter((entry): entry is Record<string, unknown> =>
		isRecord(entry) && typeof entry[key] === 'string'
	);

function toStageWait(value: unknown): StageWait | null {
	if (!isRecord(value) || (value.outcome !== 'held' && value.outcome !== 'waiting')) { return null; }
	return { outcome: value.outcome, reason: stringOrNull(value.reason) };
}

/** A field the page shows or sorts, as text; one of another type is shown as it came rather than allowed to throw. */
const shownText = (value: unknown) =>
	value == null
		? null
		: typeof value === 'string'
		? value
		: typeof value === 'object'
		? JSON.stringify(value)
		: String(value);

/** `ids` must be text to be looked up; the `shown` fields are only displayed. */
const textFields = <I extends string, S extends string>(
	row: Record<string, unknown>,
	ids: readonly I[],
	shown: readonly S[],
) => ({
	...Object.fromEntries(ids.map((field) => [field, stringOrNull(row[field])])) as Record<I, string | null>,
	...Object.fromEntries(shown.map((field) => [field, shownText(row[field])])) as Record<S, string | null>,
});

const UPGRADE_TEXT = [
	'role',
	'source',
	'fromVersion',
	'toVersion',
	'skipReason',
	'skipCode',
	'waitReason',
	'scheduledAt',
	'failureCode',
] as const;

function toPlannedUpgrade(upgrade: Record<string, unknown>): PlannedUpgrade {
	return {
		clusterId: upgrade.clusterId as string,
		...textFields(upgrade, ['organizationId'], UPGRADE_TEXT),
		status: shownText(upgrade.status) ?? '',
		stageClusterId: 'stageClusterId' in upgrade ? stringOrNull(upgrade.stageClusterId) : undefined,
		waitingOn: toStageWait(upgrade.waitingOn),
	};
}

const CYCLE_TEXT = ['kind', 'noticeAt', 'stageAt', 'productionAt', 'skipReason'] as const;

function toCycle(cycle: Record<string, unknown>): UpgradeCycle {
	return {
		id: cycle.id as string,
		...textFields(cycle, ['organizationId'], CYCLE_TEXT),
		status: shownText(cycle.status) ?? '',
		dryRun: Boolean(cycle.dryRun),
		pins: isRecord(cycle.pins) ? (cycle.pins as UpgradeCycle['pins']) : null,
		steps: arrayOf<unknown>(cycle.steps).filter(isRecord).map((step) => textFields(step, [], ['key', 'at', 'message'])),
		upgrades: keyedRecords(cycle.upgrades, 'clusterId').map(toPlannedUpgrade),
	};
}

const isSlotLoad = (slot: unknown): slot is SlotLoad =>
	isRecord(slot) && ['week', 'weekday', 'startHourUtc', 'organizations'].every((key) => typeof slot[key] === 'number');

function toSkippedEntry(entry: Record<string, unknown>): SkippedEntry {
	return {
		cycleId: entry.cycleId as string,
		...textFields(entry, ['organizationId', 'clusterId'], ['code', 'reason']),
		status: shownText(entry.status) ?? '',
		...(typeof entry.count === 'number' ? { count: entry.count } : {}),
	};
}

function toPlan(data: unknown, month: string): UpgradePlan {
	if (!isRecord(data)) { throw new Error('Central manager answered the plan with something that is not a plan.'); }
	if (data.month !== month) {
		throw new Error(`Central manager answered with the plan for ${String(data.month)}, not ${month}.`);
	}
	return {
		mode: typeof data.mode === 'string' ? data.mode : 'off',
		refusedMode: stringOrNull(data.refusedMode),
		month,
		cycles: keyedRecords(data.cycles, 'id').map(toCycle),
		spread: arrayOf<unknown>(data.spread).filter(isSlotLoad),
		builds: Object.fromEntries(
			Object.entries(isRecord(data.builds) ? data.builds : {}).filter((entry): entry is [string, number] =>
				typeof entry[1] === 'number'
			),
		),
		skipped: keyedRecords(data.skipped, 'cycleId').map(toSkippedEntry),
		overdueExceptions: keyedRecords(data.overdueExceptions, 'id') as unknown as OverdueException[],
	};
}

export const currentUtcMonth = (now = new Date()) => now.toISOString().slice(0, 7);

export function upgradePlanQueryOptions(month: string) {
	return queryOptions({
		queryKey: [...upgradesQueryPrefix, 'plan', month],
		queryFn: async ({ signal }) => {
			const { data } = await apiClient.get(
				`/Admin/Upgrade/plan?month=${encodeURIComponent(month)}` as '/Admin/Upgrade/plan',
				{ signal },
			);
			return toPlan(data, month);
		},
		retry: false,
		meta: { reportsOwnFailure: true },
	});
}

interface UpgradeRowBrief {
	id: string;
	clusterId: string;
	organizationId?: string | null;
	cycleId?: string | null;
	source?: string | null;
	fromVersion?: string | null;
	toVersion?: string | null;
	status?: string | null;
	skipCode?: string | null;
}

interface ClusterBehind {
	clusterId: string;
	organizationId?: string | null;
	kind?: string | null;
	version: string;
	minimum: string;
	lastUpgrade?: (UpgradeRowBrief & { reason?: string | null; month?: string | null }) | null;
	exceptionIds?: string[] | null;
}

interface FailedUpgrade extends UpgradeRowBrief {
	failureCode?: string | null;
	failedCheck?: string | null;
	error?: string | null;
	finishedAt?: string | null;
}

interface StuckUpgrade extends UpgradeRowBrief {
	startedAt?: string | null;
	workflowId?: string | null;
	workflowStatus?: string | null;
}

interface UpgradeToPatch extends UpgradeRowBrief {
	role?: string | null;
	meantFor?: string | null;
	reason?: string | null;
	month?: string | null;
}

interface WaitingUpgrade extends UpgradeRowBrief {
	scheduledAt?: string | null;
	waitReason?: string | null;
}

interface InterruptedUpgrade extends UpgradeRowBrief {
	scheduledAt?: string | null;
	reason?: string | null;
}

interface DeadDelivery {
	id: string;
	notificationId: string;
	organizationId?: string | null;
	channel?: string | null;
	event?: string | null;
	lastError?: string | null;
}

interface PausedBuild {
	version: string;
	pausedAt?: string | null;
	pausedBy?: string | null;
	pauseReason?: string | null;
}

interface UpgradeStatus {
	mode: string;
	months: string[];
	behind: ClusterBehind[];
	skipped: SkippedEntry[];
	failed: FailedUpgrade[];
	stuck: StuckUpgrade[];
	toPatch: UpgradeToPatch[];
	waiting: WaitingUpgrade[];
	interrupted: InterruptedUpgrade[];
	deadDeliveries: DeadDelivery[];
	paused: PausedBuild[];
	autoPausedLines: Record<string, { at?: string | null; failures?: number | null }>;
}

function toStatus(data: unknown): UpgradeStatus {
	if (!isRecord(data)) {
		throw new Error(
			'Central manager answered the status report with something that is not one.',
		);
	}
	// One odd row or field must not take the report down; only these fields are read as a list or a record.
	const plain = (row: Record<string, unknown>, nested = true): Record<string, unknown> =>
		Object.fromEntries(
			Object.entries(row).map(([field, value]) => [
				field,
				value === null || typeof value !== 'object'
					? value
					: field === 'exceptionIds' && Array.isArray(value)
					? value
					: field === 'lastUpgrade' && nested && isRecord(value)
					? plain(value, false)
					: null,
			]),
		);
	const rows = <T>(value: unknown, key: string): T[] =>
		arrayOf<unknown>(value)
			.filter((row): row is Record<string, unknown> => isRecord(row) && typeof row[key] === 'string')
			.map((row) => plain(row)) as T[];
	return {
		mode: typeof data.mode === 'string' ? data.mode : 'off',
		months: arrayOf<unknown>(data.months).filter((month): month is string => typeof month === 'string'),
		behind: rows(data.behind, 'clusterId'),
		skipped: rows(data.skipped, 'cycleId'),
		failed: rows(data.failed, 'id'),
		stuck: rows(data.stuck, 'id'),
		toPatch: rows(data.toPatch, 'id'),
		waiting: rows(data.waiting, 'id'),
		interrupted: rows(data.interrupted, 'id'),
		deadDeliveries: rows(data.deadDeliveries, 'id'),
		paused: rows(data.paused, 'version'),
		autoPausedLines: isRecord(data.autoPausedLines)
			? Object.fromEntries(
				Object.entries(data.autoPausedLines).filter(([, entry]) => isRecord(entry)),
			) as UpgradeStatus[
				'autoPausedLines'
			]
			: {},
	};
}

// `null` where central manager predates the report: it answers 404 `Report not found` there.
export function upgradeStatusQueryOptions() {
	return queryOptions({
		queryKey: [...upgradesQueryPrefix, 'status'],
		queryFn: async ({ signal }) => {
			try {
				const { data } = await apiClient.get('/Admin/Upgrade/status', { signal });
				return toStatus(data);
			} catch (error) {
				if (errorStatus(error) === 404) { return null; }
				throw error;
			}
		},
		retry: false,
		meta: { reportsOwnFailure: true },
	});
}
