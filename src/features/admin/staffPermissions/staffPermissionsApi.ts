import { apiClient } from '@/config/apiClient';
import {
	assertSameSession,
	inlineWriteMeta,
	readAgain,
	reportWriteFailure,
	SessionBound,
	WriteNotSent,
} from '@/features/admin/upgrades/staffWrite';
import { UnconfirmedWriteError } from '@/integrations/api/unansweredWrite';
import { errorStatus } from '@/lib/errorStatus';
import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query';

const grantsQueryKey = ['fabric-admin', 'staff-permission-grants'] as const;

/** The only permissions central manager lets a grant add to a staff role. */
export const GRANTABLE_PERMISSIONS = ['upgradePolicy:manage', 'upgrade:run'] as const;
export type GrantablePermission = (typeof GRANTABLE_PERMISSIONS)[number];

export interface StaffPermissionGrant {
	/** `<userId>:<permission>`. */
	id: string;
	userId: string;
	permission: string;
	/** The staff role the account held when granted: the grant applies in that role only. */
	role: string;
	grantedBy: string | null;
	grantedAt: string | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === 'string' ? value : null);

const grantId = (userId: string, permission: string) => `${userId}:${permission}`;

function toGrant(row: unknown): StaffPermissionGrant | null {
	if (
		!isRecord(row) || typeof row.userId !== 'string' || typeof row.permission !== 'string'
		|| typeof row.role !== 'string' || row.id !== grantId(row.userId, row.permission)
	) {
		return null;
	}
	return {
		id: row.id as string,
		userId: row.userId,
		permission: row.permission,
		role: row.role,
		grantedBy: text(row.grantedBy),
		grantedAt: text(row.grantedAt),
	};
}

/** `null` where central manager does not serve grants yet. */
export function staffPermissionGrantsQueryOptions() {
	return queryOptions({
		queryKey: grantsQueryKey,
		queryFn: async ({ signal }) => {
			try {
				const { data }: { data: unknown } = await apiClient.get('/Admin/StaffPermissionGrant/', { signal });
				if (!Array.isArray(data)) {
					throw new Error('Central manager answered with something that is not a list of grants.');
				}
				return data.map(toGrant).filter((row): row is StaffPermissionGrant => row !== null);
			} catch (error) {
				if (errorStatus(error) === 404) { return null; }
				throw error;
			}
		},
		retry: false,
		meta: { reportsOwnFailure: true },
	});
}

function confirmedGrant(data: unknown, id: string): StaffPermissionGrant {
	const grant = toGrant(data);
	if (!grant || grant.id !== id) {
		throw new UnconfirmedWriteError('Central manager answered the grant change with something unexpected.');
	}
	return grant;
}

/** Granting what is already granted returns that grant and changes nothing. */
export function useGrantStaffPermissionMutation() {
	const queryClient = useQueryClient();
	return useMutation<
		StaffPermissionGrant,
		Error,
		SessionBound & { userId: string; permission: GrantablePermission }
	>({
		mutationFn: async ({ session, userId, permission }) => {
			assertSameSession(session);
			const { data } = await apiClient.post('/Admin/StaffPermissionGrant/', { userId, permission });
			return confirmedGrant(data, grantId(userId, permission));
		},
		meta: inlineWriteMeta,
		onError: reportWriteFailure,
		onSettled: (_data, _error, { session }) => readAgain(queryClient, grantsQueryKey, session),
	});
}

/**
 * A grant id names an account and permission, not one grant: removed and granted again (after a role change, say),
 * it is a new grant. So the grant is read again first, and one granted since the dialog opened is not removed.
 */
async function assertGrantUnchanged(opened: StaffPermissionGrant) {
	const { data }: { data: unknown } = await apiClient.get(
		`/Admin/StaffPermissionGrant/?userId=${encodeURIComponent(opened.userId)}` as '/Admin/StaffPermissionGrant/',
	);
	const latest = Array.isArray(data) ? data.map(toGrant).find((grant) => grant?.id === opened.id) : undefined;
	if (!latest || latest.role !== opened.role || latest.grantedAt !== opened.grantedAt) {
		throw new WriteNotSent('The grant changed since this dialog opened. Close it and open it again.');
	}
}

/** The account loses the permission at its next request, unless its role holds it. */
export function useRemoveStaffPermissionMutation() {
	const queryClient = useQueryClient();
	return useMutation<StaffPermissionGrant, Error, SessionBound & { grant: StaffPermissionGrant }>({
		mutationFn: async ({ session, grant }) => {
			const { id } = grant;
			assertSameSession(session);
			await assertGrantUnchanged(grant);
			assertSameSession(session);
			const { data } = await apiClient.delete(
				`/Admin/StaffPermissionGrant/${encodeURIComponent(id)}` as '/Admin/StaffPermissionGrant/{id}',
			);
			return confirmedGrant(data, id);
		},
		meta: inlineWriteMeta,
		onError: reportWriteFailure,
		onSettled: (_data, _error, { session }) => readAgain(queryClient, grantsQueryKey, session),
	});
}
