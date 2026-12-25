/**
 * Cluster secrets — the replicated `system.hdb_secret` store (harper#1554; key custody in
 * harper-pro#512, tracked by harper-pro#166).
 *
 * Secrets are named, envelope-encrypted rows on the cluster itself, managed through the ordinary
 * per-instance operations API. Values are encrypted **in the browser** (`enc:v1` envelope against
 * the cluster secrets public key) before they leave, so plaintext never reaches the operations
 * API, the operation log, or disk — and can never be read back. Rows replicate to every node via
 * normal system-table replication; at load time core materializes a secret only into components
 * listed in its `grants`.
 *
 * The public key has two sources depending on who holds custody (normalized here to one shape):
 * Fabric-managed clusters fetch it from central-manager (`POST /ClusterSecrets`,
 * central-manager#409 — CM holds the per-cluster keypair and delivers the private key to hosts;
 * a cluster with none gets one from `create_secrets_key`), while self-hosted/local nodes serve
 * their own file-tier key via the
 * `get_secrets_public_key` operation. Without custody the node has no key — the fetch fails with
 * a clean error and nothing can be encrypted; `list_secrets` still works, so the store is
 * browsable read-only in that state.
 */
import { apiClient } from '@/config/apiClient';
import { InstanceClientIdConfig } from '@/config/instanceClientConfig';
import { isUnansweredWrite } from '@/integrations/api/unansweredWrite';
import { encryptEnvelope } from '@/lib/crypto/envSecret';
import { type Query, QueryClient, queryOptions, useMutation, useQueryClient } from '@tanstack/react-query';
import type { AxiosInstance } from 'axios';

/** The cluster key clients encrypt against, normalized across the two sources (see below). */
export interface SecretsPublicKey {
	publicKey: string;
	fingerprint: string;
}

/** One `list_secrets` row: metadata only — never envelopes, never values. */
export interface SecretMetadata {
	name: string;
	/** Fingerprint of the key the stored envelope was encrypted under (null for kid-less rows). */
	kid: string | null;
	/** Component names allowed to receive this secret at load time. */
	grants: string[];
	/** Materialize into every component's process.env instead of per-component grants (mutually exclusive with grants). */
	processEnv?: boolean;
	metadata: Record<string, unknown>;
	/** Stored without key-identity verification (kid-less envelope, or no custody at write time). */
	unverified: boolean;
	updated_by: string | null;
	__createdtime__: number;
	__updatedtime__: number;
	/** False when the row was encrypted under a different key than the node's current one. */
	kid_matches_custody: boolean;
}

export interface ListSecretsResponse {
	secrets: SecretMetadata[];
	/** The node's current custody key fingerprint; null when no custody is registered. */
	custody_fingerprint: string | null;
}

/** A secrets operation Harper rejected. Datadog withholds its message by this `name`. */
export class SecretsOperationError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'SecretsOperationError';
	}
}

/**
 * Operations API errors carry Harper's message in the response body; surface that, not the Axios
 * noise. A failure with no such message (the network, a bug) is not Harper's text, so it stays as
 * thrown and Error Tracking keeps its type and message. A write that got no verdict is rethrown as
 * is too, even when a gateway body carries a message: re-wrapped, nothing downstream could say its
 * outcome is unknown.
 */
function operationError(error: unknown): unknown {
	if (isUnansweredWrite(error)) {
		return error;
	}
	const body = (error as { response?: { data?: { error?: unknown; message?: unknown } } })?.response?.data;
	const message = typeof body?.error === 'string' ? body.error : body?.message;
	return typeof message === 'string' ? new SecretsOperationError(message) : error;
}

/**
 * CROSS-REPO CONTRACT with harper#1554: set_secret rejects an envelope whose sealed kid doesn't
 * match the cluster's current secrets key with a message containing this phrase. The rotation
 * self-heal below keys off it, so it's pinned here in one place rather than inlined — if harper
 * rewords the message this is the single line to update. harper#1554 does not (yet) expose a
 * stable error `code`; switch this to a code check the moment it does, and this substring can go.
 */
const KID_MISMATCH_ERROR_PHRASE = 'does not match';
function isKidMismatchError(message: string): boolean {
	return message.includes(KID_MISMATCH_ERROR_PHRASE);
}

async function getSecretsPublicKeyFromNode({ instanceClient }: InstanceClientIdConfig): Promise<SecretsPublicKey> {
	const { data } = await instanceClient.post<{ public_key: string; fingerprint: string }>('/', {
		operation: 'get_secrets_public_key',
	});
	return { publicKey: data.public_key, fingerprint: data.fingerprint };
}

