import { buildReadLogBody, ReadLogItem } from '@/integrations/api/instance/status/getReadLog';
import { describe, expect, it } from 'vitest';
import { logKey, mergeReadLogs } from './hooks/mergeReadLogs';
import {
	applicationFilters,
	DEFAULT_LOG_FILTERS,
	localDateTime,
	logFingerprint,
	logMatchesTarget,
	parseLogTarget,
	surroundingFilters,
	validateLogSearch,
	validDateRange,
	withTimeRange,
} from './logView';
import { buildLogLink } from './test/logLinks';

const log: ReadLogItem = {
	level: 'error',
	timestamp: '2026-11-19T21:45:00.123Z',
	node: 'node-a',
	thread: 'http/2',
	tags: [],
	message: 'secret token: abc',
};

describe('logs view contracts', () => {
	it('relative time is open-ended for live logs and Latest clears both bounds', () => {
		const result = withTimeRange({ ...DEFAULT_LOG_FILTERS, until: log.timestamp }, '15');
		expect(result).toMatchObject({ relative_minutes: '15', from: '', until: '' });
		expect(withTimeRange(result, 'latest')).toMatchObject({ relative_minutes: undefined, from: '', until: '' });
		expect(withTimeRange(result, 'custom').relative_minutes).toBeUndefined();
	});
	it('validates absolute bounds and preserves milliseconds through local datetime inputs', () => {
		expect(validDateRange('bad', '')).toBe(false);
		expect(validDateRange('2026-11-20', '2026-11-19')).toBe(false);
		expect(validDateRange('', '')).toBe(true);
		expect(Date.parse(localDateTime(new Date(log.timestamp)))).toBe(Date.parse(log.timestamp));
	});
	it('surrounding logs relax severity and text, preserve file, and bound the response', () => {
		const result = surroundingFilters({
			...DEFAULT_LOG_FILTERS,
			filter: 'secret',
			level: 'error',
			relative_minutes: '15',
			log_name: 'system.log',
		}, log.timestamp);
		expect(result).toMatchObject({
			filter: '',
			level: 'undefined',
			limit: '1000',
			log_name: 'system.log',
			relative_minutes: undefined,
		});
		expect(Date.parse(result.from!)).toBe(Date.parse(log.timestamp) - 30000);
		expect(Date.parse(result.until!)).toBe(Date.parse(log.timestamp) + 30000);
	});
	it('copies a hash-route link without message or search text, then matches the same entry', () => {
		const href = buildLogLink('https://studio.example/#/org/clu/logs?filter=private', log, 'system.log');
		expect(href).not.toContain('secret');
		expect(href).not.toContain('private');
		const target = parseLogTarget(new URLSearchParams(new URL(href).hash.split('?')[1]).get('log'))!;
		expect(target).toStrictEqual({
			timestamp: log.timestamp,
			node: 'node-a',
			thread: 'http/2',
			fingerprint: '1243htu',
			source: 'system.log',
		});
		expect(validateLogSearch({ log: target })).toEqual({ log: target });
		expect(validateLogSearch({ log: JSON.stringify(target) })).toEqual({ log: target });
		expect(logMatchesTarget(log, target)).toBe(true);
		expect(logMatchesTarget({ ...log, message: 'different' }, target)).toBe(false);
	});
	it('still opens bookmarks built with the fingerprint DESIGN.md documents', () => {
		const built: [ReadLogItem['level'], string, string][] = [
			['error', 'secret token: abc', '1243htu'],
			['error', 'Error: request failed\n    at handler (api.ts:83:12)', '1f8qa9i'],
			['error', 'Server clock ahead', '1rdd1kz'],
			// UTF-16 code units: hashing code points gives alho8k, UTF-8 bytes 1ecvc98.
			['warn', 'café \u{1F680}', 'o53jff'],
		];
		for (const [level, message, fingerprint] of built) {
			const entry = { ...log, level, message };
			expect(logFingerprint(entry)).toBe(fingerprint);
			const bookmark = { timestamp: log.timestamp, node: 'node-a', thread: 'http/2', fingerprint, source: 'hdb.log' };
			expect(logMatchesTarget(entry, parseLogTarget(JSON.stringify(bookmark))!)).toBe(true);
		}
	});
	it('ignores malformed, overlong, and out-of-range link targets', () => {
		for (
			const value of [
				'{',
				'x'.repeat(3000),
				...['-271821-04-20T00:01:00.000Z', '+275760-09-12T23:59:00.000Z'].map(timestamp =>
					JSON.stringify({ timestamp, node: '', thread: '', fingerprint: 'a', source: 'hdb.log' })
				),
				JSON.stringify({ timestamp: 'bad' }),
				JSON.stringify({
					timestamp: '+275760-09-13T00:00:00.000Z',
					node: '',
					thread: '',
					fingerprint: 'a',
					source: 'hdb.log',
				}),
			]
		) {
			expect(parseLogTarget(value)).toBeUndefined();
			expect(validateLogSearch({ log: value })).toEqual({});
		}
	});
	it('accepts only the bookmark fields, sizes, files and time range DESIGN.md documents', () => {
		const valid = { timestamp: '2026-11-19T21:45:00.123Z', node: '', thread: '', fingerprint: 'a', source: 'hdb.log' };
		expect(parseLogTarget({ ...valid, message: 'secret token: abc', filter: 'private' })).toStrictEqual(valid);
		expect(validateLogSearch({ log: valid, filter: 'private', from: valid.timestamp })).toStrictEqual({ log: valid });
		// Whitespace inside the JSON keeps it valid, so only the length decides these two.
		const padded = (length: number) => JSON.stringify(valid).slice(0, -1).padEnd(length - 1) + '}';
		expect(parseLogTarget(padded(2048))).toStrictEqual(valid);
		expect(parseLogTarget(padded(2049))).toBeUndefined();
		const longTimestamp = (length: number) => '2026-11-19T21:45:00.123'.padEnd(length - 1, '0') + 'Z';
		expect(Date.parse(longTimestamp(65))).toBe(Date.parse(valid.timestamp));
		for (
			const accepted of [
				{ ...valid, timestamp: longTimestamp(64) },
				{ ...valid, timestamp: '1970-01-01T00:00:30.000Z' },
				{ ...valid, timestamp: '9998-12-30T23:59:59.999Z' },
				{ ...valid, node: 'n'.repeat(512), thread: 't'.repeat(256), fingerprint: 'f'.repeat(32), source: 'system.log' },
			]
		) {
			expect(validateLogSearch({ log: JSON.stringify(accepted) })).toStrictEqual({ log: accepted });
		}
		for (
			const value of [
				{ ...valid, source: 'audit.log' },
				{ ...valid, source: '../hdb.log' },
				{ ...valid, timestamp: '1970-01-01T00:00:29.999Z' },
				{ ...valid, timestamp: '9998-12-31T00:00:00.000Z' },
				{ ...valid, timestamp: '1763588700123' },
				{ ...valid, timestamp: '2026-11-19 21:45:00.123Z' },
				{ ...valid, timestamp: '2026-11-19T25:61:00.000Z' },
				{ ...valid, timestamp: longTimestamp(65) },
				...(['timestamp', 'node', 'thread', 'fingerprint', 'source'] as const).map(key => ({
					...valid,
					[key]: undefined,
				})),
				{ ...valid, node: 'n'.repeat(513) },
				{ ...valid, thread: 't'.repeat(257) },
				{ ...valid, fingerprint: 'f'.repeat(33) },
				{ ...valid, node: 1 },
				[valid],
				42,
			]
		) {
			expect(parseLogTarget(value)).toBeUndefined();
			expect(validateLogSearch({ log: value })).toEqual({});
		}
	});
	it('takes the name of any application Studio has a page of, alone or beside a bookmark, and nothing else', () => {
		const log = { timestamp: '2026-11-19T21:45:00.123Z', node: '', thread: '', fingerprint: 'a', source: 'hdb.log' };
		for (const application of ['shop-admin', 'shop_admin.v2', '@shop/admin', 'a'.repeat(128)]) {
			expect(validateLogSearch({ application })).toStrictEqual({ application });
			expect(validateLogSearch({ application, log })).toStrictEqual({ application, log });
		}
		for (const application of ['', 'a'.repeat(129), 'shop admin', 'shop"admin', 'Bearer: x', 42, null, ['shop'], {}]) {
			expect(validateLogSearch({ application })).toStrictEqual({});
		}
	});
	it("reads far enough back for an application's lines on an instance that logs a lot", () => {
		expect(applicationFilters('shop-admin')).toMatchObject({
			filter: 'shop-admin',
			limit: '1000',
			log_name: 'hdb.log',
			level: 'undefined',
			from: '',
			until: '',
		});
		// With a start or an end, Harper reads from the beginning of the file instead of its newest part.
		expect(buildReadLogBody(applicationFilters('shop-admin'), true)).toMatchObject({
			from: undefined,
			until: undefined,
			order: 'desc',
		});
	});
	it('uses unambiguous shared row identity and the same duplicate rule before and after streaming', () => {
		const a = { ...log, node: 'a|b', thread: 'c' };
		const b = { ...log, node: 'a', thread: 'b|c' };
		expect(logKey(a)).not.toBe(logKey(b));
		expect(logKey({ ...log })).toBe(logKey(log));
		expect(mergeReadLogs([log, { ...log }], [], 100)).toEqual([log, log]);
		expect(new Set(mergeReadLogs([log, { ...log }], [{ ...log }], 100).map(logKey)).size).toBe(2);
	});
});

it('keeps compact stable identities while callers retain old record objects', () => {
	mergeReadLogs([], [], 100);
	let reads = 0;
	const original = {
		...log,
		get message() {
			reads++;
			return 'same message';
		},
	};
	const first = logKey(original);
	expect(logKey(original)).toBe(first);
	expect(reads).toBe(1);
	const retained: ReadLogItem[] = [];
	for (let index = 0; index < 30001; index++) {
		const next = { ...log, message: String(index) };
		retained.push(next);
		logKey(next);
	}
	expect(logKey(original)).toBe(first);
	expect(reads).toBe(1);
	expect(first.length).toBeLessThan(40);
	expect(retained).toHaveLength(30001);
});

it('preserves the requested context window across midnight and server clock skew', () => {
	const timestamp = new Date(Date.now() + 120000).toISOString();
	const filters = surroundingFilters(DEFAULT_LOG_FILTERS, timestamp);
	expect(Date.parse(filters.from!)).toBe(Date.parse(timestamp) - 30000);
	expect(Date.parse(filters.until!)).toBe(Date.parse(timestamp) + 30000);
});
