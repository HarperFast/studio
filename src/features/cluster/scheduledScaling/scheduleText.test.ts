import { describe, expect, it } from 'vitest';
import { statusHeader } from './scheduleText';

describe('statusHeader', () => {
	it('names a status it does not know as the control plane does, whatever the string', () => {
		expect(statusHeader('paused')).toBe('paused');
		expect(statusHeader('__proto__')).toBe('__proto__');
		expect(statusHeader('toString')).toBe('toString');
		expect(statusHeader('failed')).toBe('Needs attention');
	});
});
