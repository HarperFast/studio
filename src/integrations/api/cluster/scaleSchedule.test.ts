import { AxiosError, AxiosHeaders } from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { get, post, patch, del } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), del: vi.fn() }));
vi.mock('@/config/apiClient', () => ({ apiClient: { get, post, patch, delete: del } }));

import { UnconfirmedWriteError } from '@/integrations/api/unansweredWrite';
import {
	cancelScaleSchedule,
	changeScaleSchedule,
	createScaleSchedule,
	getScaleSchedule,
	listAdminScaleSchedules,
	parseScaleScheduleRead,
	readScaleScheduleRefusal,
	ScaleScheduleParseError,
} from './scaleSchedule';

afterEach(() => vi.resetAllMocks());

const wireSchedule = {
	id: 'sch-1',
	revision: 7,
	status: 'scheduled',
	capacityNeededBy: '2027-02-16T14:00:00Z',
	scaleUpStartsAt: '2027-02-15T14:00:00Z',
	scaleDownAt: '2027-02-18T14:00:00Z',
	scaleUpAppliedAt: null,
	scaleDownAppliedAt: null,
	cancelledAt: null,
	regionPlans: [{ planId: 'p', regionId: 'us-lower' }, { planId: 'p', regionId: 'oreg-a', quantity: 3 }],
	basePlans: [{ planId: 'p', regionId: 'us-low' }, { planId: 'p', regionId: 'oreg-a', quantity: 2 }],
	regions: [{ regionId: 'us-low', region: 'US East', before: 2, target: 4, after: 2 }],
	attention: null,
	actions: {
		edit: { allowed: true },
		cancel: { allowed: true },
		changeScaleDown: { allowed: false, reason: 'The scale-down has started.' },
		removeScaleDown: { allowed: false },
	},
};
const wire = { limits: { minNoticeHours: 24, leadHours: 24, minScaleDownGapHours: 24 }, schedule: wireSchedule };

function refused(status: number, data: unknown): AxiosError {
	return new AxiosError('refused', 'ERR_BAD_REQUEST', undefined, undefined, {
		status,
		statusText: '',
		headers: {},
		config: { headers: new AxiosHeaders() },
		data,
	});
}

describe('parseScaleScheduleRead', () => {
	it('reads the contract into the model', () => {
		const read = parseScaleScheduleRead(wire);
		expect(read.limits).toEqual({ minNoticeHours: 24, leadHours: 24, minScaleDownGapHours: 24 });
		expect(read.schedule).toMatchObject({
			id: 'sch-1',
			revision: 7,
			status: 'scheduled',
			scaleDownAt: '2027-02-18T14:00:00Z',
			scaleUpAppliedAt: null,
			regionPlans: [{ planId: 'p', regionId: 'us-lower' }, { planId: 'p', regionId: 'oreg-a', quantity: 3 }],
			regions: [{ regionId: 'us-low', region: 'US East', before: 2, target: 4, after: 2 }],
			attention: null,
		});
	});

	it('offers only the actions the read grants in so many words', () => {
		const { actions } = parseScaleScheduleRead(wire).schedule!;
		expect(actions.edit).toEqual({ allowed: true, reason: null });
		expect(actions.changeScaleDown).toEqual({ allowed: false, reason: 'The scale-down has started.' });
		expect(actions.scheduleScaleDown).toEqual({ allowed: false, reason: null });
	});

	it('reads no schedule as null, never as a parse failure', () => {
		expect(parseScaleScheduleRead({ limits: wire.limits, schedule: null }).schedule).toBeNull();
	});

	it('reads when the schedule was created in one spelling, and a read without it as null', () => {
		expect(parseScaleScheduleRead(wire).schedule?.createdAt).toBeNull();
		expect(
			parseScaleScheduleRead({ ...wire, schedule: { ...wireSchedule, createdAt: '2027-02-10T14:00:00Z' } }).schedule
				?.createdAt,
		).toBe('2027-02-10T14:00:00.000Z');
	});

	it('keeps a status and an attention kind it does not know', () => {
		const read = parseScaleScheduleRead({
			...wire,
			schedule: { ...wireSchedule, status: 'paused', attention: { kind: 'new-kind', message: 'Look at this.' } },
		});
		expect(read.schedule?.status).toBe('paused');
		expect(read.schedule?.attention).toEqual({ kind: 'new-kind', phase: null, message: 'Look at this.' });
	});

	it.each([
		['no limits', { schedule: null }],
		['no schedule field, which is not the same as no schedule', { limits: wire.limits }],
		['a revision that is not a number', { ...wire, schedule: { ...wireSchedule, revision: '7' } }],
		['a time that is not a time', { ...wire, schedule: { ...wireSchedule, capacityNeededBy: 'soon' } }],
		['a creation time that is not a time', { ...wire, schedule: { ...wireSchedule, createdAt: 'yesterday' } }],
		['a region plan without a region', { ...wire, schedule: { ...wireSchedule, regionPlans: [{ planId: 'p' }] } }],
		['no region plans, which an edit would write back as none', {
			...wire,
			schedule: { ...wireSchedule, regionPlans: undefined },
		}],
		['no regions', { ...wire, schedule: { ...wireSchedule, regions: undefined } }],
		['units that are not a number', {
			...wire,
			schedule: { ...wireSchedule, basePlans: [{ planId: 'p', regionId: 'oreg-a', quantity: 'two' }] },
		}],
	])('fails closed on %s', (_what, body) => {
		expect(() => parseScaleScheduleRead(body)).toThrow(ScaleScheduleParseError);
	});
});

