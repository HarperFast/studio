// The control plane's scheduled-scaling routes (HarperFast/studio#2248). They are not released and not in the
// generated API description, so this file writes them out from the issue's working contract. Every route path and
// wire field name lives here, and only here: the rest of Studio reads the parsed model below, so renaming a route or
// a field is an edit to this file alone.
import { apiClient } from '@/config/apiClient';
import { UnconfirmedWriteError } from '@/integrations/api/unansweredWrite';
import { errorText } from '@/lib/errorText';
import { isAxiosError } from 'axios';

const schedulePath = (clusterId: string) => `/ClusterScaleSchedule/${encodeURIComponent(clusterId)}`;
const ADMIN_LIST_PATH = '/Admin/ScaleSchedule';

export const SCALE_SCHEDULE_STATUSES = [
	'scheduled',
	'scale-up-due',
	'scaling-up',
	'scaled-up',
	'scale-down-due',
	'scaling-down',
	'done',
	'failed',
	'cancelled',
] as const;
export type ScaleScheduleStatus = (typeof SCALE_SCHEDULE_STATUSES)[number];

const SCALE_SCHEDULE_ACTIONS = [
	'edit',
	'cancel',
	'changeScaleDown',
	'removeScaleDown',
	'scheduleScaleDown',
] as const;
export type ScaleScheduleActionName = (typeof SCALE_SCHEDULE_ACTIONS)[number];

export interface ScaleScheduleLimits {
	minNoticeHours: number;
	leadHours: number;
	minScaleDownGapHours: number;
}

export interface ScaleScheduleAction {
	allowed: boolean;
	reason: string | null;
}

/** A region plan as the cluster stores it; `quantity` only ever on an organization region. */
export interface ScheduledRegionPlan {
	planId: string;
	regionId: string;
	quantity?: number;
}

/** One region's size, in instances, before the scale-up, after it, and after the scale-down. */
export interface ScaleScheduleRegion {
	regionId: string;
	region: string;
	before: number;
	target: number;
	after: number;
}

export interface ScaleScheduleAttention {
	/** `needs-replan` or `failed`, or a kind this Studio doesn't know yet (which shows nothing). */
	kind: string;
	/** Which phase failed: `scale-up` or `scale-down`. */
	phase: string | null;
	message: string;
}

export interface ScaleSchedule {
	id: string;
	/**
	 * With `id`, which is the cluster's and so stays the same across a replacement, it tells one schedule from the next.
	 * Always written as `toISOString` writes it, so equal instants compare equal as text; `null` when the read has none.
	 */
	createdAt: string | null;
	revision: number;
	/** One of {@link SCALE_SCHEDULE_STATUSES}, or a status this Studio doesn't know yet. */
	status: string;
	capacityNeededBy: string;
	scaleUpStartsAt: string;
	scaleDownAt: string | null;
	scaleUpAppliedAt: string | null;
	scaleDownAppliedAt: string | null;
	cancelledAt: string | null;
	/** The cluster's full region plans after the scale-up. */
	regionPlans: ScheduledRegionPlan[];
	/** The region plans the scale-down returns to. */
	basePlans: ScheduledRegionPlan[];
	regions: ScaleScheduleRegion[];
	attention: ScaleScheduleAttention | null;
	actions: Record<ScaleScheduleActionName, ScaleScheduleAction>;
}

export interface ScaleScheduleRead {
	limits: ScaleScheduleLimits;
	/** `null` when the cluster has no schedule. */
	schedule: ScaleSchedule | null;
}

export interface ScaleScheduleCreate {
	capacityNeededBy: string;
	/** `null` keeps the added capacity: no scale-down is sent. */
	scaleDownAt: string | null;
	regionPlans: ScheduledRegionPlan[];
	/** The cluster's region plans as the person reviewed them: the control plane refuses if the cluster no longer has them. */
	baseline: ScheduledRegionPlan[];
}

