import { describe, expect, it } from 'vitest';
import {
	BUCKET_SIZES,
	DEFAULT_PRESET_ID,
	DEFAULT_REFRESH_MS,
	formatBucketLabel,
	getPreset,
	PANEL_POINT_TARGET,
	REFRESH_OPTIONS,
	renderBucketMs,
	RESOLUTION_POINT_LIMITS,
	resolveBucketMs,
	targetBucketMs,
	TIME_PRESETS,
	type TimePresetId,
} from './timePresets';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

describe('timePresets', () => {
	it('exposes all five preset ids in stable order', () => {
		expect(TIME_PRESETS.map((p) => p.id)).toEqual(['1h', '6h', '24h', '7d', '30d']);
	});

	it('every preset has a positive duration and a positive bucket size', () => {
		for (const p of TIME_PRESETS) {
			expect(p.durationMs).toBeGreaterThan(0);
			expect(p.bucketMs).toBeGreaterThan(0);
		}
	});

	it('bucket is never larger than the window — every preset can produce ≥ 2 buckets', () => {
		for (const p of TIME_PRESETS) {
			expect(p.durationMs / p.bucketMs).toBeGreaterThanOrEqual(2);
		}
	});

	it('bucket monotonically grows (or stays equal) as the window widens', () => {
		// Densification: a longer window must not return more buckets than a
		// shorter one — that's the whole point of the bucket-by-window clamp.
		for (let i = 1; i < TIME_PRESETS.length; i++) {
			const prev = TIME_PRESETS[i - 1];
			const cur = TIME_PRESETS[i];
			expect(cur.bucketMs).toBeGreaterThanOrEqual(prev.bucketMs);
		}
	});

	it('caps the worst-case bucket count to keep payloads tractable', () => {
		// 30d × 1h = 720 buckets; 7d × 15m = 672; 24h × 5m = 288. None should
		// exceed ~1500 buckets — the SRE review's payload-blow-up mitigation.
		for (const p of TIME_PRESETS) {
			expect(p.durationMs / p.bucketMs).toBeLessThanOrEqual(1500);
		}
	});

	it('every preset lands a panel chart inside the point target', () => {
		// Above PANEL_POINT_TARGET.max the line is denser than the panel has
		// pixels — payload and render cost for nothing.
		for (const p of TIME_PRESETS) {
			const points = p.durationMs / p.bucketMs;
			expect(points, `${p.id} points`).toBeLessThanOrEqual(PANEL_POINT_TARGET.max);
			// 1h is the documented exception: Harper's own aggregate period is
			// 60 s, so there is no finer data to ask for and it undershoots.
			if (p.id !== '1h') {
				expect(points, `${p.id} points`).toBeGreaterThanOrEqual(PANEL_POINT_TARGET.min);
			}
		}
	});

	it('offers these resolutions per range, finest first', () => {
		// Locked as a table so a change to BUCKET_SIZES or the point limits shows
		// up here as the choices an operator actually sees.
		const offered = Object.fromEntries(TIME_PRESETS.map((p) => [p.id, p.resolutions]));
		expect(offered).toEqual({
			'1h': [MIN, 2 * MIN],
			'6h': [MIN, 2 * MIN, 5 * MIN, 10 * MIN, 15 * MIN],
			'24h': [2 * MIN, 5 * MIN, 10 * MIN, 15 * MIN, 30 * MIN, HOUR],
			'7d': [15 * MIN, 30 * MIN, HOUR, 2 * HOUR, 4 * HOUR, 6 * HOUR],
			'30d': [HOUR, 2 * HOUR, 4 * HOUR, 6 * HOUR, 12 * HOUR, DAY],
		});
	});

	it('every resolution draws within the point limits and the default is one of them', () => {
		for (const p of TIME_PRESETS) {
			expect(p.resolutions, p.id).toContain(p.bucketMs);
			for (const ms of p.resolutions) {
				const points = p.durationMs / ms;
				expect(points, `${p.id} by ${ms}`).toBeGreaterThanOrEqual(RESOLUTION_POINT_LIMITS.min);
				expect(points, `${p.id} by ${ms}`).toBeLessThanOrEqual(RESOLUTION_POINT_LIMITS.max);
			}
		}
	});

	it('every bucket size is whole minutes and divides a day, so epoch buckets nest', () => {
		// Harper aligns buckets to the epoch; a size that divides a day keeps
		// every size's boundaries on the same grid, and nothing finer than its
		// 60 s aggregate period exists to fetch.
		for (const ms of BUCKET_SIZES) {
			expect(ms % MIN, String(ms)).toBe(0);
			expect(DAY % ms, String(ms)).toBe(0);
		}
	});

	it('resolveBucketMs keeps an offered pick and falls back to the default otherwise', () => {
		expect(resolveBucketMs('7d', 15 * MIN)).toBe(15 * MIN);
		expect(resolveBucketMs('7d', 0)).toBe(HOUR);
		expect(resolveBucketMs('7d', undefined)).toBe(HOUR);
		// 1 minute is a 1h choice, not a 7d one (10 080 points).
		expect(resolveBucketMs('7d', MIN)).toBe(HOUR);
	});

	it("renderBucketMs prefers the window's own bucket over the default for its length", () => {
		const w = { startTime: 0, endTime: 7 * DAY };
		expect(renderBucketMs(w)).toBe(HOUR);
		expect(renderBucketMs({ ...w, bucketMs: 15 * MIN })).toBe(15 * MIN);
		expect(renderBucketMs({ ...w, bucketMs: 0 })).toBe(HOUR);
		expect(renderBucketMs({ ...w, bucketMs: Number.NaN })).toBe(HOUR);
	});

	it('targetBucketMs agrees with the table it is derived from', () => {
		// The render lattice (targetBucketMs, looked up by duration) and the
		// server hint / StorageTab trend grid (preset.bucketMs, looked up by id)
		// must be the same number for a preset-sized window, or the Storage tab's
		// trend timestamps stop landing on the metric panels' and syncMethod
		// "value" crosshair sync silently breaks (#1514).
		for (const p of TIME_PRESETS) {
			expect(targetBucketMs(p.durationMs), p.id).toBe(p.bucketMs);
		}
	});

	it('targetBucketMs is monotonic in the window width', () => {
		let prev = 0;
		for (const p of TIME_PRESETS) {
			const cur = targetBucketMs(p.durationMs);
			expect(cur).toBeGreaterThanOrEqual(prev);
			prev = cur;
		}
	});

	it('getPreset returns the matching preset by id', () => {
		for (const id of ['1h', '6h', '24h', '7d', '30d'] as TimePresetId[]) {
			expect(getPreset(id).id).toBe(id);
		}
	});

	it('getPreset throws on an unknown id', () => {
		expect(() => getPreset('nope' as TimePresetId)).toThrow(/unknown preset/i);
	});

	it('exposes a sane default preset that exists in TIME_PRESETS', () => {
		expect(TIME_PRESETS.some((p) => p.id === DEFAULT_PRESET_ID)).toBe(true);
	});

	it('refresh options include Off and at least one positive cadence', () => {
		expect(REFRESH_OPTIONS.some((o) => o.value === 0)).toBe(true);
		expect(REFRESH_OPTIONS.some((o) => o.value > 0)).toBe(true);
	});

	it('default refresh is one of the offered options', () => {
		expect(REFRESH_OPTIONS.some((o) => o.value === DEFAULT_REFRESH_MS)).toBe(true);
	});

	it('default refresh is at least 30s — the SRE review pushed back on a 15s default', () => {
		expect(DEFAULT_REFRESH_MS).toBeGreaterThanOrEqual(30_000);
	});
});

