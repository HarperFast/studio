import { apiClient } from '@/config/apiClient';
import {
	assertSameSession,
	inlineWriteMeta,
	reportWriteFailure,
	SessionBound,
	sessionChangedSince,
	WriteNotSent,
} from '@/features/admin/upgrades/staffWrite';
import { UnconfirmedWriteError } from '@/integrations/api/unansweredWrite';
import { errorStatus } from '@/lib/errorStatus';
import { QueryClient, queryOptions, useMutation, useQueryClient } from '@tanstack/react-query';

const organizationsQueryPrefix = ['fabric-admin', 'organization-upgrades'] as const;

export const UPGRADE_TRACKS = ['standard', 'conservative'] as const;

/** The weeks of the month a slot on each track may take, as central manager's track table has them. */
const TRACK_WEEKS: Record<string, readonly number[]> = { standard: [1, 2, 3, 4], conservative: [4] };

export const weeksOfTrack = (track: string) =>
	Object.hasOwn(TRACK_WEEKS, track) ? TRACK_WEEKS[track] : TRACK_WEEKS.standard;

/** A path segment for an organization id; `.` and `..` would be resolved away by the browser into another route. */
function organizationSegment(organizationId: string) {
	if (organizationId === '.' || organizationId === '..') {
		throw new Error(`${organizationId} is not an organization id.`);
	}
	return encodeURIComponent(organizationId);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

interface AdminOrganization {
	id: string;
	name?: string | null;
	type?: string | null;
	status?: string | null;
	/** Absent means the standard track. */
	upgradeTrack?: string | null;
}

async function getAdminOrganization(organizationId: string, signal?: AbortSignal): Promise<AdminOrganization> {
	const { data } = await apiClient.get(
		`/Admin/Organization/${organizationSegment(organizationId)}` as '/Admin/Organization/{id}',
		{ signal },
	);
	if (!isRecord(data) || typeof data.id !== 'string') {
		throw new Error('Central manager answered with something that is not an organization.');
	}
	return data as unknown as AdminOrganization;
}

export function adminOrganizationQueryOptions(organizationId: string) {
	return queryOptions({
		queryKey: [...organizationsQueryPrefix, organizationId, 'organization'],
		queryFn: ({ signal }) => getAdminOrganization(organizationId, signal),
		meta: { reportsOwnFailure: true },
	});
}

interface UpcomingCycle {
	month: string;
	noticeAt?: string | null;
	stageAt?: string | null;
	productionAt?: string | null;
	skipReason?: string | null;
}

export interface UpgradeSlot {
	id: string;
	week: number;
	weekday: number;
	startHourUtc: number;
	offHours?: boolean | null;
	assignedBy?: string | null;
	assignedAt?: string | null;
	hold?: { on?: boolean; by?: string | null; at?: string | null } | null;
	upcoming: UpcomingCycle[];
}

function toSlot(data: unknown): UpgradeSlot {
	if (!isRecord(data) || typeof data.week !== 'number' || typeof data.weekday !== 'number') {
		throw new Error('Central manager answered the slot with something that is not one.');
	}
	return { ...(data as unknown as UpgradeSlot), upcoming: Array.isArray(data.upcoming) ? data.upcoming : [] };
}

/** `null`: the organization has no slot yet (central manager answers 404 for that). */
async function getUpgradeSlot(organizationId: string, signal?: AbortSignal): Promise<UpgradeSlot | null> {
	try {
		const { data } = await apiClient.get(
			`/Admin/UpgradeSchedule/${organizationSegment(organizationId)}` as '/Admin/UpgradeSchedule/{organizationId}',
			{ signal },
		);
		return toSlot(data);
	} catch (error) {
		if (errorStatus(error) === 404) { return null; }
		throw error;
	}
}

export function upgradeSlotQueryOptions(organizationId: string) {
	return queryOptions({
		queryKey: [...organizationsQueryPrefix, organizationId, 'slot'],
		queryFn: ({ signal }) => getUpgradeSlot(organizationId, signal),
		retry: false,
		meta: { reportsOwnFailure: true },
	});
}

export interface OrganizationLink {
	id: string;
	organizationId: string;
	organizationName?: string | null;
	createdAt?: string | null;
}

export function organizationLinksQueryOptions(organizationId: string) {
	return queryOptions({
		queryKey: [...organizationsQueryPrefix, organizationId, 'links'],
		queryFn: async ({ signal }) => {
			const { data } = await apiClient.get(
				`/OrganizationLink/?organizationId=${organizationSegment(organizationId)}` as '/OrganizationLink/',
				{ signal },
			);
			if (!Array.isArray(data)) {
				throw new Error('Central manager answered with something that is not a list of links.');
			}
			return data as OrganizationLink[];
		},
		meta: { reportsOwnFailure: true },
	});
}

// Each write names its organization, so one asked for on one organization's page never lands on another's.
interface OrganizationWrite extends SessionBound {
	organizationId: string;
}

const SLOT_FIELDS = ['week', 'weekday', 'startHourUtc'] as const;

interface SlotChange extends OrganizationWrite {
	week?: number;
	weekday?: number;
	startHourUtc?: number;
	offHours?: boolean;
	track?: string;
	/** For a slot edit, the slot the editor opened on (`null`: none), checked against a fresh read first. */
	openedWith?: UpgradeSlot | null;
}

/** An answer that is not the record written leaves the outcome unknown, not a success. */
function confirmed(data: unknown, what: string, id: string) {
	if (!isRecord(data) || data.id !== id) {
		throw new UnconfirmedWriteError(`Central manager answered the ${what} with something unexpected.`);
	}
	return data;
}

const linkId = (organizationIds: string[]) => [...organizationIds].sort().join(':');

/**
 * Central manager has no compare-and-swap, so a slot edit first reads the slot again: one assigned, or a field this edit
 * changes moved, since the editor opened is refused here rather than overwritten there. A change landing between that
 * read and the write is still lost.
 */
async function assertSlotUnchanged(organizationId: string, change: SlotChange, openedWith: UpgradeSlot | null) {
	const latest = await getUpgradeSlot(organizationId);
	assertSameSession(change.session);
	if (!openedWith !== !latest) {
		throw new WriteNotSent('The slot changed since this editor opened. Close it and open it again to see it.');
	}
	for (const field of SLOT_FIELDS) {
		if (openedWith && latest && change[field] !== undefined && latest[field] !== openedWith[field]) {
			throw new WriteNotSent(
				`${field} was changed to ${latest[field]} since this editor opened. Close it and open it again.`,
			);
		}
	}
	// A plain slot edit keeps its track, so the week it sets must be one that track allows now; a move names its track.
	if (change.week !== undefined && change.track === undefined) {
		const track = (await getAdminOrganization(organizationId)).upgradeTrack || 'standard';
		assertSameSession(change.session);
		if (!weeksOfTrack(track).includes(change.week)) {
			throw new WriteNotSent(
				`The ${track} track does not upgrade in week ${change.week}; the organization may have moved since this editor opened.`,
			);
		}
	}
}

/** A fetch already in flight may predate the write, so it is cancelled rather than joined. */
function readAgain(queryClient: QueryClient, queryKey: readonly unknown[], session: SessionBound['session']) {
	if (sessionChangedSince(session)) { return; }
	void queryClient.cancelQueries({ queryKey }).then(() =>
		sessionChangedSince(session) ? undefined : queryClient.invalidateQueries({ queryKey })
	);
}

export function useChangeUpgradeSlotMutation() {
	const queryClient = useQueryClient();
	return useMutation<unknown, Error, SlotChange>({
		mutationFn: async (variables) => {
			const { session, organizationId, openedWith, ...change } = variables;
			assertSameSession(session);
			if (openedWith !== undefined) {
				await assertSlotUnchanged(organizationId, variables, openedWith);
				assertSameSession(session);
			}
			const { data } = await apiClient.patch(
				`/Admin/UpgradeSchedule/${organizationSegment(organizationId)}` as '/Admin/UpgradeSchedule/{organizationId}',
				change,
			);
			return confirmed(data, 'slot change', organizationId);
		},
		meta: inlineWriteMeta,
		onError: reportWriteFailure,
		onSettled: (_data, _error, { session, organizationId }) =>
			readAgain(queryClient, [...organizationsQueryPrefix, organizationId], session),
	});
}

/**
 * `upgradeTrack` on the organization, for one with no slot: central manager refuses it with a 409 once a slot exists,
 * since only the schedule's track move moves the slot too.
 */
export function useChangeUnslottedTrackMutation() {
	const queryClient = useQueryClient();
	return useMutation<unknown, Error, OrganizationWrite & { upgradeTrack: string }>({
		mutationFn: async ({ session, organizationId, upgradeTrack }) => {
			assertSameSession(session);
			const { data }: { data: unknown } = await apiClient.patch(
				`/Admin/Organization/${organizationSegment(organizationId)}` as '/Admin/Organization/{id}',
				{ upgradeTrack },
			);
			// Central manager answers with the fields it patched.
			if (!isRecord(data) || data.upgradeTrack !== upgradeTrack) {
				throw new UnconfirmedWriteError('Central manager answered the track change with something unexpected.');
			}
			return data;
		},
		meta: inlineWriteMeta,
		onError: reportWriteFailure,
		onSettled: (_data, _error, { session, organizationId }) =>
			readAgain(queryClient, [...organizationsQueryPrefix, organizationId], session),
	});
}

export function useLinkOrganizationMutation() {
	const queryClient = useQueryClient();
	return useMutation<unknown, Error, OrganizationWrite & { otherId: string }>({
		mutationFn: async ({ session, organizationId, otherId }) => {
			assertSameSession(session);
			const { data } = await apiClient.post('/OrganizationLink/', { organizationIds: [organizationId, otherId] });
			return confirmed(data, 'link', linkId([organizationId, otherId]));
		},
		meta: inlineWriteMeta,
		onError: reportWriteFailure,
		onSettled: (_data, _error, { session }) => readAgain(queryClient, organizationsQueryPrefix, session),
	});
}

export function useUnlinkOrganizationMutation() {
	const queryClient = useQueryClient();
	return useMutation<{ stageLinksCleared: number }, Error, SessionBound & { id: string }>({
		mutationFn: async ({ session, id }) => {
			assertSameSession(session);
			const { data } = await apiClient.delete(
				`/OrganizationLink/${encodeURIComponent(id)}` as '/OrganizationLink/{id}',
			);
			const removed = confirmed(data, 'unlink', linkId(id.split(':')));
			const cleared = removed.stageLinksCleared;
			if (typeof cleared !== 'number' || !Number.isInteger(cleared) || cleared < 0) {
				throw new UnconfirmedWriteError(
					'Central manager answered the unlink without saying which stage links it cleared.',
				);
			}
			return { stageLinksCleared: cleared };
		},
		meta: inlineWriteMeta,
		onError: reportWriteFailure,
		// The other organization's links changed too.
		onSettled: (_data, _error, { session }) => readAgain(queryClient, organizationsQueryPrefix, session),
	});
}
