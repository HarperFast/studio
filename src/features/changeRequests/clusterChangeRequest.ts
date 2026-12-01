import { apiClient } from '@/config/apiClient';
import { errorStatus } from '@/lib/errorStatus';
import { pollUnlessForbidden, retryUnlessRejected } from '@/react-query/pollUnlessForbidden';
import { queryOptions } from '@tanstack/react-query';

/**
 * A cluster change an agent prepared through the Fabric MCP connector, for the person to approve and pay for in
 * Studio (central-manager#1315). Central-manager owns the contract; `parseClusterChangeRequest` reads it
 * defensively, so a field CM leaves out hides its line instead of breaking the page.
 */

const changeRequestStatuses = ['PENDING', 'APPLYING', 'APPLIED', 'CANCELLED', 'EXPIRED', 'FAILED'] as const;
type ChangeRequestStatus = (typeof changeRequestStatuses)[number];
type ChangeRequestKind = 'CREATE' | 'UPDATE';

export interface ChangeRequestRegionSide {
	planId?: string;
	planName?: string;
	instances?: number;
}

export interface ChangeRequestRegion {
	regionId?: string;
	region: string;
	latency?: string;
	/** As the cluster runs now; `null` for a region the change adds, and always for a new cluster. */
	before: ChangeRequestRegionSide | null;
	/** `null` for a region the change removes. */
	after: ChangeRequestRegionSide | null;
}

export interface ChangeRequestPrice {
	/** After the change. */
	monthlyUsd: number;
	previousMonthlyUsd?: number;
	termMonths?: number;
	termUsd?: number;
}

export interface ClusterChangeRequest {
	id: string;
	organizationId: string;
	clusterId?: string;
	kind: ChangeRequestKind;
	status: ChangeRequestStatus;
	createdAt?: number;
	expiresAt?: number;
	decidedAt?: number;
	clusterName?: string;
	version?: string;
	regions: ChangeRequestRegion[];
	/** `null` when central-manager gives no price, as for an organization on a contracted rate. */
	price: ChangeRequestPrice | null;
	contractedRate: boolean;
	/** While pending: whether approving needs no further payment method (free, contracted, or a card that passes). */
	hasPaymentMethod?: boolean;
	result?: { clusterId?: string; workflowId?: string };
	/** Why it failed; or, while still pending, why the last approval was refused before anything changed. */
	error?: string;
	/** The HTTP status of that refusal, such as 402 for a missing payment method. */
	errorStatus?: number;
	/** Applying for over 30 minutes with no sign the change happened. */
	outcomeUnknown: boolean;
}

export type ChangeRequestLookup =
	| { found: true; changeRequest: ClusterChangeRequest }
	| { found: false };

/** A 200 whose body is not a change request; shown like any other failure, never as a half-read change. */
export class UnreadableChangeRequestError extends Error {
	constructor() {
		super('Harper Fabric answered with a change request Studio could not read.');
		this.name = 'UnreadableChangeRequestError';
	}
}

/**
 * Central-manager issues UUIDs. Anything outside this alphabet is answered "not found" without a request, so a
 * hand-edited link can never put `..` or a `?` into the path.
 */
const CHANGE_REQUEST_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export function isValidChangeRequestId(id: unknown): id is string {
	return typeof id === 'string' && CHANGE_REQUEST_ID.test(id);
}

function changeRequestPath(id: string, action = '') {
	// Not in the generated spec yet (central-manager#1315 adds it).
	return `/ClusterChangeRequest/${id}${action}` as any;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim() ? value : undefined;
}