export interface ScaleScheduleChange {
	revision: number;
	capacityNeededBy?: string;
	/** `null` removes the scale-down. */
	scaleDownAt?: string | null;
	regionPlans?: ScheduledRegionPlan[];
}

/** What the staff list shows of a schedule: a read-only projection, with none of the fields an edit needs. */
export type AdminScheduleSummary = Pick<
	ScaleSchedule,
	'id' | 'createdAt' | 'status' | 'attention' | 'regions' | 'scaleUpStartsAt' | 'capacityNeededBy' | 'scaleDownAt'
>;

export interface AdminScaleSchedule {
	organizationId: string;
	organizationName: string | null;
	clusterId: string;
	clusterName: string | null;
	schedule: AdminScheduleSummary;
	/** The control plane's forecast for the scale-up: whether it fits on the hosts there are, or adds hosts. */
	forecast: {
		/** `fits` or `adds-hosts`; `unknown`, or anything this Studio doesn't know yet, is no forecast. */
		outcome: string;
		checkedAt: string | null;
		/** The control plane's own judgement that the forecast is too old to trust. */
		stale: boolean;
		hostsByRegion: Array<{ regionId: string; region: string; hosts: number }>;
		/** A plain sentence naming what the forecast found will make the scale-up fail at its start; `null` for none. */
		problem: string | null;
	};
	lastFailure: { at: string | null; message: string } | null;
}

/** The control plane answered with something this Studio can't read as a schedule. */
export class ScaleScheduleParseError extends Error {
	constructor(message: string) {
		super(`The control plane's schedule couldn't be read: ${message}`);
		this.name = 'ScaleScheduleParseError';
	}
}

type Wire = Record<string, unknown>;

function asObject(value: unknown, what: string): Wire {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		throw new ScaleScheduleParseError(`${what} is missing`);
	}
	return value as Wire;
}

function asString(value: unknown, what: string): string {
	if (typeof value !== 'string' || !value) {
		throw new ScaleScheduleParseError(`${what} is missing`);
	}
	return value;
}

function asOptionalString(value: unknown): string | null {
	return typeof value === 'string' && value ? value : null;
}

function asNumber(value: unknown, what: string): number {
	if (typeof value !== 'number' || !Number.isFinite(value)) {
		throw new ScaleScheduleParseError(`${what} is not a number`);
	}
	return value;
}

function asInstant(value: unknown, what: string): string {
	const text = asString(value, what);
	if (Number.isNaN(Date.parse(text))) {
		throw new ScaleScheduleParseError(`${what} is not a time`);
	}
	return text;
}

function asOptionalInstant(value: unknown, what: string): string | null {
	return value == null ? null : asInstant(value, what);
}

function asOptionalIdentityInstant(value: unknown, what: string): string | null {
	const text = asOptionalInstant(value, what);
	return text && new Date(text).toISOString();
}

function asArray(value: unknown, what: string): unknown[] {
	if (!Array.isArray(value)) {
		throw new ScaleScheduleParseError(`${what} is missing`);
	}
	return value;
}

// A plan set read as empty would be written back as empty, so a missing one fails rather than defaulting.
function parseRegionPlans(value: unknown, what: string): ScheduledRegionPlan[] {
	return asArray(value, what).map((entry, index) => {
		const plan = asObject(entry, `${what}[${index}]`);
		return {
			planId: asString(plan.planId, `${what}[${index}].planId`),
			regionId: asString(plan.regionId, `${what}[${index}].regionId`),
			...(plan.quantity == null ? {} : { quantity: asNumber(plan.quantity, `${what}[${index}].quantity`) }),
		};
	});
}

function parseActions(value: unknown): Record<ScaleScheduleActionName, ScaleScheduleAction> {
	const actions = value && typeof value === 'object' ? value as Wire : {};
	const parsed = {} as Record<ScaleScheduleActionName, ScaleScheduleAction>;
	for (const name of SCALE_SCHEDULE_ACTIONS) {
		const action = actions[name] && typeof actions[name] === 'object' ? actions[name] as Wire : {};
		// Fails closed: an action the read doesn't grant in so many words is not offered.
		parsed[name] = { allowed: action.allowed === true, reason: asOptionalString(action.reason) };
	}
	return parsed;
}

