import { getSessionStorage } from '@/lib/storage/getSessionStorage';
import { setSessionStorage } from '@/lib/storage/setSessionStorage';

export type ActivityState = 'running' | 'succeeded' | 'failed' | 'cancelled' | 'unknown';

export interface ActivityProgress {
	done: number;
	total: number;
}

export interface Activity {
	readonly id: string;
	/** Names the work ("Restarting Production"). It never changes; the state and `detail` do. */
	readonly title: string;
	readonly state: ActivityState;
	readonly label?: string;
	readonly detail?: string;
	readonly serverMessage?: string;
	readonly progress?: ActivityProgress;
	readonly cancel?: 'offered' | 'requested';
	readonly startedAt: number;
	readonly endedAt?: number;
	/** The route path it was started from, or the one its result is on. */
	readonly page: string;
	/** It only reads, so stopping halfway leaves nothing to check. */
	readonly readOnly?: true;
	/** Put away in the bell, so the card that comes out of it leaves this out. Its result comes out again. */
	readonly tucked?: true;
}

export interface ActivityOutcome {
	/** Studio's own words. Stored, so never a server's text. */
	detail?: string;
	/** What Harper or central manager said. Shown as text and kept in memory only. */
	serverMessage?: string;
	/** Replaces the state's usual name where Studio has a more exact one, such as "Not back yet". */
	label?: string;
	/** The route path the result is on, where that isn't the page it was started from. */
	page?: string;
}

interface ActivityUpdate {
	detail?: string;
	progress?: ActivityProgress;
	/** A detail that only ticks, such as elapsed time, so screen readers aren't told of it. */
	quiet?: boolean;
}

export interface ActivityHandle {
	update(change: ActivityUpdate): void;
	succeed(outcome?: ActivityOutcome): void;
	fail(outcome?: ActivityOutcome): void;
	/** Studio didn't see it end, so it may have worked. Never shown as a failure. */
	unknown(outcome?: ActivityOutcome): void;
	cancelled(outcome?: ActivityOutcome): void;
	/** False once a sign-out has cleared the list: what the work produced belongs to an account that has left. */
	isListed(): boolean;
}

export type ActivityEvent =
	| { type: 'started' | 'progressed' | 'cancelRequested' | 'ended'; activity: Activity }
	| { type: 'cleared' };

export interface ActivitySummary {
	readonly running: number;
	/** Failed and unknown outcomes nobody has dismissed. */
	readonly needsAttention: number;
}

interface StoredActivities {
	owner: string;
	entries: Activity[];
}

export const INTERRUPTED_DETAIL = 'Check before you try again. The page was reloaded or copied to a new tab, '
	+ "so Studio can't tell how this ended.";

/** For a `finally` after work whose loop may have thrown before saying how it ended. */
export const LOST_TRACK_DETAIL = 'Check before you try again. Studio hit an unexpected problem while following this, '
	+ "so it can't tell how it ended.";

/** What a reload does to work that changes nothing: it stopped, and starting it again is safe. */
const STOPPED_LABEL = 'Stopped';
export const STOPPED_DETAIL = 'The page was reloaded or copied to a new tab before this finished. '
	+ 'Start it again if you still need it.';

/** For a failure whose only explanation was the server's, which isn't stored. */
export const REASON_NOT_KEPT_DETAIL = "Studio doesn't keep what the server said when the page is reloaded.";

/** Unknown outcomes aren't counted: none is dropped before someone has dismissed it. */
export const MAX_ENDED = 50;
const MAX_TITLE = 200;
const MAX_TEXT = 1_000;
const MAX_UNDELIVERED = 10;

const STORED_STATES: ReadonlySet<unknown> = new Set<ActivityState>(['running', 'failed', 'unknown']);

/** Newest first. */
let activities: readonly Activity[] = [];
let summary: ActivitySummary = { running: 0, needsAttention: 0 };
let owner: string | undefined;
let lastId = 0;
let undelivered: ActivityEvent[] = [];
const cancellers = new Map<string, () => void>();
const listeners = new Set<() => void>();
const eventListeners = new Set<(event: ActivityEvent) => void>();

// Nothing here may throw into the work being reported: a throwing `succeed()` inside a `try` would send finished work
// into its `catch`.
function guarded(run: () => void): void {
	try {
		run();
	} catch (error) {
		console.error(error);
	}
}

function clip(text: string | undefined, max: number): string | undefined {
	return text && text.length > max ? `${text.slice(0, max - 1)}…` : text || undefined;
}

