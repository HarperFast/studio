import { useInstanceClientIdParams } from '@/config/useInstanceClient';
import { ClusterSecretsKeySetup } from '@/features/instance/config/secrets/ClusterSecretsKeySetup';
import { grantableComponentNames } from '@/features/instance/config/secrets/grantableComponents';
import { SecretGrantsEditor } from '@/features/instance/config/secrets/SecretGrantsEditor';
import { SecretRow, SecretsManager } from '@/features/instance/secrets/SecretsManager';
import { useSecretsKeySource } from '@/features/instance/secrets/useSecretsKeySource';
import { useInstanceManagePermission, useOrganizationClusterPermissions } from '@/hooks/usePermissions';
import { getComponentsQueryOptions } from '@/integrations/api/instance/applications/getComponents';
import {
	ClusterSecretsKeyGap,
	clusterSecretsKeyGap,
	KEY_DELIVERY_POLL_MS,
	listSecretsQueryOptions,
	SecretMetadata,
	secretsPublicKeyQueryOptions,
	useDeleteSecret,
	useSetSecret,
} from '@/integrations/api/instance/secrets/secrets';
import { isForbiddenError, pollUnlessForbidden } from '@/react-query/pollUnlessForbidden';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useParams } from '@tanstack/react-router';
import { TriangleAlertIcon } from 'lucide-react';
import { useCallback, useMemo, useRef, useState } from 'react';

/**
 * Cluster secrets (the replicated `system.hdb_secret` store, harper#1554 / harper-pro#166):
 * named, envelope-encrypted values managed through the instance operations API and scoped to
 * applications via grants. Values are encrypted in the browser and can never be read back.
 */
