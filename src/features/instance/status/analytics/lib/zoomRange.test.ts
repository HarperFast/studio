import { describe, expect, it } from 'vitest';
import { MIN_ZOOM_MS, zoomRange } from './zoomRange';

const MINUTE = 60_000;
const NOON = Date.UTC(2026, 11, 22, 12);
const at = (minutes: number) => NOON + minutes * MINUTE;
const domain = [at(0), at(180)] as const;

describe('zoomRange', () => {
	it('holds everything dragged over, on whole minutes', () => {
		expect(zoomRange(at(30.4), at(74.2), domain)).toEqual({ startTime: at(30), endTime: at(75) });
	});

	it('reads a drag to the left as the same range', () => {
		expect(zoomRange(at(74.2), at(30.4), domain)).toEqual(zoomRange(at(30.4), at(74.2), domain));
	});

	it('widens a drag too short to draw, staying inside the chart at either end', () => {
		expect(zoomRange(at(60.1), at(60.9), domain)).toEqual({ startTime: at(60), endTime: at(65) });
		expect(zoomRange(at(179.2), at(179.8), domain)).toEqual({ startTime: at(175), endTime: at(180) });
		expect(zoomRange(at(0), at(0.5), domain)).toEqual({ startTime: at(0), endTime: at(5) });
	});

	it('never reaches past a chart that starts or ends part way through a minute', () => {
		const live = [at(0.3), at(60.7)] as const;
		expect(zoomRange(live[0], live[1], live)).toEqual({ startTime: at(1), endTime: at(60) });
	});

	it('keeps the minimum when the chart starts, or has moved, past the start of the drag', () => {
		expect(zoomRange(at(0.4), at(0.8), [at(0.3), at(60.7)])).toEqual({ startTime: at(1), endTime: at(6) });
		expect(zoomRange(at(0.5), at(5), [at(5), at(20)])).toEqual({ startTime: at(5), endTime: at(10) });
	});

	it('returns the whole of a chart that is already shorter than the minimum', () => {
		const short = [at(0), at(3)] as const;
		expect(at(3) - at(0)).toBeLessThan(MIN_ZOOM_MS);
		expect(zoomRange(at(1), at(2), short)).toEqual({ startTime: at(0), endTime: at(3) });
	});

	it('gives up on a chart with no whole minutes in it', () => {
		expect(zoomRange(at(0.2), at(0.6), [at(0.1), at(0.9)])).toBeNull();
	});
});
