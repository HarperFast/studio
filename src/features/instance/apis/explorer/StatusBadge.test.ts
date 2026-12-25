import { httpStatusColorClass } from '@/features/instance/apis/explorer/StatusBadge';
import { describe, expect, it } from 'vitest';

describe('httpStatusColorClass', () => {
	it.each([
		[200, 'bg-green/10', 'text-emerald-800'],
		[299, 'bg-green/10', 'text-emerald-800'],
		[300, 'bg-blue/10', 'text-blue-800'],
		[399, 'bg-blue/10', 'text-blue-800'],
		[400, 'bg-yellow/10', 'text-amber-800'],
		[499, 'bg-yellow/10', 'text-amber-800'],
		[500, 'bg-red/10', 'text-red-800'],
		[0, 'bg-red/10', 'text-red-800'],
		[Number.NaN, 'bg-red/10', 'text-red-800'],
	])('gives %s the tint and text of its status class', (status, tint, text) => {
		expect(httpStatusColorClass(status).split(/\s+/)).toEqual(expect.arrayContaining([tint, text]));
	});

	// `--yellow` text on its own tint is 1.84:1 in light mode; it only reads on the dark surfaces.
	it('sets 4xx text in amber-800, keeping yellow for dark mode', () => {
		const classes = httpStatusColorClass(404).split(/\s+/);
		expect(classes).toEqual(expect.arrayContaining(['text-amber-800', 'dark:text-yellow']));
		expect(classes).not.toContain('text-yellow');
	});
});