// `apiClient` is a TypedAxios bound to the generated OpenAPI spec; `/ClusterSecrets` isn't in the
// spec yet, so use the plain Axios view. (Regenerate the SDK to type this once the endpoint ships.)
const cm = apiClient as unknown as AxiosInstance;

async function getSecretsPublicKeyFromClusterManager(clusterId: string): Promise<SecretsPublicKey> {
	const { data } = await cm.post<{ publicKey: string; fingerprint: string }>('/ClusterSecrets', {
		operation: 'get_secrets_public_key',
		clusterId,
	});
	return { publicKey: data.publicKey, fingerprint: data.fingerprint };
}

/**
 * Why central-manager refused a managed cluster's key read: it answers 404 for a cluster with no
 * key, and 409 while a new key has not reached every instance.
 */
export type ClusterSecretsKeyGap = 'missing' | 'delivering';

export const KEY_DELIVERY_POLL_MS = 10_000;

/**
 * central-manager's 404 for a cluster with no key carries this phrase. Its other 404s (no such
 * cluster, an unknown route) do not, and must not offer to create a key.
 */
const NO_KEY_ERROR_PHRASE = 'No secrets key exists';

export function clusterSecretsKeyGap(error: unknown): ClusterSecretsKeyGap | undefined {
	const response = (error as { response?: { status?: unknown; data?: unknown } } | null)?.response;
	if (response?.status === 409) {
		return 'delivering';
	}
	if (response?.status !== 404) {
		return undefined;
	}
	// Harper answers a thrown error as a problem document, with the message as its `title`.
	const data = response.data as { title?: unknown; error?: unknown; message?: unknown } | string | undefined;
	const message = typeof data === 'string' ? data : data?.title ?? data?.error ?? data?.message;
	return typeof message === 'string' && message.includes(NO_KEY_ERROR_PHRASE) ? 'missing' : undefined;
}

const isClusterSecretsKeyAnswer = (error: unknown) => clusterSecretsKeyGap(error) !== undefined;

interface CreateClusterSecretsKeyResult {
	status: 'READY' | 'DELIVERING';
	workflowId?: string;
}

async function createClusterSecretsKey(clusterId: string): Promise<CreateClusterSecretsKeyResult> {
	const { data } = await cm.post<CreateClusterSecretsKeyResult>('/ClusterSecrets', {
		operation: 'create_secrets_key',
		clusterId,
	});
	return data;
}

/**
 * `onDelivering` runs when central-manager starts giving a new key to the instances. It is a hook
 * option, not a `mutate` callback, because those are dropped once the calling component unmounts.
 */
export function useCreateClusterSecretsKey(onDelivering?: (clusterId: string) => void) {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: createClusterSecretsKey,
		// On a failure too: central-manager may have started the delivery and only its answer was lost.
		onSettled: async (result, _error, clusterId) => {
			const keyReads = {
				predicate: ({ queryKey }: Query) => queryKey[1] === 'get_secrets_public_key' && queryKey[2] === clusterId,
			};
			// A read sent before the create would answer with the old "no key", and invalidating joins it.
			await queryClient.cancelQueries(keyReads);
			if (result?.status === 'DELIVERING') {
				onDelivering?.(clusterId);
			}
			return queryClient.invalidateQueries(keyReads);
		},
	});
}

export interface SecretsPublicKeySource extends InstanceClientIdConfig {
	/**
	 * For Fabric-managed clusters, the clusterId to fetch the key from central-manager
	 * (central-manager#409): CM is the custodian there and delivers the private key to hosts. It
	 * may answer that the cluster has no key yet or that one is still being delivered
	 * (`clusterSecretsKeyGap`). Omit for self-hosted/local, where the node mints its own
	 * file-tier key and serves it via the `get_secrets_public_key` operation.
	 */
	managedClusterId?: string;
}

function getSecretsPublicKey(params: SecretsPublicKeySource): Promise<SecretsPublicKey> {
	return params.managedClusterId
		? getSecretsPublicKeyFromClusterManager(params.managedClusterId)
		: getSecretsPublicKeyFromNode(params);
}

export function secretsPublicKeyQueryOptions(params: SecretsPublicKeySource) {
	return queryOptions({
		queryKey: [params.entityId, 'get_secrets_public_key', params.managedClusterId ?? 'node'] as const,
		queryFn: () => getSecretsPublicKey(params),
		// The custody key can rotate (kid map), so refresh periodically instead of caching forever.
		// Failure is a state, not a blip: without custody the node simply has no key.
		staleTime: 5 * 60_000,
		retry: false,
		meta: params.managedClusterId ? { isAnswer: isClusterSecretsKeyAnswer } : undefined,
	});
}