function parseAttention(value: unknown): ScaleScheduleAttention | null {
	if (value == null) { return null; }
	const attention = asObject(value, 'attention');
	return {
		kind: asString(attention.kind, 'attention.kind'),
		phase: asOptionalString(attention.phase),
		message: asOptionalString(attention.message) ?? '',
	};
}

function parseRegions(value: unknown): ScaleScheduleRegion[] {
	return asArray(value, 'regions').map((entry, index) => {
		const region = asObject(entry, `regions[${index}]`);
		return {
			regionId: asString(region.regionId, `regions[${index}].regionId`),
			region: asOptionalString(region.region) ?? asString(region.regionId, `regions[${index}].regionId`),
			before: asNumber(region.before, `regions[${index}].before`),
			target: asNumber(region.target, `regions[${index}].target`),
			after: asNumber(region.after, `regions[${index}].after`),
		};
	});
}

function parseScheduleSummary(value: unknown): AdminScheduleSummary {
	const schedule = asObject(value, 'the schedule');
	return {
		id: asString(schedule.id, 'id'),
		createdAt: asOptionalIdentityInstant(schedule.createdAt, 'createdAt'),
		status: asString(schedule.status, 'status'),
		capacityNeededBy: asInstant(schedule.capacityNeededBy, 'capacityNeededBy'),
		scaleUpStartsAt: asInstant(schedule.scaleUpStartsAt, 'scaleUpStartsAt'),
		scaleDownAt: asOptionalInstant(schedule.scaleDownAt, 'scaleDownAt'),
		regions: schedule.regions == null ? [] : parseRegions(schedule.regions),
		attention: parseAttention(schedule.attention),
	};
}

function parseSchedule(value: unknown): ScaleSchedule {
	const schedule = asObject(value, 'the schedule');
	return {
		id: asString(schedule.id, 'id'),
		createdAt: asOptionalIdentityInstant(schedule.createdAt, 'createdAt'),
		revision: asNumber(schedule.revision, 'revision'),
		status: asString(schedule.status, 'status'),
		capacityNeededBy: asInstant(schedule.capacityNeededBy, 'capacityNeededBy'),
		scaleUpStartsAt: asInstant(schedule.scaleUpStartsAt, 'scaleUpStartsAt'),
		scaleDownAt: asOptionalInstant(schedule.scaleDownAt, 'scaleDownAt'),
		scaleUpAppliedAt: asOptionalInstant(schedule.scaleUpAppliedAt, 'scaleUpAppliedAt'),
		scaleDownAppliedAt: asOptionalInstant(schedule.scaleDownAppliedAt, 'scaleDownAppliedAt'),
		cancelledAt: asOptionalInstant(schedule.cancelledAt, 'cancelledAt'),
		regionPlans: parseRegionPlans(schedule.regionPlans, 'regionPlans'),
		basePlans: parseRegionPlans(schedule.basePlans, 'basePlans'),
		regions: parseRegions(schedule.regions),
		attention: parseAttention(schedule.attention),
		actions: parseActions(schedule.actions),
	};
}

export function parseScaleScheduleRead(body: unknown): ScaleScheduleRead {
	const read = asObject(body, 'the response');
	// Absent is not "no schedule": a renamed field must not offer to create one over a schedule that exists.
	if (!('schedule' in read)) {
		throw new ScaleScheduleParseError('schedule is missing');
	}
	const limits = asObject(read.limits, 'limits');
	return {
		limits: {
			minNoticeHours: asNumber(limits.minNoticeHours, 'limits.minNoticeHours'),
			leadHours: asNumber(limits.leadHours, 'limits.leadHours'),
			minScaleDownGapHours: asNumber(limits.minScaleDownGapHours, 'limits.minScaleDownGapHours'),
		},
		schedule: read.schedule === null ? null : parseSchedule(read.schedule),
	};
}

