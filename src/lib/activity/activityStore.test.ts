/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActivityEvent } from './activityStore';

let store: typeof import('./activityStore');

/** A page load: memory starts empty, and what sessionStorage holds stays. */
async function load() {
	vi.resetModules();
	store = await import('./activityStore');
}

async function reload(owner = 'user-1') {
	await load();
	store.restoreActivities(owner);
}

function only() {
	expect(store.getActivities()).toHaveLength(1);
	return store.getActivities()[0];
}

function stored() {
	return sessionStorage.getItem('Activity');
}

beforeEach(async () => {
	sessionStorage.clear();
	window.location.hash = '#/org/clu/config';
	await reload();
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe('an activity', () => {
	it('lists the newest first, with the page it was started from', () => {
		window.location.hash = '#/org/clu/databases/dev/Dog/?filter=private';
		store.startActivity({ title: 'Exporting dev.Dog as CSV' });
		store.startActivity({ title: 'Restarting Production' });

		expect(store.getActivities().map(({ title }) => title)).toEqual([
			'Restarting Production',
			'Exporting dev.Dog as CSV',
		]);
		expect(store.getActivities()[1]).toMatchObject({ state: 'running', page: '/org/clu/databases/dev/Dog' });
	});

	it('ends once: whatever is reported afterwards changes nothing', () => {
		const activity = store.startActivity({ title: 'Restarting Production' });
		activity.succeed({ detail: '3 instances restarted.' });
		activity.fail({ detail: 'Failed.' });
		activity.unknown();
		activity.update({ detail: 'Restarting instance 1 of 3.' });

		expect(only()).toMatchObject({ state: 'succeeded', detail: '3 instances restarted.' });
	});

	it('drops its progress and its Cancel when it ends', () => {
		const activity = store.startActivity({ title: 'Restarting Production', onCancel: () => {} });
		activity.update({ progress: { done: 1, total: 3 } });
		expect(only()).toMatchObject({ cancel: 'offered', progress: { done: 1, total: 3 } });

		activity.fail();

		expect(only().cancel).toBeUndefined();
		expect(only().progress).toBeUndefined();
	});

	it('never throws into the work that reports on it', () => {
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		vi.spyOn(console, 'debug').mockImplementation(() => undefined);
		vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
			throw new DOMException('full', 'QuotaExceededError');
		});
		store.subscribeToActivities(() => {
			throw new Error('broken listener');
		});
		store.subscribeToActivityEvents(() => {
			throw new Error('broken announcer');
		});
		const seen = vi.fn();
		store.subscribeToActivities(seen);

		const activity = store.startActivity({
			title: 'Restarting Production',
			onCancel: () => {
				throw new Error('broken cancel');
			},
		});
		store.requestCancel(only().id);
		activity.succeed();

		expect(only().state).toBe('succeeded');
		expect(seen).toHaveBeenCalled();
	});

	it('cuts text that is too long to list', () => {
		store.startActivity({ title: 'T'.repeat(5_000) }).fail({ serverMessage: 'x'.repeat(100_000) });

		expect(only().title).toHaveLength(200);
		expect(only().serverMessage).toHaveLength(1_000);
	});
});

describe('Cancel', () => {
	it('asks the work once, and leaves it running until it says how it ended', () => {
		const onCancel = vi.fn();
		const activity = store.startActivity({ title: 'Restarting Production', onCancel });

		store.requestCancel(only().id);
		store.requestCancel(only().id);

		expect(onCancel).toHaveBeenCalledTimes(1);
		expect(only()).toMatchObject({ state: 'running', cancel: 'requested' });
		activity.cancelled({ detail: '1 of 3 instances restarted.' });
		expect(only().state).toBe('cancelled');
	});

	it('can be asked again when asking the work to stop went wrong', () => {
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		const onCancel = vi.fn().mockImplementationOnce(() => {
			throw new Error('broken cancel');
		});
		store.startActivity({ title: 'Restarting Production', onCancel });

		store.requestCancel(only().id);
		expect(only().cancel).toBe('offered');

		store.requestCancel(only().id);
		expect(onCancel).toHaveBeenCalledTimes(2);
		expect(only().cancel).toBe('requested');
	});

	it('keeps the outcome of work that ends inside its own Cancel', () => {
		const activity = store.startActivity({ title: 'Restarting Production', onCancel: () => activity.cancelled() });

		store.requestCancel(only().id);

		expect(only().state).toBe('cancelled');
		expect(only().cancel).toBeUndefined();
	});
});

describe('dismissing', () => {
	it('keeps work that is still running', () => {
		store.startActivity({ title: 'Restarting Production' });
		store.dismissActivity(only().id);
		expect(only().state).toBe('running');
	});

	it('clears every result at once except the unknown ones', () => {
		store.startActivity({ title: 'running' });
		store.startActivity({ title: 'unknown' }).unknown();
		store.startActivity({ title: 'failed' }).fail();
		store.startActivity({ title: 'cancelled' }).cancelled();
		store.startActivity({ title: 'succeeded' }).succeed();

		store.clearEndedActivities();

		expect(store.getActivities().map(({ title }) => title)).toEqual(['unknown', 'running']);
		store.dismissActivity(store.getActivities()[0].id);
		expect(only().title).toBe('running');
	});
});