async function listSecrets({ instanceClient }: InstanceClientIdConfig): Promise<ListSecretsResponse> {
	const { data } = await instanceClient.post<ListSecretsResponse>('/', { operation: 'list_secrets' });
	return data;
}

export function listSecretsQueryOptions(params: InstanceClientIdConfig) {
	return queryOptions({
		queryKey: [params.entityId, 'list_secrets'] as const,
		queryFn: () => listSecrets(params),
	});
}

export interface SetSecretArgs extends SecretsPublicKeySource {
	name: string;
	value: string;
	/**
	 * Delivery tier. true → materialized onto `process.env` for every component (global); false →
	 * scoped, exposed only to granted components via the `secrets` accessor. Omit to preserve the
	 * stored tier (the backend defaults a brand-new secret to scoped). processEnv and grants are
	 * mutually exclusive — a processEnv secret is global, so it rejects grants.
	 */
	processEnv?: boolean;
	/** Initial grants for a scoped secret (the add flow; edit manages grants via grant/revoke). */
	grants?: string[];
}

/**
 * The cached key, or one read now. Not `ensureQueryData`, which joins a read that is waiting for the connection and
 * would hold the secret until it returns.
 */
async function currentSecretsPublicKey(queryClient: QueryClient, args: SetSecretArgs): Promise<SecretsPublicKey> {
	const { queryKey } = secretsPublicKeyQueryOptions(args);
	const cached = queryClient.getQueryData(queryKey);
	if (cached) {
		return cached;
	}
	const key = await getSecretsPublicKey(args);
	queryClient.setQueryData(queryKey, key);
	return key;
}

async function encryptAndSetSecret(queryClient: QueryClient, args: SetSecretArgs, isRetry: boolean): Promise<{
	name: string;
	kid: string | null;
	created: boolean;
}> {
	// Encrypt against the cluster public key so the plaintext value never leaves the browser. The
	// envelope's sealed kid tells the cluster which key it was encrypted under.
	const { publicKey, fingerprint } = await currentSecretsPublicKey(queryClient, args);
	const envelope = await encryptEnvelope(args.value, publicKey, fingerprint);
	try {
		const { data } = await args.instanceClient.post('/', {
			operation: 'set_secret',
			name: args.name,
			envelope,
			// Only send the tier fields when the caller set them, so a plain value rotation preserves
			// the stored tier (the backend falls back to the existing row otherwise).
			...(args.processEnv !== undefined ? { processEnv: args.processEnv } : {}),
			...(args.grants !== undefined ? { grants: args.grants } : {}),
		});
		return data;
	} catch (error) {
		const failure = operationError(error);
		// A kid mismatch means our cached public key is stale (the custody key rotated). Drop the
		// cached key (a stale entry is still used, so invalidation isn't enough) and
		// re-encrypt once; anything else (or a second mismatch) surfaces to the caller.
		if (!isRetry && failure instanceof SecretsOperationError && isKidMismatchError(failure.message)) {
			queryClient.removeQueries({ queryKey: secretsPublicKeyQueryOptions(args).queryKey });
			return encryptAndSetSecret(queryClient, args, true);
		}
		throw failure;
	}
}

export function useSetSecret() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (args: SetSecretArgs) => encryptAndSetSecret(queryClient, args, false),
		// `variables` holds the plaintext. `reset()` only detaches it: this is what takes it out of the mutation cache.
		gcTime: 0,
	});
}

export interface DeleteSecretArgs extends InstanceClientIdConfig {
	name: string;
}

async function deleteSecret({ instanceClient, name }: DeleteSecretArgs): Promise<{ message: string }> {
	try {
		const { data } = await instanceClient.post('/', { operation: 'delete_secret', name });
		return data;
	} catch (error) {
		throw operationError(error);
	}
}

export function useDeleteSecret() {
	return useMutation({ mutationFn: deleteSecret });
}

export interface GrantSecretArgs extends InstanceClientIdConfig {
	name: string;
	component: string;
}

export interface GrantSecretResponse {
	name: string;
	grants: string[];
	changed: boolean;
}

async function mutateGrant(
	operation: 'grant_secret' | 'revoke_secret',
	{ instanceClient, name, component }: GrantSecretArgs,
): Promise<GrantSecretResponse> {
	try {
		const { data } = await instanceClient.post<GrantSecretResponse>('/', { operation, name, component });
		return data;
	} catch (error) {
		throw operationError(error);
	}
}

export function useGrantSecret() {
	return useMutation({ mutationFn: (args: GrantSecretArgs) => mutateGrant('grant_secret', args) });
}

export function useRevokeSecret() {
	return useMutation({ mutationFn: (args: GrantSecretArgs) => mutateGrant('revoke_secret', args) });
}
