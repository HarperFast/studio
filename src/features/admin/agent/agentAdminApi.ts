// Central manager's investigation-agent reads (`/Admin/Investigation`, `/Admin/AgentOverview`; settings are Configuration's),
// hand-typed from the endpoint contract on central-manager#1201: the generated SDK does not carry these paths, so URLs
// are cast as elsewhere. Every shape and parameter the page relies on is named here, so a contract change is one file.
import { apiClient } from '@/config/apiClient';
import { updateConfiguration } from '@/features/admin/configuration/mutations/useUpdateConfiguration';
import {
	configurationQueryKey,
	getConfigurationQueryOptions,
} from '@/features/admin/configuration/queries/getConfiguration';
import { AdminConfigurationEntry } from '@/integrations/api/api.patch';
import { errorStatus } from '@/lib/errorStatus';
import { pollUnlessForbidden } from '@/react-query/pollUnlessForbidden';
import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

const RUN_STATUSES = ['pending', 'running', 'completed', 'error', 'cancelled', 'expired'] as const;
type RunStatus = (typeof RUN_STATUSES)[number];
const OPEN_RUN_STATUSES: readonly string[] = ['pending', 'running'];
export const PAST_RUN_STATUSES = ['completed', 'error', 'cancelled', 'expired'] as const;
/** Contract v4: `terminal` is every finished status, filtered on the server; `active` is pending or running. */
type RunStatusFilter = RunStatus | 'active' | 'terminal';

export const TRIGGER_KINDS = ['manual', 'failed_operation', 'version_upgrade', 'bulk_upgrade'] as const;
export type TriggerKind = (typeof TRIGGER_KINDS)[number];

export const VERDICTS = ['healthy', 'degraded', 'down', 'unknown'] as const;
export type Verdict = (typeof VERDICTS)[number];

type Confidence = 'high' | 'medium' | 'low';
export type RunStage = 'admitted' | 'gathering' | 'model' | 'finding' | 'finished';

interface RunTrigger {
	kind?: string;
	ref?: string | null;
	windowMinutes?: number | null;
	operation?: string | null;
	reason?: string | null;
	by?: string | null;
}

interface RunCost {
	reservedUsd?: number | null;
	spentUsd?: number | null;
	spendKnown?: boolean | null;
	tokens?: unknown;
}

export interface RunSummary {
	id: string;
	clusterId: string;
	organizationId?: string | null;
	/** Contract v4; null when the cluster or organization is gone. */
	clusterName?: string | null;
	organizationName?: string | null;
	role: string;
	triggerKind: string;
	trigger?: RunTrigger | null;
	status: RunStatus | string;
	stage: RunStage | string;
	verdict?: Verdict | null;
	confidence?: Confidence | null;
	startedBy?: string | null;
	createdAt: string;
	startedAt?: string | null;
	modelCallAt?: string | null;
	finishedAt?: string | null;
	deadline?: string | null;
	cost?: RunCost | null;
	error?: string | null;
	blindSpots?: string[] | null;
}

export interface EvidenceEntry {
	id: string;
	name?: string | null;
	status?: 'ok' | 'blind_spot' | string;
	coverage?: 'complete' | 'partial' | 'none' | string;
	reason?: string | null;
	bytes?: number | null;
	durationMs?: number | null;
	at?: string | null;
	text?: string | null;
}

interface FindingHypothesis {
	cause: string;
	confidence: Confidence | string;
	evidence?: string[];
	against?: string[];
}

export interface Finding {
	triage?: { verdict?: string; summary?: string } | null;
	hypotheses?: FindingHypothesis[];
	blindSpots?: string[];
	rejected?: Array<{ cause: string; reason: string }>;
	captureBeforeRestart?: string[];
	nextStep?: string | null;
}

export interface AgentWatch {
	id: string;
	runId?: string | null;
	clusterId: string;
	/** Null when the row is gone. */
	clusterName?: string | null;
	organizationId?: string | null;
	organizationName?: string | null;
	kind: 'status_key' | 'log_message' | 'metric' | string;
	key: string;
	threshold?: number | null;
	firing?: boolean | null;
	lastValue?: unknown;
	lastEvaluatedAt?: string | null;
	expiresAt?: string | null;
	createdAt?: string | null;
}

