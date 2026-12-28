import { ReadLogItem } from '@/integrations/api/instance/status/getReadLog';
import { describe, expect, it } from 'vitest';
import { INITIAL_STREAM_STATE, streamReducer } from './streamReducer';

function entry(message: string, timestamp: string): ReadLogItem {
	return { level: 'info', timestamp, thread: 'main/0', tags: [], node: '', message };
}

describe('streamReducer', () => {
	it('drops the entries once a read supersedes a tail that ended, and leaves a running one alone', () => {
		const running = streamReducer(INITIAL_STREAM_STATE, {
			kind: 'append',
			entries: [entry('a', '2026-07-08T00:00:01.000Z')],
			cap: 10,
		});
		const past = [entry('c', '2026-07-08T00:00:03.000Z'), entry('b', '2026-07-08T00:00:02.000Z')];
		expect(streamReducer(running, { kind: 'superseded', read: past })).toBe(running);
		const ended = streamReducer(running, { kind: 'fellBack' });
		expect(streamReducer(ended, { kind: 'superseded', read: past })).toEqual({ entries: [], fellBack: true });
		expect(streamReducer(ended, { kind: 'superseded', read: [] })).toEqual({ entries: [], fellBack: true });
	});

	it('keeps the entries while a read still reaches back to them', () => {
		const at = (second: number, message = String(second)) => entry(message, `2026-07-08T00:00:0${second}.000Z`);
		const ended = { entries: [at(1), at(2), at(3, 'burst 1'), at(3, 'burst 2')], fellBack: true };
		const read = (...entries: ReadLogItem[]) => streamReducer(ended, { kind: 'superseded', read: entries });
		expect(read(at(4), at(3, 'burst 2'), at(3, 'burst 1'))).toBe(ended);
		expect(read(at(3, 'burst 1'), at(2))).toBe(ended);
		expect(read(at(3, 'burst 1'))).toBe(ended);
		expect(read(at(2), at(1))).toBe(ended);
	});

	it('append accumulates entries under the cap', () => {
		const a = entry('a', '2026-07-08T00:00:01.000Z');
		const b = entry('b', '2026-07-08T00:00:02.000Z');
		const state = streamReducer(INITIAL_STREAM_STATE, { kind: 'append', entries: [a, b], cap: 10 });
		expect(state.entries).toEqual([a, b]);
	});

	it('append evicts the oldest by timestamp when over the cap', () => {
		const old = entry('old', '2026-07-08T00:00:01.000Z');
		const mid = entry('mid', '2026-07-08T00:00:02.000Z');
		const recent = entry('recent', '2026-07-08T00:00:03.000Z');
		const state = streamReducer(INITIAL_STREAM_STATE, { kind: 'append', entries: [old, mid, recent], cap: 2 });
		expect(state.entries.map((e) => e.message)).toEqual(['recent', 'mid']);
	});

	it('retry clears the fall-back flag but keeps the streamed entries (Live re-enable)', () => {
		const a = entry('a', '2026-07-08T00:00:01.000Z');
		const fellBack = { entries: [a], fellBack: true };
		const state = streamReducer(fellBack, { kind: 'retry' });
		expect(state.fellBack).toBe(false);
		expect(state.entries).toEqual([a]); // not discarded
	});

	it('retry is a no-op when not fallen back', () => {
		const a = entry('a', '2026-07-08T00:00:01.000Z');
		const base = { entries: [a], fellBack: false };
		expect(streamReducer(base, { kind: 'retry' })).toBe(base);
	});

	it('reset clears entries and the fall-back flag (new filter/entity context)', () => {
		const a = entry('a', '2026-07-08T00:00:01.000Z');
		const state = streamReducer({ entries: [a], fellBack: true }, { kind: 'reset' });
		expect(state).toEqual({ entries: [], fellBack: false });
	});
});