export function ConfigSecretsIndex() {
	const navigate = useNavigate();
	const { secretName, organizationId, clusterId }: {
		secretName?: string;
		organizationId?: string;
		clusterId?: string;
	} = useParams({ strict: false });
	const instanceParams = useInstanceClientIdParams();
	const { data, refetch, isFetching } = useQuery(listSecretsQueryOptions(instanceParams));

	// The components the cluster reports feed the grants picker so scoping a secret is a pick, not a
	// retype. Gated on manage permission (same as the overview page); it degrades to a free-text
	// field when unavailable (older Harper, no permission), so a failure here never blocks scoping.
	const canManage = useInstanceManagePermission();
	const { data: componentsTree } = useQuery(getComponentsQueryOptions({ ...instanceParams, enabled: canManage }));
	const grantableComponents = useMemo(() => grantableComponentNames(componentsTree), [componentsTree]);

	const { keySource, known: clusterTierKnown, clusterInfoUnavailable } = useSecretsKeySource(instanceParams);
	// The clusters a key delivery was seen on. While this one is among them, any failed read keeps the poll going: one
	// failed read must not strand the page. Kept per cluster: the route stays mounted across clusters, and a create
	// sent for one can answer after the user has moved to another.
	const [deliveringClusterIds, setDeliveringClusterIds] = useState<ReadonlySet<string>>(new Set());
	const markDelivering = useCallback(
		(id: string) => setDeliveringClusterIds((ids) => ids.has(id) ? ids : new Set(ids).add(id)),
		[],
	);
	const managedClusterId = keySource.managedClusterId;
	const deliverySeen = !!managedClusterId && deliveringClusterIds.has(managedClusterId);
	const publicKeyQuery = useQuery({
		...secretsPublicKeyQueryOptions(keySource),
		enabled: clusterTierKnown,
		refetchInterval: (query) =>
			pollUnlessForbidden(
				managedClusterId && query.state.status === 'error'
					&& (deliverySeen || clusterSecretsKeyGap(query.state.error) === 'delivering')
					? KEY_DELIVERY_POLL_MS
					: false,
			)(query),
	});
	const answeredGap = managedClusterId ? clusterSecretsKeyGap(publicKeyQuery.error) : undefined;
	// A read in flight clears the error of a query with no data. The last answer stands until the next one, so the
	// panel, and a confirmation open in it, stay mounted through a refetch.
	const lastAnswer = useRef<{ clusterId?: string; gap?: ClusterSecretsKeyGap }>({});
	if (!publicKeyQuery.isPending) {
		lastAnswer.current = { clusterId: managedClusterId, gap: answeredGap };
	}
	const reportedGap = publicKeyQuery.isPending && lastAnswer.current.clusterId === managedClusterId
		? lastAnswer.current.gap
		: answeredGap;
	// A 404 only ends the delivery when it is a fresh answer with no read running or waiting: one still out, or one
	// cached from before the create, may predate it. A disabled query reports nothing stale, so it must be enabled too.
	const settledWithoutKey = answeredGap === 'missing' && publicKeyQuery.fetchStatus === 'idle'
		&& clusterTierKnown && !publicKeyQuery.isStale;
	if (managedClusterId && reportedGap === 'delivering' && !deliverySeen) {
		markDelivering(managedClusterId);
	} else if (managedClusterId && deliverySeen && (publicKeyQuery.isSuccess || settledWithoutKey)) {
		setDeliveringClusterIds((ids) => new Set([...ids].filter((id) => id !== managedClusterId)));
	}
	// Through a read in flight too, which clears the error of a query with no data. Not after a 403: the poll has
	// stopped there, so the notice would promise a check that never comes.
	const stillChecking = deliverySeen && !publicKeyQuery.isSuccess && !isForbiddenError(publicKeyQuery.error);
	const keyGap = reportedGap ?? (stillChecking ? 'delivering' : undefined);
	const { update: canUpdateCluster } = useOrganizationClusterPermissions(organizationId, clusterId);

	const secrets = data?.secrets;
	const rows = useMemo<SecretRow[]>(
		() =>
			(secrets ?? []).map((secret) => ({
				name: secret.name,
				processEnv: secret.processEnv,
				warning: warningFor(secret, data),
			})),
		[secrets, data],
	);
	const selectedName = useMemo(() => secrets?.find((s) => s.name === secretName)?.name, [secrets, secretName]);

	const onSelectName = useCallback(
		(next: string | undefined) => {
			const parts = [secretName ? '..' : '', next].filter(Boolean);
			void navigate({ to: parts.join('/') });
		},
		[navigate, secretName],
	);

	const { mutateAsync: setSecret, reset: resetSetSecret } = useSetSecret();
	const { mutateAsync: deleteSecret } = useDeleteSecret();

	const onSet = useCallback(
		async (name: string, value: string, options?: { processEnv?: boolean; grants?: string[] }) => {
			try {
				await setSecret({ ...keySource, name, value, processEnv: options?.processEnv, grants: options?.grants });
			} finally {
				// Drop the plaintext `value` that lingers in the mutation's `variables` after the call.
				resetSetSecret();
			}
			await refetch();
		},
		[setSecret, resetSetSecret, keySource, refetch],
	);

	const onDelete = useCallback(async (name: string) => {
		await deleteSecret({ ...instanceParams, name });
		await refetch();
	}, [deleteSecret, instanceParams, refetch]);

	return (
		<>
			{clusterInfoUnavailable
				? (
					<p className="flex items-start gap-2 text-sm text-muted-foreground border border-amber-500/50 rounded-md p-3 mb-4">
						<TriangleAlertIcon className="size-4 text-amber-500 shrink-0 mt-0.5" />
						<span>
							Secrets are read-only right now: this cluster's info couldn't be loaded, so its secret custody is unknown.
							Refresh once cluster info is available.
						</span>
					</p>
				)
				: keyGap && managedClusterId
				? (
					<ClusterSecretsKeySetup
						key={managedClusterId}
						gap={keyGap}
						clusterId={managedClusterId}
						canUpdate={canUpdateCluster}
						onDelivering={markDelivering}
					/>
				)
				: publicKeyQuery.isError && (
					<p className="flex items-start gap-2 text-sm text-muted-foreground border border-amber-500/50 rounded-md p-3 mb-4">
						<TriangleAlertIcon className="size-4 text-amber-500 shrink-0 mt-0.5" />
						<span>
							Secrets are read-only right now: this cluster has no secrets key, so values can't be encrypted. Key
							custody is provided by the Harper secret-custody component — once it's active, refresh this page.
						</span>
					</p>
				)}
			<SecretsManager
				rows={rows}
				isFetching={isFetching}
				onRefresh={refetch}
				canManage={publicKeyQuery.isSuccess}
				selectedName={selectedName}
				onSelectName={onSelectName}
				nameHeader="Secret"
				delivery={true}
				docsLink={
					<a
						className="inline-block underline text-sm text-muted-foreground hover:text-foreground"
						href="https://docs.harper.fast/reference/v5/security/secrets"
						target="_blank"
						rel="noreferrer"
					>
						Secrets Docs
					</a>
				}
				grantableComponents={grantableComponents}
				addDescription="The value is encrypted in your browser against the cluster's secrets key — plaintext never reaches the API, the operation log, or disk. It can be replaced or deleted, but never read back."
				editDescription="The current value can't be shown — it's stored encrypted. Enter a new value to replace it, adjust how applications read it, or delete the secret."
				valueDescription="Encrypted client-side before it leaves this page."
				onSet={onSet}
				onDelete={onDelete}
				renderEditExtras={(name) => {
					const secret = secrets?.find((s) => s.name === name);
					return (
						secret && (
							<SecretGrantsEditor
								key={secret.name}
								name={secret.name}
								initialGrants={secret.grants}
								components={grantableComponents}
								onChanged={() => void refetch()}
							/>
						)
					);
				}}
			/>
		</>
	);
}

/** A per-row caution for stored secrets that may not decrypt at load time. */
function warningFor(secret: SecretMetadata, data: { custody_fingerprint: string | null } | undefined) {
	// Without custody there is no key identity to compare against — every row would "mismatch".
	if (!data?.custody_fingerprint) {
		return undefined;
	}
	if (!secret.kid_matches_custody) {
		return "Encrypted under a different key than the cluster's current secrets key — it may fail to decrypt at load time. Set a new value to re-encrypt.";
	}
	if (secret.unverified) {
		return 'Stored without key-identity verification.';
	}
	return undefined;
}