export interface RunDetail extends RunSummary {
	/** The span the reads covered: the look-back before the run started. */
	windowStart?: string | null;
	windowEnd?: string | null;
	evidence?: EvidenceEntry[] | null;
	brief?: string | null;
	finding?: Finding | null;
	watches?: AgentWatch[] | null;
}

interface RoleSpend {
	role: string;
	enabled: boolean;
	monthlyBudgetUsd: number | null;
	reservedUsd: number;
	spentUsd: number;
	runs: number;
	updatedAt: string | null;
}

export interface AgentOverview {
	month: string;
	agentEnabled: boolean;
	runBudgetUsd: number | null;
	roles: RoleSpend[];
}

/**
 * A time range: the contract's 30-day default, a span ending now, explicit dates, or `all` (no bounds, which the
 * server allows only for open statuses: the top open-run list).
 */
export type RunRange =
	| { kind: 'all' }
	| { kind: 'default' }
	| { kind: 'last'; hours: number }
	| { kind: 'between'; from: string; to: string };

export interface RunFilters {
	range: RunRange;
	status?: RunStatusFilter;
	triggerKind?: TriggerKind;
	verdict?: Verdict;
	clusterId?: string;
	organizationId?: string;
}

export const RUN_PAGE_SIZE = 50;
/** Contract: a list with no `from` or `to` covers the last 30 days (open statuses excepted). */
const DEFAULT_RANGE_DAYS = 30;
/** The server's largest page; the top open-run list asks for all of it, since it is not paged. */
export const RUN_MAX_PAGE = 200;
/** Contract (central-manager#1201): "`end` at most 2,000 (`400` beyond: narrow the range instead of paging deeper)". */
export const RUN_MAX_END = 2_000;

export const isOpenRun = (run: Pick<RunSummary, 'status'>) => OPEN_RUN_STATUSES.includes(run.status);

const RUN_BASE = '/Admin/Investigation/';

export function runPath(id: string): string {
	return `${RUN_BASE}${encodeURIComponent(id)}`;
}

/**
 * The list request's query string. `from` for a trailing span is resolved here, at request time, so a poll keeps
 * the window ending now; with `from` alone the server ends the range at now (contract: "to never defaults past now").
 * `between` dates are whole UTC days, `to` exclusive.
 */
export function runListQueryString(
	filters: RunFilters,
	start: number,
	now = Date.now(),
	pageSize = RUN_PAGE_SIZE,
): string {
	const params: string[] = [];
	const set = (name: string, value: string | undefined) => {
		const trimmed = value?.trim();
		if (trimmed) { params.push(`${name}=${encodeURIComponent(trimmed)}`); }
	};
	set('status', filters.status);
	set('triggerKind', filters.triggerKind);
	set('verdict', filters.verdict);
	set('clusterId', filters.clusterId);
	set('organizationId', filters.organizationId);
	const { range } = filters;
	// Unbounded, the server answers every open run whatever its age, so the default must be sent to mean 30 days.
	if (range.kind === 'default' && filters.status === 'active') {
		set('from', new Date(now - DEFAULT_RANGE_DAYS * 86_400_000).toISOString());
	} else if (range.kind === 'last') {
		set('from', new Date(now - range.hours * 3_600_000).toISOString());
	} else if (range.kind === 'between') {
		set('from', range.from);
		set('to', range.to);
	}
	params.push(`limit(${start},${start + pageSize})`);
	return params.join('&');
}

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

export async function getRuns(filters: RunFilters, start: number, pageSize = RUN_PAGE_SIZE): Promise<RunSummary[]> {
	const { data } = await apiClient.get(
		`${RUN_BASE}?${runListQueryString(filters, start, Date.now(), pageSize)}` as '/Admin/Region/',
	);
	if (!Array.isArray(data)) { throw new Error('Central manager did not answer with a list of runs.'); }
	return (data as unknown[]).filter((row): row is RunSummary => isObject(row) && typeof row.id === 'string');
}

