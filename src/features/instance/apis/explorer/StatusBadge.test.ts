import { httpStatusColorClass } from '@/features/instance/apis/explorer/StatusBadge';
import { describe, expect, it } from 'vitest';

describe('httpStatusColorClass', () => {
	it.each([
		[200, 'bg-green/10', 'text-emerald-800', 'dark:text-emerald-300'],
		[299, 'bg-green/10', 'text-emerald-800', 'dark:text-emerald-300'],
		[300, 'bg-blue/10', 'text-blue-800', 'dark:text-blue-200'],
		[399, 'bg-blue/10', 'text-blue-800', 'dark:text-blue-200'],
		[400, 'bg-yellow/10', 'text-amber-800', 'dark:text-yellow'],
		[499, 'bg-yellow/10', 'text-amber-800', 'dark:text-yellow'],
		[500, 'bg-red/10', 'text-red-800', 'dark:text-red-300'],
		[0, 'bg-red/10', 'text-red-800', 'dark:text-red-300'],
		[Number.NaN, 'bg-red/10', 'text-red-800', 'dark:text-red-300'],
	])('gives %s the tint and text of its status class', (status, tint, text, darkText) => {
		expect(httpStatusColorClass(status).split(/\s+/)).toEqual(expect.arrayContaining([tint, text, darkText]));
	});

	// `--yellow` text on its own tint is 1.84:1 in light mode; it only reads on the dark surfaces.
	it('sets 4xx text in amber-800, keeping yellow for dark mode', () => {
		const classes = httpStatusColorClass(404).split(/\s+/);
		expect(classes).toEqual(expect.arrayContaining(['text-amber-800', 'dark:text-yellow']));
		expect(classes).not.toContain('text-yellow');
	});
});