describe('formatBucketLabel', () => {
	it('formats minutes and hours, singular vs plural', () => {
		expect(formatBucketLabel(60_000)).toBe('1 minute');
		expect(formatBucketLabel(2 * 60_000)).toBe('2 minutes');
		expect(formatBucketLabel(10 * 60_000)).toBe('10 minutes');
		expect(formatBucketLabel(60 * 60_000)).toBe('1 hour');
		expect(formatBucketLabel(4 * 60 * 60_000)).toBe('4 hours');
		expect(formatBucketLabel(DAY)).toBe('1 day');
	});

	it('renders every bucket size as a clean minute/hour/day phrase', () => {
		// No choice should surface a raw-ms fallback in the picker.
		for (const ms of BUCKET_SIZES) {
			expect(formatBucketLabel(ms), String(ms)).toMatch(/^\d+ (minute|hour|day)s?$/);
		}
	});

	it('falls back to seconds / ms only for odd values', () => {
		expect(formatBucketLabel(30_000)).toBe('30 seconds');
		expect(formatBucketLabel(1500)).toBe('1500 ms');
	});
});

describe('preset-derived time range math', () => {
	function rangeFor(presetId: TimePresetId, now: number): { startTime: number; endTime: number } {
		const p = getPreset(presetId);
		return { startTime: now - p.durationMs, endTime: now };
	}

	it('window length equals the preset duration', () => {
		const now = 1_700_000_000_000;
		for (const p of TIME_PRESETS) {
			const r = rangeFor(p.id, now);
			expect(r.endTime - r.startTime).toBe(p.durationMs);
		}
	});

	it('endTime sits at "now" so the most recent buckets are always included', () => {
		const now = 1_700_000_000_000;
		expect(rangeFor('1h', now).endTime).toBe(now);
		expect(rangeFor('30d', now).endTime).toBe(now);
	});
});