function parseForecast(value: unknown): AdminScaleSchedule['forecast'] {
	const forecast = value && typeof value === 'object' ? value as Wire : {};
	const hostsByRegion = (Array.isArray(forecast.hostsByRegion) ? forecast.hostsByRegion : []).flatMap((entry) => {
		const region = entry && typeof entry === 'object' ? entry as Wire : {};
		const regionId = asOptionalString(region.regionId);
		return regionId && typeof region.hosts === 'number'
			? [{ regionId, region: asOptionalString(region.region) ?? regionId, hosts: region.hosts }]
			: [];
	});
	const outcome = asOptionalString(forecast.outcome) ?? 'unknown';
	return {
		// Hosts to add with no count to show is no forecast to act on.
		outcome: outcome === 'adds-hosts' && !hostsByRegion.length ? 'unknown' : outcome,
		checkedAt: asOptionalString(forecast.checkedAt),
		stale: forecast.stale === true,
		hostsByRegion,
		problem: asOptionalString(forecast.problem)?.trim() || null,
	};
}

export interface AdminScaleScheduleList {
	rows: AdminScaleSchedule[];
	/** Rows this Studio couldn't read: counted, so one unexpected row neither hides the rest nor goes unnoticed. */
	unreadable: number;
}

function parseAdminScaleSchedules(body: unknown): AdminScaleScheduleList {
	if (!Array.isArray(body)) {
		throw new ScaleScheduleParseError('the list is missing');
	}
	const rows: AdminScaleSchedule[] = [];
	let unreadable = 0;
	body.forEach((entry, index) => {
		try {
			const row = asObject(entry, `row ${index}`);
			const lastFailure = row.lastFailure && typeof row.lastFailure === 'object' ? row.lastFailure as Wire : null;
			rows.push({
				organizationId: asString(row.organizationId, `row ${index} organizationId`),
				organizationName: asOptionalString(row.organizationName),
				clusterId: asString(row.clusterId, `row ${index} clusterId`),
				clusterName: asOptionalString(row.clusterName),
				schedule: parseScheduleSummary(row.schedule),
				forecast: parseForecast(row.forecast),
				lastFailure: lastFailure
					? { at: asOptionalString(lastFailure.at), message: asOptionalString(lastFailure.message) ?? '' }
					: null,
			});
		} catch (error) {
			if (!(error instanceof ScaleScheduleParseError)) { throw error; }
			unreadable += 1;
		}
	});
	return { rows, unreadable };
}

export async function getScaleSchedule(clusterId: string): Promise<ScaleScheduleRead> {
	const { data } = await apiClient.get(schedulePath(clusterId) as never);
	return parseScaleScheduleRead(data);
}

/** A write the control plane answered with a body this Studio can't read went through, or may have: never a plain failure. */
function parseWriteAnswer(data: unknown): ScaleScheduleRead {
	try {
		return parseScaleScheduleRead(data);
	} catch (error) {
		throw new UnconfirmedWriteError('The control plane answered the change with a schedule Studio could not read.', {
			cause: error,
		});
	}
}

export async function createScaleSchedule(clusterId: string, create: ScaleScheduleCreate): Promise<ScaleScheduleRead> {
	const body = {
		capacityNeededBy: create.capacityNeededBy,
		...(create.scaleDownAt ? { scaleDownAt: create.scaleDownAt } : {}),
		regionPlans: create.regionPlans,
		baseline: create.baseline,
	};
	const { data } = await apiClient.post(schedulePath(clusterId) as never, body);
	return parseWriteAnswer(data);
}

