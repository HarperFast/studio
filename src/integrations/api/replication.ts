import { pluralize } from '@/lib/pluralize';
import type { AxiosResponse } from 'axios';

declare module 'axios' {
	interface AxiosRequestConfig {
		/** Resolve with `replicated` even when a peer failed: the caller reads each node's result itself. */
		keepReplicationFailures?: boolean;
	}
}

export interface ReplicatedResponse {
	message: string;
	replicated?: Array<ReplicatedResponseSuccess | ReplicatedResponseFailure>;
}

interface ReplicatedResponseNarrowed extends ReplicatedResponse {
	replicated: Array<ReplicatedResponseSuccess | ReplicatedResponseFailure>;
}

export interface ReplicatedResponseSuccess {
	node: string;
	message: boolean | string;
	requestId: number;
}

export interface ReplicatedResponseFailure {
	node: string;
	reason: string;
	status: 'failed';
	/** The status of the peer's own error answer (harper-pro 5.5+); absent for a connection failure or an older origin. */
	statusCode?: number;
}

/**
 * The node Studio reached reported success, but some of its peers didn't confirm the operation: the cluster may now
 * disagree about it, and a peer that timed out may have applied it anyway.
 */
export class ReplicationFailedError extends Error {}

/** Every write answer passes through here, so one that isn't a write acknowledgment must not throw. */
export function replicationFailed(
	response: ReplicatedResponse | null | undefined,
): response is ReplicatedResponseNarrowed {
	const replicated: unknown = response?.replicated;
	return Array.isArray(replicated) && replicated.some(r => r != null && isReplicatedResponseFailure(r));
}

export function isReplicatedResponseSuccess(
	message: ReplicatedResponseSuccess | ReplicatedResponseFailure,
): message is ReplicatedResponseSuccess {
	return (message as ReplicatedResponseFailure).status !== 'failed';
}

export function isReplicatedResponseFailure(
	message: ReplicatedResponseSuccess | ReplicatedResponseFailure,
): message is ReplicatedResponseFailure {
	return (message as ReplicatedResponseFailure).status === 'failed';
}

/**
 * The lower-cased names of the peers a replicated operation reports as applied: entries carrying the
 * peer's own answer (a `message` string) and the `node` Harper attached to it. Anything else is left
 * out, so an unrecognized response reads as reaching no one.
 */
export function acknowledgedReplicationNodes(response: unknown): Set<string> {
	const acknowledged = new Set<string>();
	const replicated: unknown = (response as ReplicatedResponse | null | undefined)?.replicated;
	if (!Array.isArray(replicated)) {
		return acknowledged;
	}
	for (const entry of replicated) {
		if (
			entry && typeof entry === 'object' && isReplicatedResponseSuccess(entry)
			&& typeof entry.message === 'string' && entry.message && typeof entry.node === 'string' && entry.node
		) {
			acknowledged.add(entry.node.toLowerCase());
		}
	}
	return acknowledged;
}

/**
 * The lower-cased name of every peer a replicated operation reports on, whether or not it applied the operation, or
 * undefined when the response may leave one out: no `replicated` array, or an entry without a node name.
 */
export function reportedReplicationNodes(response: unknown): Set<string> | undefined {
	const replicated: unknown = (response as ReplicatedResponse | null | undefined)?.replicated;
	if (!Array.isArray(replicated)) {
		return undefined;
	}
	const nodes = new Set<string>();
	for (const entry of replicated) {
		const node: unknown = (entry as Partial<ReplicatedResponseFailure> | null)?.node;
		if (typeof node !== 'string' || !node) {
			return undefined;
		}
		nodes.add(node.toLowerCase());
	}
	return nodes;
}

export function rejectReplicationFailures(
	response: Pick<AxiosResponse<ReplicatedResponse>, 'data'> & { config?: { keepReplicationFailures?: boolean } },
) {
	if (!response.config?.keepReplicationFailures && replicationFailed(response.data)) {
		// `replicated` lists the called node's peers, not the called node itself.
		const peerCount = response.data.replicated.length;
		const failures = response.data.replicated.filter(r => r != null && isReplicatedResponseFailure(r));
		const failedPeers = failures.length === peerCount
			? peerCount === 1 ? 'the peer node' : `all ${peerCount} peer nodes`
			: `${failures.length} of ${pluralize(peerCount, 'peer node', 'peer nodes')}`;
		const explanation = `Failed to replicate to ${failedPeers}:`;
		const details = failures.map(f => `${f.node}: ${f.reason}`).join('\n');
		return Promise.reject(new ReplicationFailedError(explanation + '\n' + details));
	}
	return response as AxiosResponse<ReplicatedResponse>;
}