describe('the limit on results kept', () => {
	it('drops successes before failures, the oldest first, and never an unknown outcome', () => {
		vi.useFakeTimers();
		const end = (title: string, state: 'succeed' | 'fail' | 'unknown') => {
			vi.advanceTimersByTime(1);
			store.startActivity({ title })[state]();
		};
		end('unknown', 'unknown');
		end('failed', 'fail');
		for (let i = 0; i < store.MAX_ENDED; i++) {
			end(`succeeded ${i}`, 'succeed');
		}
		let titles = store.getActivities().map(({ title }) => title);
		expect(titles).toHaveLength(store.MAX_ENDED + 1);
		expect(titles).toContain('unknown');
		expect(titles).toContain('failed');
		expect(titles).not.toContain('succeeded 0');

		for (let i = 0; i < store.MAX_ENDED; i++) {
			end(`later failure ${i}`, 'fail');
		}
		titles = store.getActivities().map(({ title }) => title);
		expect(titles).toHaveLength(store.MAX_ENDED + 1);
		expect(titles).toContain('unknown');
		expect(titles).not.toContain('failed');
	});

	it('never drops work that is still running', () => {
		store.startActivity({ title: 'running' });
		for (let i = 0; i <= store.MAX_ENDED; i++) {
			store.startActivity({ title: `failed ${i}` }).fail();
		}
		expect(store.getActivities().at(-1)?.title).toBe('running');
	});
});

describe('the summary', () => {
	it('counts running work, and failures and unknown outcomes until they are dismissed', () => {
		store.startActivity({ title: 'running' });
		store.startActivity({ title: 'failed' }).fail();
		store.startActivity({ title: 'unknown' }).unknown();
		store.startActivity({ title: 'succeeded' }).succeed();
		expect(store.getActivitySummary()).toEqual({ running: 1, needsAttention: 2 });

		store.clearEndedActivities();
		expect(store.getActivitySummary()).toEqual({ running: 1, needsAttention: 1 });
	});

	it('does not change, or write to storage, however much progress is reported', () => {
		const activity = store.startActivity({ title: 'Importing into dev.Dog' });
		const summary = store.getActivitySummary();
		const setItem = vi.spyOn(Storage.prototype, 'setItem');

		for (let i = 0; i < 1_000; i++) {
			activity.update({ detail: `Running · ${i}s`, progress: { done: i, total: 1_000 }, quiet: true });
		}

		expect(setItem).not.toHaveBeenCalled();
		expect(store.getActivitySummary()).toBe(summary);
	});

	it('tells no one of an update that changes nothing', () => {
		const activity = store.startActivity({ title: 'Importing into dev.Dog' });
		activity.update({ detail: 'Running', progress: { done: 1, total: 2 } });
		const listener = vi.fn();
		store.subscribeToActivities(listener);

		activity.update({ detail: 'Running', progress: { done: 1, total: 2 } });

		expect(listener).not.toHaveBeenCalled();
	});
});

describe('events for screen readers', () => {
	it('tells of a new step, but not of quiet or progress-only updates', () => {
		const events: ActivityEvent[] = [];
		store.subscribeToActivityEvents((event) => events.push(event));

		const activity = store.startActivity({ title: 'Importing into dev.Dog' });
		activity.update({ detail: 'Queued' });
		activity.update({ detail: 'Queued · 2s', quiet: true });
		activity.update({ progress: { done: 1, total: 2 } });
		activity.succeed();

		expect(events.map(({ type }) => type)).toEqual(['started', 'progressed', 'ended']);
	});
});

