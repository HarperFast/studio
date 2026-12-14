// Central manager's automatic-upgrade staff reads and the mode and settings write. The generated spec types nested
// objects as `Record<string, never>`, so the shapes the pages read are named here.
import { apiClient } from '@/config/apiClient';
import { authStore, OverallAppSignIn } from '@/features/auth/store/authStore';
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

/**
 * GET /Admin/UpgradeSettings/ (upgrade:read). Also the answer to whether this central manager serves the automatic-
 * upgrade staff routes at all: every one of them arrived with this route, so `null`, a 404 or a body that is not the
 * settings, hides the pages.
 */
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
		meta: { reportsOwnFailure: true },
	});
}

interface UpgradeSettingsChange {
	mode?: string;
	settings?: Record<string, UpgradeSettingValue>;
	/** The settings the editor opened on, for the check that nobody changed one of these since. */
	openedWith?: Record<string, UpgradeSettingValue>;
	/** Read when the person asks for the change, so a sign-out before it is sent stops it. */
	signOutGeneration: number;
}

export const withSession = <T>(change: T) => ({
	...change,
	signOutGeneration: authStore.getSignOutGeneration(OverallAppSignIn),
});

const signedOutSince = (generation: number) => authStore.getSignOutGeneration(OverallAppSignIn) !== generation;

// Each write shows its failure in its own dialog, so the global toast stays out; the RUM report stays in.
const inlineWriteMeta = { skipGlobalErrorToast: true };
const reportWriteFailure = (error: Error) => console.error(error);

/** Shared by every change, so a card can tell that one is still in flight after its dialog was left behind. */
export const upgradeSettingsChangeKey = [...upgradesQueryPrefix, 'settings', 'change'] as const;

/**
 * Central manager has no compare-and-swap, so a change is checked against a fresh read first: a setting this change
 * names that someone else changed since the editor opened is refused here rather than reverted there. A change landing
 * between that read and the write is still lost.
 */
async function changeUpgradeSettings(
	{ openedWith, signOutGeneration, ...change }: UpgradeSettingsChange,
): Promise<UpgradeSettingsView> {
	const assertSession = () => {
		if (signedOutSince(signOutGeneration)) { throw new Error('The session ended before the change was sent.'); }
	};
	assertSession();
	if (change.settings && openedWith) {
		const latest = await getUpgradeSettings();
		if (!latest) { throw new Error('Central manager did not answer with the settings, so nothing was sent.'); }
		assertSession();
		for (const key of Object.keys(change.settings)) {
			const now = latest.settings[key];
			if (now !== openedWith[key]) {
				throw new Error(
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
		throw new Error('Central manager answered with something other than the settings. Reload to see what is set.');
	}
	return view;
}

export function useChangeUpgradeSettingsMutation() {
	const queryClient = useQueryClient();
	return useMutation<UpgradeSettingsView, Error, UpgradeSettingsChange>({
		mutationKey: upgradeSettingsChangeKey,
		mutationFn: changeUpgradeSettings,
		meta: inlineWriteMeta,
		onError: (error) => {
			reportWriteFailure(error);
			// A failed answer can still be a committed write.
			void queryClient.invalidateQueries({ queryKey: upgradesQueryPrefix });
		},
		onSuccess: async (view, { signOutGeneration }) => {
			if (signedOutSince(signOutGeneration)) { return; }
			const { queryKey } = upgradeSettingsQueryOptions();
			// A read already in flight would land after this answer and put the old mode back.
			await queryClient.cancelQueries({ queryKey, exact: true });
			queryClient.setQueryData(queryKey, view);
			void queryClient.invalidateQueries({ queryKey: [...upgradesQueryPrefix, 'plan'] });
			void queryClient.invalidateQueries({ queryKey: [...upgradesQueryPrefix, 'status'] });
		},
	});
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
}

interface CycleStep {
	key?: string;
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

export interface OverdueException {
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

function toPlan(data: unknown, month: string): UpgradePlan {
	if (!isRecord(data)) { throw new Error('Central manager answered the plan with something that is not a plan.'); }
	if (data.month !== month) {
		throw new Error(`Central manager answered with the plan for ${String(data.month)}, not ${month}.`);
	}
	return {
		mode: typeof data.mode === 'string' ? data.mode : 'off',
		refusedMode: stringOrNull(data.refusedMode),
		month,
		cycles: arrayOf<UpgradeCycle>(data.cycles).map((cycle) => ({ ...cycle, upgrades: arrayOf(cycle.upgrades) })),
		spread: arrayOf(data.spread),
		builds: isRecord(data.builds) ? (data.builds as Record<string, number>) : {},
		skipped: arrayOf(data.skipped),
		overdueExceptions: arrayOf(data.overdueExceptions),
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
	return {
		mode: typeof data.mode === 'string' ? data.mode : 'off',
		months: arrayOf(data.months),
		behind: arrayOf(data.behind),
		skipped: arrayOf(data.skipped),
		failed: arrayOf(data.failed),
		stuck: arrayOf(data.stuck),
		toPatch: arrayOf(data.toPatch),
		waiting: arrayOf(data.waiting),
		interrupted: arrayOf(data.interrupted),
		deadDeliveries: arrayOf(data.deadDeliveries),
		paused: arrayOf(data.paused),
		autoPausedLines: isRecord(data.autoPausedLines)
			? (data.autoPausedLines as UpgradeStatus['autoPausedLines'])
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