export async function getRun(id: string): Promise<RunDetail> {
	const { data } = await apiClient.get(runPath(id) as '/Admin/Region/');
	if (!isObject(data) || typeof data.id !== 'string') { throw new Error('Central manager did not answer with a run.'); }
	const run = data as unknown as RunDetail;
	return {
		...run,
		evidence: Array.isArray(run.evidence) ? run.evidence : [],
		watches: Array.isArray(run.watches) ? run.watches : [],
		blindSpots: Array.isArray(run.blindSpots) ? run.blindSpots : [],
	};
}

export async function getAgentOverview(): Promise<AgentOverview> {
	const { data } = await apiClient.get('/Admin/AgentOverview/' as '/Admin/Region/');
	if (!isObject(data) || typeof data.month !== 'string') {
		throw new Error('Central manager did not answer with the agent overview.');
	}
	const overview = data as unknown as AgentOverview;
	return {
		...overview,
		agentEnabled: overview.agentEnabled === true,
		runBudgetUsd: overview.runBudgetUsd ?? null,
		roles: Array.isArray(overview.roles) ? overview.roles : [],
	};
}

const agentQueryPrefix = ['fabric-admin', 'agent'] as const;
const runListPrefix = [...agentQueryPrefix, 'runs'] as const;
export const agentOverviewQueryKey = [...agentQueryPrefix, 'overview'] as const;

// Contract "Staying current": 5 s while an open run is shown or the view is status=active, else 30 s.
export const FAST_POLL_MS = 5_000;
export const SLOW_POLL_MS = 30_000;

/** The list's poll interval for its last answer. */
export function runListInterval(filters: RunFilters, rows: RunSummary[] | undefined): number {
	return filters.status === 'active' || rows?.some(isOpenRun) ? FAST_POLL_MS : SLOW_POLL_MS;
}

/**
 * One page of runs. Each poll re-sends the same request and replaces the page, never merges: that is what drops a
 * run that left the filter. React Query renders only the current key's answer, so a reply for filters the user has
 * since changed is never shown.
 */
export function runListQueryOptions(filters: RunFilters, start = 0, pageSize = RUN_PAGE_SIZE) {
	return queryOptions({
		queryKey: [...runListPrefix, filters, start, pageSize],
		queryFn: () => getRuns(filters, start, pageSize),
		retry: false,
		meta: { quietErrors: true },
		refetchIntervalInBackground: false,
		refetchInterval: (query) => pollUnlessForbidden(runListInterval(filters, query.state.data))(query),
	});
}

export function runDetailQueryOptions(id: string) {
	return queryOptions({
		queryKey: [...agentQueryPrefix, 'run', id],
		queryFn: () => getRun(id),
		retry: false,
		meta: { quietErrors: true },
		refetchIntervalInBackground: false,
		refetchInterval: (query) => {
			const run = query.state.data;
			if (errorStatus(query.state.error) === 404) { return false; }
			// A finished run is final, but the cluster's open watches it carries keep changing.
			if (run && !isOpenRun(run)) { return run.watches?.length ? pollUnlessForbidden(SLOW_POLL_MS)(query) : false; }
			return pollUnlessForbidden(FAST_POLL_MS)(query);
		},
	});
}

export function agentOverviewQueryOptions() {
	return queryOptions({
		queryKey: agentOverviewQueryKey,
		queryFn: getAgentOverview,
		retry: false,
		meta: { quietErrors: true },
		// Besides the refetch on an open run's arrival or exit, so a run that starts and ends between two polls still lands.
		refetchIntervalInBackground: false,
		refetchInterval: pollUnlessForbidden(SLOW_POLL_MS),
	});
}