describe('the routes', () => {
	it('reads the schedule by cluster id', async () => {
		get.mockResolvedValue({ data: wire });
		await getScaleSchedule('clu-1');
		expect(get).toHaveBeenCalledWith('/ClusterScaleSchedule/clu-1');
	});

	it('creates without a scale-down when the capacity is kept, naming the capacity it was planned from', async () => {
		post.mockResolvedValue({ data: wire });
		await createScaleSchedule('clu-1', {
			capacityNeededBy: '2027-02-16T14:00:00.000Z',
			scaleDownAt: null,
			regionPlans: [{ planId: 'p', regionId: 'us-lower' }],
			baseline: [{ planId: 'p', regionId: 'us-low' }],
		});
		expect(post).toHaveBeenCalledWith('/ClusterScaleSchedule/clu-1', {
			capacityNeededBy: '2027-02-16T14:00:00.000Z',
			regionPlans: [{ planId: 'p', regionId: 'us-lower' }],
			baseline: [{ planId: 'p', regionId: 'us-low' }],
		});
	});

	it('changes only what it is given, with the revision read', async () => {
		patch.mockResolvedValue({ data: wire });
		await changeScaleSchedule('clu-1', { revision: 7, scaleDownAt: null });
		expect(patch).toHaveBeenCalledWith('/ClusterScaleSchedule/clu-1', { revision: 7, scaleDownAt: null });
	});

	it('reads a write answered with a body it cannot read as an unknown outcome, never a failure', async () => {
		patch.mockResolvedValue({ data: { ok: true } });
		await expect(changeScaleSchedule('clu-1', { revision: 7, scaleDownAt: null })).rejects.toBeInstanceOf(
			UnconfirmedWriteError,
		);
	});

	it('cancels with the revision read, and tolerates an empty answer', async () => {
		del.mockResolvedValue({ data: '' });
		expect(await cancelScaleSchedule('clu-1', 7)).toBeNull();
		expect(del).toHaveBeenCalledWith('/ClusterScaleSchedule/clu-1', { params: { revision: 7 } });
	});

	it('lists every schedule for staff, with its forecast and the hosts it adds per region', async () => {
		get.mockResolvedValue({
			data: [{
				organizationId: 'org-1',
				clusterId: 'clu-1',
				schedule: wireSchedule,
				forecast: {
					outcome: 'adds-hosts',
					checkedAt: '2027-02-10T00:00:00Z',
					hostsByRegion: [{ regionId: 'us-low', region: 'US East', hosts: 2 }, { regionId: 'eu-low', hosts: 'two' }],
				},
				lastFailure: null,
			}],
		});
		const { rows: [row] } = await listAdminScaleSchedules();
		expect(get).toHaveBeenCalledWith('/Admin/ScaleSchedule');
		expect(row.forecast).toEqual({
			outcome: 'adds-hosts',
			checkedAt: '2027-02-10T00:00:00Z',
			stale: false,
			hostsByRegion: [{ regionId: 'us-low', region: 'US East', hosts: 2 }],
			problem: null,
		});
		expect(row.organizationName).toBeNull();
	});

	it('reads hosts to add with no count to show as no forecast', async () => {
		get.mockResolvedValue({
			data: [{
				organizationId: 'org-1',
				clusterId: 'clu-1',
				schedule: wireSchedule,
				forecast: { outcome: 'adds-hosts' },
			}],
		});
		const { rows: [row] } = await listAdminScaleSchedules();
		expect(row.forecast.outcome).toBe('unknown');
	});

	it('counts a row it cannot read rather than failing the whole list', async () => {
		get.mockResolvedValue({
			data: [
				{ id: 'flat', organizationId: 'org-1', targetPlans: [] },
				{ organizationId: 'org-1', clusterId: 'clu-1', schedule: wireSchedule },
			],
		});
		const list = await listAdminScaleSchedules();
		expect(list.unreadable).toBe(1);
		expect(list.rows.map((row) => row.clusterId)).toEqual(['clu-1']);
	});

	it('needs only what the staff list shows of a schedule, not what an edit would', async () => {
		const { revision: _revision, regionPlans: _plans, basePlans: _base, actions: _actions, ...shown } = wireSchedule;
		get.mockResolvedValue({ data: [{ organizationId: 'org-1', clusterId: 'clu-1', schedule: shown }] });
		const list = await listAdminScaleSchedules();
		expect(list.unreadable).toBe(0);
		expect(list.rows[0].schedule).toMatchObject({ id: 'sch-1', status: 'scheduled' });
	});

	it('keys a staff row by when its schedule was created, and counts one whose time is no time', async () => {
		get.mockResolvedValue({
			data: [
				{
					organizationId: 'org-1',
					clusterId: 'clu-1',
					schedule: { ...wireSchedule, createdAt: '2027-02-10T14:00:00Z' },
				},
				{ organizationId: 'org-1', clusterId: 'clu-2', schedule: { ...wireSchedule, createdAt: 'yesterday' } },
			],
		});
		const list = await listAdminScaleSchedules();
		expect(list.rows.map((row) => row.schedule.createdAt)).toEqual(['2027-02-10T14:00:00.000Z']);
		expect(list.unreadable).toBe(1);
	});

	it('reads a row without a forecast as no forecast', async () => {
		get.mockResolvedValue({ data: [{ organizationId: 'org-1', clusterId: 'clu-1', schedule: wireSchedule }] });
		const { rows: [row] } = await listAdminScaleSchedules();
		expect(row.forecast).toEqual({
			outcome: 'unknown',
			checkedAt: null,
			stale: false,
			hostsByRegion: [],
			problem: null,
		});
	});

	it('reads the problem a forecast found as its sentence, and anything but a sentence as none', async () => {
		const withProblem = (problem: unknown) => ({
			organizationId: 'org-1',
			clusterId: 'clu-1',
			schedule: wireSchedule,
			forecast: { outcome: 'fits', problem },
		});
		get.mockResolvedValue({
			data: [withProblem('No allowed host type in US East.'), withProblem(7), withProblem('  '), withProblem(null)],
		});
		const { rows } = await listAdminScaleSchedules();
		expect(rows.map((row) => row.forecast.problem)).toEqual(['No allowed host type in US East.', null, null, null]);
	});
});

