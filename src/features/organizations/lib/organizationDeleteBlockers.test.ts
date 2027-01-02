import { describe, expect, it } from 'vitest';
import { clustersBlockingDelete } from './organizationDeleteBlockers';

describe(clustersBlockingDelete, () => {
	it('keeps every cluster that is not TERMINATED, as central manager counts them', () => {
		const clusters = [
			{ id: 'running', status: 'RUNNING' },
			{ id: 'terminating', status: 'TERMINATING' },
			// Torn down, but central manager's check compares the status alone.
			{ id: 'failed-torn-down', status: 'FAILED', terminatedAt: '2026-12-01T00:00:00Z' },
			{ id: 'no-status' },
			{ id: 'gone', status: 'TERMINATED' },
		];
		expect(clustersBlockingDelete(clusters).map((cluster) => cluster.id)).toEqual([
			'running',
			'terminating',
			'failed-torn-down',
			'no-status',
		]);
	});

	it('finds none in an organization without clusters', () => {
		expect(clustersBlockingDelete(undefined)).toEqual([]);
		expect(clustersBlockingDelete(null)).toEqual([]);
		expect(clustersBlockingDelete([])).toEqual([]);
	});
});
