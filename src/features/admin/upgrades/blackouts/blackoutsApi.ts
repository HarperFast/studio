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

const blackoutsQueryKey = ['fabric-admin', 'upgrades', 'blackouts'] as const;

export interface UpgradeBlackout {
	id: string;
	startsAt: string;
	endsAt: string;
	reason: string;
	createdBy: string | null;
	endedAt: string | null;
	endedBy: string | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === 'string' ? value : null);

function toBlackout(row: unknown): UpgradeBlackout | null {
	if (
		!isRecord(row) || typeof row.id !== 'string' || typeof row.startsAt !== 'string' || typeof row.endsAt !== 'string'
	) {
		return null;
	}
	return {
		id: row.id,
		startsAt: row.startsAt,
		endsAt: row.endsAt,
		reason: text(row.reason) ?? '',
		createdBy: text(row.createdBy),
		endedAt: text(row.endedAt),
		endedBy: text(row.endedBy),
	};
}

/** `null` where central manager does not serve blackouts yet. */
export function blackoutsQueryOptions() {
	return queryOptions({
		queryKey: blackoutsQueryKey,
		queryFn: async ({ signal }) => {
			try {
				const { data }: { data: unknown } = await apiClient.get('/Admin/UpgradeBlackout/', { signal });
				if (!Array.isArray(data)) {
					throw new Error('Central manager answered with something that is not a list of blackouts.');
				}
				return data.map(toBlackout).filter((row): row is UpgradeBlackout => row !== null);
			} catch (error) {
				if (errorStatus(error) === 404) { return null; }
				throw error;
			}
		},
		retry: false,
		meta: { reportsOwnFailure: true },
	});
}

export interface BlackoutFields {
	startsAt?: string;
	endsAt?: string;
	reason?: string;
}

const blackoutPath = (id: string) =>
	`/Admin/UpgradeBlackout/${encodeURIComponent(id)}` as '/Admin/UpgradeBlackout/{id}';

function confirmedBlackout(data: unknown, id?: string, ended = false): UpgradeBlackout {
	const blackout = toBlackout(data);
	const endedTime = blackout?.endedAt ? Date.parse(blackout.endedAt) : Number.NaN;
	if (!blackout || (id !== undefined && blackout.id !== id) || (ended && !Number.isFinite(endedTime))) {
		throw new UnconfirmedWriteError('Central manager answered the blackout change with something unexpected.');
	}
	return blackout;
}

/**
 * Central manager has no compare-and-swap, so a change is checked against a fresh read first: a field it sends that
 * someone else changed, or an end, since the dialog opened is refused here rather than overwritten there.
 */
async function assertBlackoutUnchanged(fields: BlackoutFields, opened: UpgradeBlackout) {
	const { data }: { data: unknown } = await apiClient.get(blackoutPath(opened.id));
	const latest = toBlackout(data);
	if (!latest || latest.id !== opened.id) {
		throw new WriteNotSent('Central manager did not answer with the blackout, so nothing was sent.');
	}
	const moved = (['startsAt', 'endsAt', 'reason'] as const).some((field) =>
		fields[field] !== undefined && latest[field] !== opened[field]
	);
	if (moved || latest.endedAt !== opened.endedAt) {
		throw new WriteNotSent('The blackout was changed since this dialog opened. Close it and open it again.');
	}
}

export function useAddBlackoutMutation() {
	const queryClient = useQueryClient();
	return useMutation<UpgradeBlackout, Error, SessionBound & { blackout: Required<BlackoutFields> }>({
		mutationFn: async ({ session, blackout }) => {
			assertSameSession(session);
			const { data } = await apiClient.post('/Admin/UpgradeBlackout/', blackout);
			return confirmedBlackout(data);
		},
		meta: inlineWriteMeta,
		onError: reportWriteFailure,
		// A blackout moves or skips cycles, so the plan is read again with the list.
		onSettled: (_data, _error, { session }) => readAgain(queryClient, ['fabric-admin', 'upgrades'], session),
	});
}

/** A change of dates or reason (checked against a fresh read first), or `end` to end it now. */
export function useChangeBlackoutMutation() {
	const queryClient = useQueryClient();
	return useMutation<
		UpgradeBlackout,
		Error,
		SessionBound & { opened: UpgradeBlackout; fields?: BlackoutFields; end?: true }
	>({
		mutationFn: async ({ session, opened, fields, end }) => {
			assertSameSession(session);
			if (fields) {
				await assertBlackoutUnchanged(fields, opened);
				assertSameSession(session);
			}
			const { data } = await apiClient.patch(blackoutPath(opened.id), end ? { end } : fields);
			return confirmedBlackout(data, opened.id, end === true);
		},
		meta: inlineWriteMeta,
		onError: reportWriteFailure,
		// A blackout moves or skips cycles, so the plan is read again with the list.
		onSettled: (_data, _error, { session }) => readAgain(queryClient, ['fabric-admin', 'upgrades'], session),
	});
}
