/** @vitest-environment jsdom */
import { ImportJobError, ImportJobUnconfirmedError } from '@/integrations/api/instance/database/getJob';
import { forgetActivities, getActivities, subscribeToActivityEvents } from '@/lib/activity/activityStore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { describeImportJob, startImportActivity } from './importActivity';

const target = { database: 'dev', table: 'Dog breeds' };

beforeEach(() => {
	window.location.hash = '#/org/clu/ins/databases/dev';
	vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
	forgetActivities();
	vi.restoreAllMocks();
});

describe('describeImportJob', () => {
	it('reads a job no worker has picked up yet as queued', () => {
		expect(describeImportJob({ id: 'j1', status: 'CREATED' }, 2_000)).toBe('Queued · 2s · job j1');
	});

	it('reads any other unfinished job as running', () => {
		expect(describeImportJob({ id: 'j1', status: 'IN_PROGRESS' }, 75_000)).toBe('Running · 1m 15s · job j1');
	});
});

describe('startImportActivity', () => {
	it('lists the import from the moment it is submitted, and reads no poll aloud', () => {
		const told: string[] = [];
		const stop = subscribeToActivityEvents((event) => told.push(event.type));
		let now = 1_000;
		const progress = startImportActivity(target, () => now);
		expect(getActivities()).toEqual([
			expect.objectContaining({ title: 'Importing into dev.Dog breeds', state: 'running' }),
		]);

		now = 1_500;
		progress.onJobUpdate({ id: 'j1', status: 'CREATED' });
		now = 6_000;
		progress.onJobUpdate({ id: 'j1', status: 'IN_PROGRESS' });
		stop();

		expect(getActivities()).toHaveLength(1);
		expect(getActivities()[0].detail).toBe('Running · 5s · job j1');
		expect(told).toEqual(['started']);
	});

	it("puts the result on the imported table's page, where the dialog goes next", () => {
		startImportActivity(target).onSuccess({ message: 'successfully loaded 10 of 10 records' });

		expect(getActivities()[0]).toMatchObject({
			state: 'succeeded',
			serverMessage: 'successfully loaded 10 of 10 records',
			page: '/org/clu/ins/databases/dev/Dog%20breeds',
		});
	});

	it('still names the instance it was started on when it ends while the person is elsewhere', () => {
		const progress = startImportActivity(target);
		window.location.hash = '#/org/clu/other/databases/data';

		progress.onSuccess({ message: 'successfully loaded 10 of 10 records' });

		expect(getActivities()[0].page).toBe('/org/clu/ins/databases/dev/Dog%20breeds');
	});

	it('says a job Harper ended with an error failed, in its own words', () => {
		startImportActivity(target).onError(new ImportJobError('CSV was malformed'));

		expect(getActivities()[0]).toMatchObject({
			state: 'failed',
			serverMessage: 'CSV was malformed',
			page: '/org/clu/ins/databases/dev',
		});
	});

	it('never calls a job Studio lost sight of a failure', () => {
		startImportActivity(target).onError(new ImportJobUnconfirmedError('j1', 'deadline'));

		expect(getActivities()[0]).toMatchObject({ state: 'unknown', label: 'Outcome unknown' });
	});
});