export async function changeScaleSchedule(clusterId: string, change: ScaleScheduleChange): Promise<ScaleScheduleRead> {
	const body = {
		revision: change.revision,
		...(change.capacityNeededBy !== undefined ? { capacityNeededBy: change.capacityNeededBy } : {}),
		...(change.scaleDownAt !== undefined ? { scaleDownAt: change.scaleDownAt } : {}),
		...(change.regionPlans !== undefined ? { regionPlans: change.regionPlans } : {}),
	};
	const { data } = await apiClient.patch(schedulePath(clusterId) as never, body);
	return parseWriteAnswer(data);
}

/** `null` when the control plane answers the cancel with no body; the caller reads the schedule again. */
export async function cancelScaleSchedule(clusterId: string, revision: number): Promise<ScaleScheduleRead | null> {
	// In the query, where the control plane reads it: a DELETE body can be dropped or refused on the way.
	const { data } = await apiClient.delete(schedulePath(clusterId) as never, { params: { revision } });
	return data == null || data === '' ? null : parseWriteAnswer(data);
}

export async function listAdminScaleSchedules(): Promise<AdminScaleScheduleList> {
	const { data } = await apiClient.get(ADMIN_LIST_PATH as never);
	return parseAdminScaleSchedules(data);
}

export const SCALE_SCHEDULE_REFUSAL_CODES = [
	'notice-too-short',
	'scale-down-gap-too-short',
	'nothing-grows',
	'region-shrinks',
	'schedule-exists',
	'stale-revision',
	'cluster-busy',
	'cluster-not-schedulable',
	/** A create's `baseline` no longer matches the cluster: nothing was saved. */
	'capacity-changed',
	/** A cluster capacity change (the editor's, not a schedule write) refused while a schedule is unfinished. */
	'scale-schedule-active',
] as const;
export type ScaleScheduleRefusalCode = (typeof SCALE_SCHEDULE_REFUSAL_CODES)[number];

/** The parts of a write the refusal can concern. */
export type ScaleScheduleField = 'capacityNeededBy' | 'scaleDownAt' | 'regionPlans' | 'revision';

const REFUSAL_FIELDS: Record<string, ScaleScheduleField> = {
	capacityNeededBy: 'capacityNeededBy',
	scaleDownAt: 'scaleDownAt',
	regionPlans: 'regionPlans',
	revision: 'revision',
};

export interface ScaleScheduleRefusal {
	/** A {@link ScaleScheduleRefusalCode}, or a code this Studio doesn't know (then `message` is what to show). */
	code: string | null;
	field: ScaleScheduleField | null;
	/** The region a region-specific refusal names. */
	regionId: string | null;
	/** The limit the write crossed, where the refusal gives one. */
	bound: number | string | null;
	/** The control plane's own sentence. */
	message: string | null;
}

/** The control plane's refusal of a schedule write, or `null` for a failure that isn't one (a 5xx, no answer). */
export function readScaleScheduleRefusal(error: unknown): ScaleScheduleRefusal | null {
	if (!isAxiosError(error)) { return null; }
	const status = error.response?.status;
	if (typeof status !== 'number' || status < 400 || status >= 500) { return null; }
	const data = error.response?.data;
	const body = data && typeof data === 'object' ? data as Wire : {};
	// The specifics may come beside the code or under `detail`, where the control plane's problem body puts them.
	const detail = body.detail && typeof body.detail === 'object' ? body.detail as Wire : {};
	const fieldText = asOptionalString(body.field) ?? asOptionalString(detail.field);
	const field = fieldText?.split('.')[0];
	const boundValue = body.bound ?? detail.bound ?? detail.earliest;
	const bound = typeof boundValue === 'number' || typeof boundValue === 'string' ? boundValue : null;
	return {
		code: asOptionalString(body.code),
		field: field ? REFUSAL_FIELDS[field] ?? null : null,
		regionId: asOptionalString(body.regionId) ?? asOptionalString(detail.regionId) ?? asOptionalString(detail.region),
		bound,
		message: typeof data === 'string'
			? data || null
			: errorText(body.title) ?? errorText(body.message) ?? errorText(body.error) ?? null,
	};
}
