import { apiClient } from '@/config/apiClient';
import {
	assertSameSession,
	inlineWriteMeta,
	reportWriteFailure,
	SessionBound,
	signedOutSince,
} from '@/features/admin/upgrades/staffWrite';
import { errorStatus } from '@/lib/errorStatus';
import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query';

const organizationsQueryPrefix = ['fabric-admin', 'organization-upgrades'] as const;

export const UPGRADE_TRACKS = ['standard', 'conservative'] as const;

/** The weeks of the month a slot on each track may take, as central manager's track table has them. */
export const TRACK_WEEKS: Record<string, readonly number[]> = { standard: [1, 2, 3, 4], conservative: [4] };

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
export function upgradeSlotQueryOptions(organizationId: string) {
	return queryOptions({
		queryKey: [...organizationsQueryPrefix, organizationId, 'slot'],
		queryFn: async ({ signal }) => {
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
		},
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

interface SlotChange extends OrganizationWrite {
	week?: number;
	weekday?: number;
	startHourUtc?: number;
	offHours?: boolean;
	track?: string;
}

/**
 * PATCH /Admin/UpgradeSchedule/:organizationId: the slot, the off-hours option, or (with `track`) a move to another
 * track that moves the slot with it.
 */
export function useChangeUpgradeSlotMutation() {
	const queryClient = useQueryClient();
	return useMutation<unknown, Error, SlotChange>({
		mutationFn: async ({ signOutGeneration, organizationId, ...change }) => {
			assertSameSession(signOutGeneration);
			const { data } = await apiClient.patch(
				`/Admin/UpgradeSchedule/${encodeURIComponent(organizationId)}` as '/Admin/UpgradeSchedule/{organizationId}',
				change,
			);
			return data;
		},
		meta: inlineWriteMeta,
		onError: reportWriteFailure,
		onSettled: (_data, _error, { signOutGeneration, organizationId }) => {
			if (signedOutSince(signOutGeneration)) { return; }
			void queryClient.invalidateQueries({ queryKey: [...organizationsQueryPrefix, organizationId] });
		},
	});
}

/**
 * PATCH /Admin/Organization/:id with `upgradeTrack` alone, for an organization with no slot: central manager refuses it
 * with a 409 once a slot exists, since only the schedule's track move moves the slot too.
 */
export function useChangeUnslottedTrackMutation() {
	const queryClient = useQueryClient();
	return useMutation<unknown, Error, OrganizationWrite & { upgradeTrack: string }>({
		mutationFn: async ({ signOutGeneration, organizationId, upgradeTrack }) => {
			assertSameSession(signOutGeneration);
			const { data } = await apiClient.patch(
				`/Admin/Organization/${encodeURIComponent(organizationId)}` as '/Admin/Organization/{id}',
				{ upgradeTrack },
			);
			return data;
		},
		meta: inlineWriteMeta,
		onError: reportWriteFailure,
		onSettled: (_data, _error, { signOutGeneration, organizationId }) => {
			if (signedOutSince(signOutGeneration)) { return; }
			void queryClient.invalidateQueries({ queryKey: [...organizationsQueryPrefix, organizationId] });
		},
	});
}

/** POST /OrganizationLink/ (org:update, signed-in staff only). */
export function useLinkOrganizationMutation() {
	const queryClient = useQueryClient();
	return useMutation<unknown, Error, OrganizationWrite & { otherId: string }>({
		mutationFn: async ({ signOutGeneration, organizationId, otherId }) => {
			assertSameSession(signOutGeneration);
			const { data } = await apiClient.post('/OrganizationLink/', { organizationIds: [organizationId, otherId] });
			return data;
		},
		meta: inlineWriteMeta,
		onError: reportWriteFailure,
		onSettled: (_data, _error, { signOutGeneration }) => {
			if (signedOutSince(signOutGeneration)) { return; }
			void queryClient.invalidateQueries({ queryKey: organizationsQueryPrefix });
		},
	});
}

/** DELETE /OrganizationLink/:id (org:update): every stage link between the two organizations' clusters goes with it. */
export function useUnlinkOrganizationMutation() {
	const queryClient = useQueryClient();
	return useMutation<{ stageLinksCleared: number | null }, Error, SessionBound & { linkId: string }>({
		mutationFn: async ({ signOutGeneration, linkId }) => {
			assertSameSession(signOutGeneration);
			const { data } = await apiClient.delete(
				`/OrganizationLink/${encodeURIComponent(linkId)}` as '/OrganizationLink/{id}',
			);
			const cleared = isRecord(data) && typeof data.stageLinksCleared === 'number' ? data.stageLinksCleared : null;
			return { stageLinksCleared: cleared };
		},
		meta: inlineWriteMeta,
		onError: reportWriteFailure,
		onSettled: (_data, _error, { signOutGeneration }) => {
			if (signedOutSince(signOutGeneration)) { return; }
			// The other organization's links changed too.
			void queryClient.invalidateQueries({ queryKey: organizationsQueryPrefix });
		},
	});
}