describe('readScaleScheduleRefusal', () => {
	it('reads the code, the field it concerns, the bound and the sentence', () => {
		expect(readScaleScheduleRefusal(refused(400, {
			code: 'notice-too-short',
			field: 'capacityNeededBy',
			bound: 24,
			message: 'The capacity time must be at least 24 hours away.',
		}))).toEqual({
			code: 'notice-too-short',
			field: 'capacityNeededBy',
			regionId: null,
			bound: 24,
			message: 'The capacity time must be at least 24 hours away.',
		});
	});

	it('reads a field that names one region plan as the region plans, with the region', () => {
		expect(readScaleScheduleRefusal(refused(409, {
			code: 'region-shrinks',
			field: 'regionPlans.1',
			regionId: 'us-lower',
			title: 'US East would shrink',
		}))).toMatchObject({ field: 'regionPlans', regionId: 'us-lower', message: 'US East would shrink' });
	});

	it('reads the specifics from under detail, where a problem body carries them', () => {
		expect(readScaleScheduleRefusal(refused(400, {
			code: 'notice-too-short',
			title: 'Too soon',
			detail: { field: 'capacityNeededBy', earliest: '2027-02-11T12:00:00Z' },
		}))).toMatchObject({ field: 'capacityNeededBy', bound: '2027-02-11T12:00:00Z', message: 'Too soon' });
		expect(readScaleScheduleRefusal(refused(400, {
			code: 'region-shrinks',
			detail: { field: 'regionPlans', region: 'us-low' },
		}))).toMatchObject({ field: 'regionPlans', regionId: 'us-low' });
	});

	it('is no refusal for a server failure or a request that got no answer', () => {
		expect(readScaleScheduleRefusal(refused(500, { code: 'cluster-busy' }))).toBeNull();
		expect(readScaleScheduleRefusal(new AxiosError('timeout', 'ECONNABORTED'))).toBeNull();
		expect(readScaleScheduleRefusal(new Error('boom'))).toBeNull();
	});
});