/** A route's path as the address bar spells it, without its search: that can hold what someone was looking for. */
export function pageOf(href: string): string {
	return href.replace(/[?#].*$/, '').replace(/(.)\/+$/, '$1') || '/';
}

/** Studio routes in the hash, so `location.pathname` is the same on every page. */
export function currentPage(): string {
	return pageOf(typeof window === 'undefined' ? '' : window.location.hash.replace(/^#/, ''));
}

function publish(next: readonly Activity[]): void {
	activities = next;
	const running = next.filter(({ state }) => state === 'running').length;
	const needsAttention = next.filter(({ state }) => state === 'failed' || state === 'unknown').length;
	if (running !== summary.running || needsAttention !== summary.needsAttention) {
		summary = { running, needsAttention };
	}
	for (const listener of listeners) {
		guarded(listener);
	}
}

function emit(event: ActivityEvent): void {
	if (!eventListeners.size) {
		undelivered = [...undelivered, event].slice(-MAX_UNDELIVERED);
		return;
	}
	for (const listener of eventListeners) {
		guarded(() => listener(event));
	}
}

function persist(): void {
	const entries = activities.filter(({ state }) => STORED_STATES.has(state)).map((activity) => {
		const { id, title, state, label, detail, startedAt, endedAt, page, readOnly, tucked } = activity;
		return state === 'running'
			? { id, title, state, startedAt, page, readOnly }
			: { id, title, state, label, detail, startedAt, endedAt, page, tucked };
	});
	try {
		setSessionStorage('Activity', entries.length ? { owner, entries } : undefined);
	} catch (error) {
		console.debug('Could not store the activity list, so it is only in memory', error);
	}
}

function replace(id: string, change: Partial<Activity>): Activity | undefined {
	const current = activities.find((activity) => activity.id === id);
	if (current?.state !== 'running') {
		return undefined;
	}
	const next = { ...current, ...change };
	publish(evictOldest(activities.map((activity) => activity.id === id ? next : activity)));
	return next;
}

/** Drops the oldest results over the limit, and a failure only once no success or cancellation is left to drop. */
function evictOldest(list: readonly Activity[]): readonly Activity[] {
	const ended = list.filter(({ state }) => state !== 'running' && state !== 'unknown');
	if (ended.length <= MAX_ENDED) {
		return list;
	}
	const failed = ({ state }: Activity) => state === 'failed' ? 1 : 0;
	const evicted = new Set(
		ended
			.sort((a, b) => failed(a) - failed(b) || (a.endedAt ?? 0) - (b.endedAt ?? 0))
			.slice(0, ended.length - MAX_ENDED)
			.map(({ id }) => id),
	);
	return list.filter(({ id }) => !evicted.has(id));
}

function end(id: string, state: Exclude<ActivityState, 'running'>, outcome: ActivityOutcome = {}): void {
	const ended = replace(id, {
		state,
		label: clip(outcome.label, MAX_TITLE),
		detail: clip(outcome.detail, MAX_TEXT),
		serverMessage: clip(outcome.serverMessage, MAX_TEXT),
		progress: undefined,
		cancel: undefined,
		tucked: undefined,
		endedAt: Date.now(),
		...(outcome.page && { page: outcome.page }),
	});
	if (ended) {
		cancellers.delete(id);
		persist();
		emit({ type: 'ended', activity: ended });
	}
}

/**
 * Lists work the person started, and returns the handle that reports on it. Its methods never throw, and do nothing
 * once the entry has ended or a sign-out has cleared it, so a loop that outlives its page can go on calling them.
 */
export function startActivity(
	{ title, detail, onCancel, readOnly }: { title: string; detail?: string; onCancel?: () => void; readOnly?: true },
): ActivityHandle {
	const id = `${Date.now().toString(36)}-${++lastId}`;
	const activity: Activity = {
		id,
		title: clip(title, MAX_TITLE) ?? '',
		state: 'running',
		detail: clip(detail, MAX_TEXT),
		cancel: onCancel && 'offered',
		startedAt: Date.now(),
		page: currentPage(),
		readOnly,
	};
	if (onCancel) {
		cancellers.set(id, onCancel);
	}
	publish([activity, ...activities]);
	persist();
	emit({ type: 'started', activity });
	return {
		update(change) {
			const current = activities.find((entry) => entry.id === id);
			const detail = 'detail' in change ? clip(change.detail, MAX_TEXT) : current?.detail;
			const { done, total } = change.progress ?? current?.progress ?? {};
			const sameDetail = detail === current?.detail;
			if (sameDetail && done === current?.progress?.done && total === current?.progress?.total) {
				return;
			}
			const updated = replace(id, { detail, ...(change.progress && { progress: change.progress }) });
			if (updated?.detail && !sameDetail && !change.quiet) {
				emit({ type: 'progressed', activity: updated });
			}
		},
		succeed: (outcome) => end(id, 'succeeded', outcome),
		fail: (outcome) => end(id, 'failed', outcome),
		unknown: (outcome) => end(id, 'unknown', outcome),
		cancelled: (outcome) => end(id, 'cancelled', outcome),
		isListed: () => activities.some((entry) => entry.id === id),
	};
}

/** Asks the work to stop. It stays running until the work itself says how it ended. */
export function requestCancel(id: string): void {
	const onCancel = cancellers.get(id);
	if (!onCancel) {
		return;
	}
	try {
		onCancel();
	} catch (error) {
		console.error(error);
		return;
	}
	cancellers.delete(id);
	const activity = replace(id, { cancel: 'requested' });
	if (activity) {
		emit({ type: 'cancelRequested', activity });
	}
}

function tuck(which: (activity: Activity) => boolean): void {
	if (activities.some((activity) => !activity.tucked && which(activity))) {
		publish(activities.map((activity) => which(activity) ? { ...activity, tucked: true } : activity));
		persist();
	}
}

/** Puts it away in the bell, where it stays listed and counted. */
export function tuckActivity(id: string): void {
	tuck((activity) => activity.id === id);
}

/** For when the bell's list is open: whoever opened it has the results in front of them. */
export function tuckEndedActivities(): void {
	tuck(({ state }) => state !== 'running');
}

export function dismissActivity(id: string): void {
	const next = activities.filter((activity) => activity.id !== id || activity.state === 'running');
	if (next.length !== activities.length) {
		publish(next);
		persist();
	}
}

/** Unknown outcomes stay: each has to be read and dismissed on its own. */
export function clearEndedActivities(): void {
	publish(activities.filter(({ state }) => state === 'running' || state === 'unknown'));
	persist();
}

/**
 * For a sign-out, however it came about. Asks the work that offers a Cancel to stop too: its session has ended, and
 * nothing would show what it did next.
 */
export function forgetActivities(): void {
	const running = [...cancellers.values()];
	cancellers.clear();
	owner = undefined;
	publish([]);
	emit({ type: 'cleared' });
	undelivered = [];
	for (const onCancel of running) {
		guarded(onCancel);
	}
}

function isStoredActivity(value: unknown): value is Activity {
	const { id, title, state, label, detail, startedAt, page } = (value ?? {}) as Partial<Activity>;
	return typeof id === 'string' && typeof title === 'string' && typeof startedAt === 'number'
		&& typeof page === 'string' && page.startsWith('/') && STORED_STATES.has(state)
		&& [label, detail].every((text) => text === undefined || typeof text === 'string');
}

/**
 * Brings back what the last load of this tab stored. The loops that did the work died with that page, so whatever was
 * running has an unknown outcome, unless it only read. Another account's entries, left where a sign-out couldn't clear
 * them, are dropped.
 */
export function restoreActivities(currentOwner: string): void {
	if (owner === currentOwner) {
		return;
	}
	if (owner !== undefined) {
		// Another tab changed the account without a sign-out here.
		forgetActivities();
	}
	owner = currentOwner;
	let stored: Partial<StoredActivities> | undefined;
	try {
		stored = getSessionStorage<Partial<StoredActivities> | undefined, 'Activity'>('Activity', undefined);
	} catch (error) {
		console.debug('Could not read the stored activity list', error);
	}
	const entries = stored?.owner === currentOwner && Array.isArray(stored.entries)
		? stored.entries.filter(isStoredActivity)
		: [];
	const known = new Set(activities.map(({ id }) => id));
	const now = Date.now();
	const interrupted: Activity[] = [];
	const restored = entries.filter(({ id }) => !known.has(id)).map((entry): Activity => {
		const { id, startedAt, page } = entry;
		const title = clip(entry.title, MAX_TITLE) ?? '';
		if (entry.state === 'running') {
			const ended: Activity = entry.readOnly
				? { id, title, state: 'cancelled', label: STOPPED_LABEL, detail: STOPPED_DETAIL, startedAt, endedAt: now, page }
				: { id, title, state: 'unknown', detail: INTERRUPTED_DETAIL, startedAt, endedAt: now, page };
			interrupted.push(ended);
			return ended;
		}
		return {
			id,
			title,
			state: entry.state,
			label: clip(entry.label, MAX_TITLE),
			detail: clip(entry.detail, MAX_TEXT) ?? (entry.state === 'failed' ? REASON_NOT_KEPT_DETAIL : undefined),
			startedAt,
			endedAt: typeof entry.endedAt === 'number' ? entry.endedAt : now,
			page,
			tucked: entry.tucked ? true : undefined,
		};
	});
	if (stored) {
		publish(evictOldest([...activities, ...restored]));
		persist();
	}
	for (const activity of interrupted) {
		emit({ type: 'ended', activity });
	}
}

export function subscribeToActivities(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function getActivities(): readonly Activity[] {
	return activities;
}

/** Keeps its identity until a count changes, so progress doesn't re-render what shows only the counts. */
export function getActivitySummary(): ActivitySummary {
	return summary;
}

/** For announcements. Events from before anyone listened are delivered on subscribing. */
export function subscribeToActivityEvents(listener: (event: ActivityEvent) => void): () => void {
	eventListeners.add(listener);
	const waiting = undelivered;
	undelivered = [];
	for (const event of waiting) {
		guarded(() => listener(event));
	}
	return () => eventListeners.delete(listener);
}
