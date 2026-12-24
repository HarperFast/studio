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

const exceptionsQueryKey = ['fabric-admin', 'upgrades', 'exceptions'] as const;

export interface UpgradeException {
	id: string;
	organizationId: string;
	/** `null`: it covers the whole organization. */
	clusterId: string | null;
	kind: string;
	/** For `stay`, the version it keeps the organization or cluster at or below. */
	version: string | null;
	reason: string;
	approvedBy: string;
	reviewDueAt: string;
	overdue: boolean;
	confirmedAt: string | null;
	confirmedBy: string | null;
	endedAt: string | null;
	endedBy: string | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === 'string' ? value : null);

function toException(row: unknown): UpgradeException | null {
	if (
		!isRecord(row) || typeof row.id !== 'string' || typeof row.organizationId !== 'string'
		|| typeof row.kind !== 'string' || typeof row.reviewDueAt !== 'string'
	) {
		return null;
	}
	return {
		id: row.id,
		organizationId: row.organizationId,
		clusterId: text(row.clusterId),
		kind: row.kind,
		version: text(row.version),
		reason: text(row.reason) ?? '',
		approvedBy: text(row.approvedBy) ?? '',
		reviewDueAt: row.reviewDueAt,
		overdue: row.overdue === true,
		confirmedAt: text(row.confirmedAt),
		confirmedBy: text(row.confirmedBy),
		endedAt: text(row.endedAt),
		endedBy: text(row.endedBy),
	};
}

/** `null` where central manager does not serve exceptions yet. */
export function exceptionsQueryOptions() {
	return queryOptions({
		queryKey: exceptionsQueryKey,
		queryFn: async ({ signal }) => {
			try {
				const { data }: { data: unknown } = await apiClient.get('/Admin/UpgradeException/', { signal });
				if (!Array.isArray(data)) {
					throw new Error('Central manager answered with something that is not a list of exceptions.');
				}
				return data.map(toException).filter((row): row is UpgradeException => row !== null);
			} catch (error) {
				if (errorStatus(error) === 404) { return null; }
				throw error;
			}
		},
		retry: false,
		meta: { reportsOwnFailure: true },
	});
}

interface NewException {
	organizationId: string;
	clusterId?: string;
	kind: 'exclude' | 'stay';
	version?: string;
	reason: string;
	approvedBy: string;
}

export interface ExceptionFields {
	reason?: string;
	approvedBy?: string;
	version?: string;
}

const exceptionPath = (id: string) =>
	`/Admin/UpgradeException/${encodeURIComponent(id)}` as '/Admin/UpgradeException/{id}';

const isTime = (value: string | null) => value !== null && Number.isFinite(Date.parse(value));

/** The answer must be the exception written, and show the end or a confirmation newer than the one it had. */
function confirmedException(data: unknown, opened?: UpgradeException, action?: 'confirm' | 'end'): UpgradeException {
	const exception = toException(data);
	const reconfirmed = exception && isTime(exception.confirmedAt)
		&& (!isTime(opened?.confirmedAt ?? null)
			|| Date.parse(exception.confirmedAt!) > Date.parse(opened!.confirmedAt!));
	if (
		!exception || (opened !== undefined && exception.id !== opened.id)
		|| (action === 'end' && !isTime(exception.endedAt)) || (action === 'confirm' && !reconfirmed)
	) {
		throw new UnconfirmedWriteError('Central manager answered the exception change with something unexpected.');
	}
	return exception;
}

/**
 * Central manager has no compare-and-swap, so a change is checked against a fresh read first: a field it sends that
 * someone else changed since the dialog opened is refused here rather than overwritten there.
 */
async function assertExceptionUnchanged(
	fields: ExceptionFields | 'all',
	opened: UpgradeException,
): Promise<UpgradeException> {
	const { data }: { data: unknown } = await apiClient.get(exceptionPath(opened.id));
	const latest = toException(data);
	if (!latest || latest.id !== opened.id) {
		throw new WriteNotSent('Central manager did not answer with the exception, so nothing was sent.');
	}
	// A confirmation renews the exception as a whole, so every part of it must be what the operator was shown.
	const checked = fields === 'all'
		? (['reason', 'approvedBy', 'version', 'kind', 'clusterId', 'organizationId', 'confirmedAt'] as const)
		: (['reason', 'approvedBy', 'version'] as const).filter((field) => fields[field] !== undefined);
	const moved = checked.some((field) => latest[field] !== opened[field]);
	if (moved || latest.endedAt !== opened.endedAt) {
		throw new WriteNotSent('The exception was changed since this dialog opened. Close it and open it again.');
	}
	return latest;
}

// An exception changes what each cycle does to the clusters it covers, so the plan is read again with the list.
const readAgainKey = ['fabric-admin', 'upgrades'] as const;

export function useAddExceptionMutation() {
	const queryClient = useQueryClient();
	return useMutation<UpgradeException, Error, SessionBound & { exception: NewException }>({
		mutationFn: async ({ session, exception }) => {
			assertSameSession(session);
			const { data } = await apiClient.post('/Admin/UpgradeException/', exception);
			return confirmedException(data);
		},
		meta: inlineWriteMeta,
		onError: reportWriteFailure,
		onSettled: (_data, _error, { session }) => readAgain(queryClient, readAgainKey, session),
	});
}

/** A change (checked against a fresh read first), a re-confirmation (`confirm`) or an end (`end`). */
export function useChangeExceptionMutation() {
	const queryClient = useQueryClient();
	return useMutation<
		UpgradeException,
		Error,
		SessionBound & { opened: UpgradeException; fields?: ExceptionFields; action?: 'confirm' | 'end' }
	>({
		mutationFn: async ({ session, opened, fields, action }) => {
			assertSameSession(session);
			// The answer is judged against the record as last read, so a confirmation made meanwhile is not taken for this one.
			const latest = fields || action === 'confirm' ? await assertExceptionUnchanged(fields ?? 'all', opened) : opened;
			assertSameSession(session);
			const { data } = await apiClient.patch(exceptionPath(opened.id), action ? { [action]: true } : fields);
			return confirmedException(data, latest, action);
		},
		meta: inlineWriteMeta,
		onError: reportWriteFailure,
		onSettled: (_data, _error, { session }) => readAgain(queryClient, readAgainKey, session),
	});
}