describe('after a reload', () => {
	it('says work that was running has an unknown outcome, once', async () => {
		store.startActivity({ title: 'Restarting Production' }).update({ detail: 'Restarting instance 2 of 3.' });
		const { startedAt } = only();

		await reload();

		expect(only()).toMatchObject({
			title: 'Restarting Production',
			state: 'unknown',
			detail: store.INTERRUPTED_DETAIL,
			startedAt,
			page: '/org/clu/config',
		});
		const events: ActivityEvent[] = [];
		store.subscribeToActivityEvents((event) => events.push(event));
		expect(events).toEqual([{ type: 'ended', activity: only() }]);

		await reload();
		expect(only().state).toBe('unknown');
		store.subscribeToActivityEvents((event) => events.push(event));
		expect(events).toHaveLength(1);
	});

	it('keeps every outcome for whoever announces them later, but only the latest steps', async () => {
		for (let i = 0; i < 15; i++) {
			store.startActivity({ title: `work ${i}` });
		}
		await reload();
		const { update } = store.startActivity({ title: 'new' });
		for (let i = 0; i < 15; i++) {
			update({ detail: `Step ${i}` });
		}
		const events: ActivityEvent[] = [];
		store.subscribeToActivityEvents((event) => events.push(event));
		expect(events.filter(({ type }) => type === 'ended')).toHaveLength(15);
		expect(events).toHaveLength(25);
	});

	it('says work that only reads stopped, since there is nothing to check', async () => {
		store.startActivity({ title: 'Exporting dev.Dog as CSV', readOnly: true });

		await reload();

		expect(only()).toMatchObject({ state: 'cancelled', label: 'Stopped', detail: store.STOPPED_DETAIL });
		await reload();
		expect(store.getActivities()).toEqual([]);
	});

	it.each(['succeed', 'cancelled'] as const)('leaves nothing behind of work that ended with %s', async (end) => {
		store.startActivity({ title: 'Restarting Production' })[end]();
		expect(stored()).toBeNull();
		await reload();
		expect(store.getActivities()).toEqual([]);
	});

	it('keeps failures and unknown outcomes until they are dismissed, without what the server said', async () => {
		store.startActivity({ title: 'Importing into dev.Dog' }).fail({ serverMessage: 'secret-from-a-server' });
		store.startActivity({ title: 'Restarting Production' }).unknown({ label: 'Not back yet', detail: 'Check it.' });
		expect(stored()).not.toContain('secret-from-a-server');

		await reload();

		expect(store.getActivities()).toEqual([
			expect.objectContaining({ state: 'unknown', label: 'Not back yet', detail: 'Check it.' }),
			expect.objectContaining({
				state: 'failed',
				title: 'Importing into dev.Dog',
				detail: store.REASON_NOT_KEPT_DETAIL,
			}),
		]);
		store.getActivities().forEach(({ id }) => store.dismissActivity(id));
		expect(stored()).toBeNull();
	});

	it("drops another account's entries", async () => {
		store.startActivity({ title: 'Restarting Production' }).fail();

		await reload('user-2');

		expect(store.getActivities()).toEqual([]);
		expect(stored()).toBeNull();
	});

	it('keeps what was started before the account was known', async () => {
		store.startActivity({ title: 'before' }).fail();
		await load();
		store.startActivity({ title: 'after' });

		store.restoreActivities('user-1');

		expect(store.getActivities()[0].title).toBe('after');
	});

	it.each([
		['not JSON', '{'],
		['not a record', '"text"'],
		['no list', '{"owner":"user-1","entries":{"length":1}}'],
		[
			'entries of the wrong shape',
			JSON.stringify({
				owner: 'user-1',
				entries: [
					null,
					{ id: 'a' },
					{ id: 'b', title: 'x', state: 'succeeded', startedAt: 1, page: '/' },
					{ id: 'c', title: 'x', state: 'failed', startedAt: 1, page: 'https://elsewhere.example' },
					{ id: 'd', title: 'x', state: 'failed', startedAt: 1, page: '/', detail: { html: 1 } },
				],
			}),
		],
	])('ignores stored text that is %s', async (_, text) => {
		sessionStorage.setItem('Activity', text);
		await reload();
		expect(store.getActivities()).toEqual([]);
	});

	it('works in memory when storage cannot be read', async () => {
		vi.spyOn(console, 'debug').mockImplementation(() => undefined);
		vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
			throw new DOMException('denied', 'SecurityError');
		});
		await reload();
		store.startActivity({ title: 'Restarting Production' });
		expect(only().state).toBe('running');
	});
});

describe('signing out', () => {
	it('empties the list, asks running work to stop, and ignores what that work reports next', () => {
		const events: string[] = [];
		store.subscribeToActivityEvents(({ type }) => events.push(type));
		const onCancel = vi.fn();
		const running = store.startActivity({ title: 'Restarting Production', onCancel });
		store.startActivity({ title: 'Importing into dev.Dog' }).fail();
		events.length = 0;

		store.forgetActivities();
		running.update({ detail: 'Restarting instance 2 of 3.' });
		running.fail();

		expect(onCancel).toHaveBeenCalledTimes(1);
		expect(store.getActivities()).toEqual([]);
		expect(store.getActivitySummary()).toEqual({ running: 0, needsAttention: 0 });
		expect(events).toEqual(['cleared']);
	});

	it('empties the list when the account changes with no sign-out in this tab', () => {
		const onCancel = vi.fn();
		store.startActivity({ title: 'Restarting Production', onCancel });

		store.restoreActivities('user-2');

		expect(store.getActivities()).toEqual([]);
		expect(stored()).toBeNull();
		expect(onCancel).toHaveBeenCalledTimes(1);
	});

	it('announces nothing to the next account that was waiting for this one', () => {
		store.startActivity({ title: 'Restarting Production' }).fail();
		store.forgetActivities();
		const listener = vi.fn();
		store.subscribeToActivityEvents(listener);
		expect(listener).not.toHaveBeenCalled();
	});
});