/** The data sources the agent reads; every other agent setting is named `AGENT_…`. */
const AGENT_DATA_SOURCE_KEYS = ['GRAFANA_LOKI_URL', 'GRAFANA_MIMIR_URL', 'HARPER_EYE_URL'];
/** Central Manager refuses writes to these, but their rows stay in each environment's database. */
const RETIRED_AGENT_KEYS = ['AGENT_SLACK_CHANNEL'];
const isAgentSetting = (name: string) =>
	(name.startsWith('AGENT_') && !RETIRED_AGENT_KEYS.includes(name)) || AGENT_DATA_SOURCE_KEYS.includes(name);

const agentSettingsOf = (rows: AdminConfigurationEntry[]) => rows.filter((row) => isAgentSetting(row.name));

/**
 * The agent's settings are Admin → Configuration's rows (contract v5; needs config:read), read through that page's own
 * query so a save on either page refreshes both. Polled here so a change made elsewhere shows up beside the activity.
 */
export function agentSettingsQueryOptions() {
	return queryOptions({
		...getConfigurationQueryOptions(),
		select: agentSettingsOf,
		meta: { quietErrors: true },
		refetchIntervalInBackground: false,
		refetchInterval: pollUnlessForbidden(SLOW_POLL_MS),
	});
}

const ACTIVE_FILTERS: RunFilters = { range: { kind: 'all' }, status: 'active' };

/** The page's top open-run list: one unpaged request for the server's largest page. */
export const activeRunsQueryOptions = () => runListQueryOptions(ACTIVE_FILTERS, 0, RUN_MAX_PAGE);

const isActiveListKey = (key: readonly unknown[]) => key[5] === RUN_MAX_PAGE;

/** Refetch run lists after something that changes runs; `exceptActive` when the active list's own poll saw it. */
export function invalidateRunLists(queryClient: ReturnType<typeof useQueryClient>, { exceptActive = false } = {}) {
	return queryClient.invalidateQueries({
		queryKey: runListPrefix,
		predicate: (query) => !(exceptActive && isActiveListKey(query.queryKey)),
	});
}

/** Cancel needs agent:run. Every settle refetches, since an unanswered cancel may have landed. */
export function useCancelRunMutation() {
	const queryClient = useQueryClient();
	return useMutation({
		networkMode: 'always',
		mutationFn: async (id: string) => {
			const { data } = await apiClient.delete(runPath(id) as '/Cluster/{id}');
			return data as unknown as { id: string; status: string };
		},
		onSuccess: (result, id) => {
			const status = result?.status;
			const message = status === 'cancelled'
				? 'Run cancelled'
				: status && !OPEN_RUN_STATUSES.includes(status)
				? `Run had already finished (${status})`
				: 'Cancel requested; the run stops shortly';
			toast.success(message, { description: id });
		},
		onSettled: (_data, _error, id) => {
			void invalidateRunLists(queryClient);
			void queryClient.invalidateQueries({ queryKey: [...agentQueryPrefix, 'run', id] });
			void queryClient.invalidateQueries({ queryKey: agentOverviewQueryKey });
		},
	});
}

/** Look-back windows the start dialog offers; central manager accepts 1 minute to 7 days. */
export const LOOK_BACK_CHOICES = [60, 360, 1_440, 10_080] as const;
export const RUN_REF_MAX = 200;

interface StartRunRequest {
	clusterId: string;
	lookBackMinutes: number;
	/** Free text kept on the run's trigger: why staff started it. */
	ref?: string;
}

/** `attached`: the cluster already had an open run, which is answered instead of starting a second one. */
interface StartedRun {
	id: string;
	clusterId: string;
	status: string;
	attached: boolean;
}

async function startRun({ clusterId, lookBackMinutes, ref }: StartRunRequest): Promise<StartedRun> {
	const { data } = await apiClient.post(RUN_BASE as '/Admin/Region/', {
		clusterId,
		lookBackMinutes,
		trigger: { kind: 'manual', ...(ref ? { ref } : {}) },
	} as never);
	const answer: unknown = data;
	// The page navigates to the answered id, so an answer without one must fail here rather than open /agent/undefined.
	if (!isObject(answer) || typeof answer.id !== 'string' || !answer.id) {
		throw new Error('Central manager accepted the run but did not answer its id');
	}
	return { ...answer, attached: answer.attached === true } as unknown as StartedRun;
}

