/**
 * Grants editor for one secret, shown inside the edit dialog. A secret is only materialized into
 * the environment of components listed in its grants, so this is where a stored secret actually
 * gets scoped to applications. Grant/revoke apply immediately (they are their own operations, not
 * part of the value form). The target application is chosen through the shared
 * ComponentGrantCombobox, seeded with the components the cluster reports.
 */
import { useInstanceClientIdParams } from '@/config/useInstanceClient';
import { ComponentGrantCombobox } from '@/features/instance/secrets/ComponentGrantCombobox';
import { GrantedApplications } from '@/features/instance/secrets/GrantedApplications';
import { useGrantSecret, useRevokeSecret } from '@/integrations/api/instance/secrets/secrets';
import { describeError, shouldToastOwnFailure } from '@/react-query/queryClient';
import { useCallback, useState } from 'react';
import { toast } from 'sonner';

export function SecretGrantsEditor({
	name,
	initialGrants,
	components,
	onChanged,
}: {
	name: string;
	initialGrants: string[];
	/** Component names the cluster reports, offered as picker suggestions (empty → free text). */
	components: string[];
	/** Called after a successful grant/revoke so the list view can refresh its metadata. */
	onChanged?: () => void;
}) {
	const instanceParams = useInstanceClientIdParams();
	const { mutateAsync: grantSecret, isPending: isGranting } = useGrantSecret();
	const { mutateAsync: revokeSecret, isPending: isRevoking } = useRevokeSecret();
	const busy = isGranting || isRevoking;

	// The mutation responses carry the resulting grants, so the chips track server truth.
	const [grants, setGrants] = useState(initialGrants);

	const onGrant = useCallback(async (target: string) => {
		try {
			const response = await grantSecret({ ...instanceParams, name, component: target });
			setGrants(response.grants);
			onChanged?.();
		} catch (error) {
			if (shouldToastOwnFailure(error)) {
				toast.error(describeError(error).message);
			}
			// Rethrow so the combobox keeps the typed text for a retry instead of clearing it.
			throw error;
		}
	}, [grantSecret, instanceParams, name, onChanged]);

	const onRevokeClick = useCallback(async (target: string) => {
		try {
			const response = await revokeSecret({ ...instanceParams, name, component: target });
			setGrants(response.grants);
			onChanged?.();
		} catch (error) {
			if (shouldToastOwnFailure(error)) {
				toast.error(describeError(error).message);
			}
		}
	}, [revokeSecret, instanceParams, name, onChanged]);

	return (
		<GrantedApplications
			description={
				<>
					Only granted applications can read this secret through the <code className="font-mono">secrets</code>{' '}
					accessor. Changes apply immediately.
				</>
			}
			grants={grants}
			onRemove={(granted) => void onRevokeClick(granted)}
			removeLabel="Revoke"
			disabled={busy}
		>
			<ComponentGrantCombobox
				components={components}
				granted={grants}
				onAdd={onGrant}
				disabled={busy}
				actionLabel="Grant"
			/>
		</GrantedApplications>
	);
}
