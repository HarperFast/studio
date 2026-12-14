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

export function adminOrganizationQueryOptions(organizationId: string) {
	return queryOptions({
		queryKey: [...organizationsQueryPrefix, organizationId, 'organization'],
		queryFn: async ({ signal }) => {
			const { data } = await apiClient.get(
				`/Admin/Organization/${encodeURIComponent(organizationId)}/` as '/Admin/Organization/{id}/',
				{ signal },
			);
			if (!isRecord(data) || typeof data.id !== 'string') {
				throw new Error('Central manager answered with something that is not an organization.');
			}
			return data as unknown as AdminOrganization;
		},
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

function toSlot(data: unknown): UpgradeSlot | null {
	if (!isRecord(data) || typeof data.week !== 'number' || typeof data.weekday !== 'number') { return null; }
	return { ...(data as unknown as UpgradeSlot), upcoming: Array.isArray(data.upcoming) ? data.upcoming : [] };
}

/** `null`: the organization has no slot yet (central manager answers 404 for that). */
async function getUpgradeSlot(organizationId: string, signal?: AbortSignal): Promise<UpgradeSlot | null> {
	try {
		const { data } = await apiClient.get(
			`/Admin/UpgradeSchedule/${encodeURIComponent(organizationId)}` as '/Admin/UpgradeSchedule/{organizationId}',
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
				`/OrganizationLink/?organizationId=${encodeURIComponent(organizationId)}` as '/OrganizationLink/',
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
function confirmed(data: unknown, what: string) {
	if (!isRecord(data) || typeof data.id !== 'string') {
		throw new UnconfirmedWriteError(`Central manager answered the ${what} with something unexpected.`);
	}
	return data;
}

/**
 * Central manager has no compare-and-swap, so a slot edit first reads the slot again: one assigned, or a field this edit
 * changes moved, since the editor opened is refused here rather than overwritten there. A change landing between that
 * read and the write is still lost.
 */
async function assertSlotUnchanged(organizationId: string, change: SlotChange, openedWith: UpgradeSlot | null) {
	const latest = await getUpgradeSlot(organizationId);
	assertSameSession(change.session);
	if (!openedWith || !latest) {
		if (openedWith !== latest) {
			throw new WriteNotSent('The slot changed since this editor opened. Close it and open it again to see it.');
		}
		return;
	}
	for (const field of SLOT_FIELDS) {
		if (change[field] !== undefined && latest[field] !== openedWith[field]) {
			throw new WriteNotSent(
				`${field} was changed to ${latest[field]} since this editor opened. Close it and open it again.`,
			);
		}
	}
}

/** A fetch already in flight may predate the write, so it is cancelled rather than joined. */
function readAgain(queryClient: QueryClient, queryKey: readonly unknown[]) {
	void queryClient.cancelQueries({ queryKey }).then(() => queryClient.invalidateQueries({ queryKey }));
}

// The slot, the off-hours option, or (with `track`) a move to another track that moves the slot with it.
export function useChangeUpgradeSlotMutation() {
	const queryClient = useQueryClient();
	return useMutation<unknown, Error, SlotChange>({
		mutationFn: async (variables) => {
			const { session, organizationId, openedWith, ...change } = variables;
			assertSameSession(session);
			if (openedWith !== undefined) { await assertSlotUnchanged(organizationId, variables, openedWith); }
			const { data } = await apiClient.patch(
				`/Admin/UpgradeSchedule/${encodeURIComponent(organizationId)}` as '/Admin/UpgradeSchedule/{organizationId}',
				change,
			);
			return confirmed(data, 'slot change');
		},
		meta: inlineWriteMeta,
		onError: reportWriteFailure,
		onSettled: (_data, _error, { session, organizationId }) => {
			if (sessionChangedSince(session)) { return; }
			readAgain(queryClient, [...organizationsQueryPrefix, organizationId]);
		},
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
			const { data } = await apiClient.patch(
				`/Admin/Organization/${encodeURIComponent(organizationId)}` as '/Admin/Organization/{id}',
				{ upgradeTrack },
			);
			if (!isRecord(data)) {
				throw new UnconfirmedWriteError('Central manager answered the track change with something unexpected.');
			}
			return data;
		},
		meta: inlineWriteMeta,
		onError: reportWriteFailure,
		onSettled: (_data, _error, { session, organizationId }) => {
			if (sessionChangedSince(session)) { return; }
			readAgain(queryClient, [...organizationsQueryPrefix, organizationId]);
		},
	});
}

export function useLinkOrganizationMutation() {
	const queryClient = useQueryClient();
	return useMutation<unknown, Error, OrganizationWrite & { otherId: string }>({
		mutationFn: async ({ session, organizationId, otherId }) => {
			assertSameSession(session);
			const { data } = await apiClient.post('/OrganizationLink/', { organizationIds: [organizationId, otherId] });
			return confirmed(data, 'link');
		},
		meta: inlineWriteMeta,
		onError: reportWriteFailure,
		onSettled: (_data, _error, { session }) => {
			if (sessionChangedSince(session)) { return; }
			readAgain(queryClient, organizationsQueryPrefix);
		},
	});
}

// Every stage link between the two organizations' clusters goes with the link.
export function useUnlinkOrganizationMutation() {
	const queryClient = useQueryClient();
	return useMutation<{ stageLinksCleared: number | null }, Error, SessionBound & { linkId: string }>({
		mutationFn: async ({ session, linkId }) => {
			assertSameSession(session);
			const { data } = await apiClient.delete(
				`/OrganizationLink/${encodeURIComponent(linkId)}` as '/OrganizationLink/{id}',
			);
			const removed = confirmed(data, 'unlink');
			return { stageLinksCleared: typeof removed.stageLinksCleared === 'number' ? removed.stageLinksCleared : null };
		},
		meta: inlineWriteMeta,
		onError: reportWriteFailure,
		onSettled: (_data, _error, { session }) => {
			if (sessionChangedSince(session)) { return; }
			// The other organization's links changed too.
			readAgain(queryClient, organizationsQueryPrefix);
		},
	});
}