export function useStartRunMutation() {
	const queryClient = useQueryClient();
	return useMutation({
		networkMode: 'always',
		mutationFn: startRun,
		onSettled: () => {
			void invalidateRunLists(queryClient);
			void queryClient.invalidateQueries({ queryKey: agentOverviewQueryKey });
		},
	});
}

export interface SettingChange {
	name: string;
	value: unknown;
	expected: unknown;
}

/**
 * Save the changed settings one key at a time through Admin → Configuration's own write, so its per-key access rule
 * and its changed-since-opened check apply unchanged. Stops at the first refusal; the keys before it are saved.
 */
export async function saveAgentSettings(changes: SettingChange[]): Promise<string[]> {
	const saved: string[] = [];
	for (const change of changes) {
		try {
			await updateConfiguration(change);
		} catch (error) {
			throw Object.assign(error instanceof Error ? error : new Error(String(error)), { saved, failed: change.name });
		}
		saved.push(change.name);
	}
	return saved;
}

export interface SettledSave {
	/** Every key the save set out to write. */
	sent: string[];
	/** The keys that were saved, on success and on a partial failure alike. */
	saved: string[];
	/** The change the save stopped at, and why; absent when every key was saved. */
	failed?: { change: SettingChange; error: unknown };
}

/**
 * `onSend` hears what a save is about to write; `onOutcome` hears what it did as soon as that is known, before the
 * refreshes; `onSettledSave` hears it again once they are done, which is when drafts may be cleared without an edit
 * starting from the old values.
 */
export function useSaveAgentSettingsMutation(
	{ onSend, onOutcome, onSettledSave }: {
		onSend?: (changes: SettingChange[]) => void;
		onOutcome?: (result: SettledSave) => void;
		onSettledSave?: (result: SettledSave) => void;
	} = {},
) {
	const queryClient = useQueryClient();
	return useMutation({
		networkMode: 'always',
		mutationFn: saveAgentSettings,
		onMutate: (changes) => onSend?.(changes),
		onSuccess: (saved) =>
			toast.success(saved.length === 1 ? `${saved[0]} updated` : `${saved.length} settings updated`),
		// Awaited, so the save stays pending until the form holds the saved values and an edit cannot start from old ones.
		onSettled: async (saved, failure, changes) => {
			const acknowledged = saved ?? (failure as { saved?: string[] } | null)?.saved ?? [];
			const failedName = (failure as { failed?: string } | null)?.failed;
			const failedChange = failedName ? changes.find(({ name }) => name === failedName) : undefined;
			const result: SettledSave = {
				sent: changes.map(({ name }) => name),
				saved: acknowledged,
				...(failedChange ? { failed: { change: failedChange, error: failure } } : {}),
			};
			onOutcome?.(result);
			// A poll that started before this save could still answer with the old value after the seed below.
			await queryClient.cancelQueries({ queryKey: configurationQueryKey });
			// A confirmed write is the server's value now. Holding it in the cache keeps the next edit's baseline right
			// even when the refetch below fails; a successful refetch replaces it with the stored row.
			// Only over the value the save replaced: a poll may already hold a later save by someone else.
			queryClient.setQueryData<AdminConfigurationEntry[]>(configurationQueryKey, (current) =>
				current?.map((entry) => {
					const change = acknowledged.includes(entry.name) && changes.find(({ name }) => name === entry.name);
					return change && JSON.stringify(entry.value ?? null) === JSON.stringify(change.expected ?? null)
						? { ...entry, value: change.value }
						: entry;
				}));
			await Promise.allSettled([
				queryClient.invalidateQueries({ queryKey: agentOverviewQueryKey }),
				queryClient.invalidateQueries({ queryKey: configurationQueryKey }),
			]);
			onSettledSave?.(result);
		},
	});
}