function amount(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function count(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
}

/** CM stores dates as ISO strings or epoch milliseconds; either is read. */
function instant(value: unknown): number | undefined {
	if (typeof value === 'number') {
		return Number.isFinite(value) ? value : undefined;
	}
	if (typeof value === 'string' && value) {
		const parsed = Date.parse(value);
		return Number.isNaN(parsed) ? undefined : parsed;
	}
	return undefined;
}

function regionSide(value: unknown): ChangeRequestRegionSide | null {
	if (!isRecord(value)) {
		return null;
	}
	return { planId: text(value.planId), planName: text(value.planName), instances: count(value.instances) };
}

function region(value: unknown): ChangeRequestRegion | undefined {
	if (!isRecord(value)) {
		return undefined;
	}
	const label = text(value.region) ?? text(value.regionId);
	if (!label) {
		return undefined;
	}
	return {
		regionId: text(value.regionId),
		region: label,
		latency: text(value.latency),
		before: regionSide(value.before),
		after: regionSide(value.after),
	};
}

function price(value: unknown): ChangeRequestPrice | null {
	if (!isRecord(value)) {
		return null;
	}
	const monthlyUsd = amount(value.monthlyUsd);
	if (monthlyUsd === undefined) {
		return null;
	}
	const termMonths = count(value.termMonths);
	return {
		monthlyUsd,
		previousMonthlyUsd: amount(value.previousMonthlyUsd),
		termMonths: termMonths ? termMonths : undefined,
		termUsd: amount(value.termUsd),
	};
}

/**
 * The body, or `undefined` when it is not the change request asked for: a missing core field, an unknown status
 * or kind, or another id.
 */
export function parseClusterChangeRequest(data: unknown, expectedId: string): ClusterChangeRequest | undefined {
	if (!isRecord(data)) {
		return undefined;
	}
	const { id, organizationId, kind, status } = data;
	if (
		id !== expectedId
		|| !text(organizationId)
		|| (kind !== 'CREATE' && kind !== 'UPDATE')
		|| !changeRequestStatuses.includes(status as ChangeRequestStatus)
	) {
		return undefined;
	}
	const summary = isRecord(data.summary) ? data.summary : {};
	const result = isRecord(data.result)
		? { clusterId: text(data.result.clusterId), workflowId: text(data.result.workflowId) }
		: undefined;
	return {
		id,
		organizationId: organizationId as string,
		clusterId: text(data.clusterId),
		kind,
		status: status as ChangeRequestStatus,
		createdAt: instant(data.createdAt),
		expiresAt: instant(data.expiresAt),
		decidedAt: instant(data.decidedAt),
		clusterName: text(summary.clusterName),
		version: text(summary.version),
		regions: Array.isArray(summary.regions)
			? summary.regions.map(region).filter((entry): entry is ChangeRequestRegion => !!entry)
			: [],
		price: price(data.price),
		contractedRate: isRecord(data.price) && data.price.contractedRate === true,
		hasPaymentMethod: typeof data.hasPaymentMethod === 'boolean' ? data.hasPaymentMethod : undefined,
		result,
		error: text(data.error),
		errorStatus: typeof data.errorStatus === 'number' && Number.isInteger(data.errorStatus)
			? data.errorStatus
			: undefined,
		outcomeUnknown: data.outcomeUnknown === true,
	};
}

export function changedClusterId(changeRequest: ClusterChangeRequest): string | undefined {
	return changeRequest.result?.clusterId ?? changeRequest.clusterId;
}

/**
 * Central-manager answers 404 for an unknown id and for another account's request alike (the MCP spec binds a URL
 * elicitation to the person who started it), so both read as not found.
 */
export async function getClusterChangeRequest(id: string): Promise<ChangeRequestLookup> {
	if (!isValidChangeRequestId(id)) {
		return { found: false };
	}
	let data: unknown;
	try {
		({ data } = await apiClient.get(changeRequestPath(id)));
	} catch (error) {
		if (errorStatus(error) === 404) {
			return { found: false };
		}
		throw error;
	}
	const changeRequest = parseClusterChangeRequest(data, id);
	if (!changeRequest) {
		throw new UnreadableChangeRequestError();
	}
	return { found: true, changeRequest };
}

/**
 * Approving runs the change (a cluster create or update) inside the request, so it has no timeout, like the cluster
 * form's own save. Central-manager makes a repeated approve answer the first outcome, which is what makes retrying
 * after a lost answer safe. A billed change names the monthly price the person was shown, and central-manager refuses
 * it with a 409 if the price has changed since. The answer is the request as it now stands.
 */
export async function approveClusterChangeRequest(
	id: string,
	expectedMonthlyUsd?: number,
): Promise<ClusterChangeRequest> {
	const body = expectedMonthlyUsd === undefined ? undefined : { expectedMonthlyUsd };
	const { data } = await apiClient.post(validPath(id, '/approve'), body, { timeout: 0 });
	return readDecision(data, id);
}

export async function cancelClusterChangeRequest(id: string): Promise<ClusterChangeRequest> {
	const { data } = await apiClient.delete(validPath(id));
	return readDecision(data, id);
}

function validPath(id: string, action = '') {
	if (!isValidChangeRequestId(id)) {
		throw new Error(`Not a change request id: ${JSON.stringify(id)}`);
	}
	return changeRequestPath(id, action);
}

/** An answer Studio can't read fails the decision like any other failure, so the page reads the request again. */
function readDecision(data: unknown, id: string): ClusterChangeRequest {
	const changeRequest = parseClusterChangeRequest(data, id);
	if (!changeRequest) {
		throw new UnreadableChangeRequestError();
	}
	return changeRequest;
}

export function changeRequestPollInterval(lookup: ChangeRequestLookup | undefined): number | false {
	if (!lookup?.found) {
		return false;
	}
	switch (lookup.changeRequest.status) {
		case 'APPLYING':
			return lookup.changeRequest.outcomeUnknown ? 30_000 : 2_000;
		case 'PENDING':
			return 30_000;
		default:
			return false;
	}
}

export function changeRequestQueryKey(id: string) {
	return ['ClusterChangeRequest', id] as const;
}

export function clusterChangeRequestQueryOptions(id: string) {
	return queryOptions({
		queryKey: changeRequestQueryKey(id),
		queryFn: () => getClusterChangeRequest(id),
		// A body Studio can't read won't read better a second later.
		retry: (failureCount, error) =>
			!(error instanceof UnreadableChangeRequestError) && retryUnlessRejected()(failureCount, error),
		refetchInterval: (query) => pollUnlessForbidden(changeRequestPollInterval(query.state.data))(query),
		// The page shows every failure itself, with a retry.
		meta: { reportsOwnFailure: true },
	});
}

/**
 * The monthly price approving commits to: the one on screen, for a billed change. A free change and a contracted rate
 * send none.
 */
export function expectedMonthlyUsd(changeRequest: ClusterChangeRequest): number | undefined {
	const monthlyUsd = changeRequest.price?.monthlyUsd;
	return !changeRequest.contractedRate && monthlyUsd !== undefined && monthlyUsd > 0 ? monthlyUsd : undefined;
}

/** A billed change central-manager can't price: it refuses to approve one, so the page doesn't offer to. */
export function lacksShownPrice(changeRequest: ClusterChangeRequest): boolean {
	return !changeRequest.contractedRate && !changeRequest.price;
}
