import type { EntityMenuItem } from '@/components/ui/entityMenu';
import { isOperationsProxyRefused } from '@/components/ui/utils/badgeStatus';
import { useInstanceClient, useInstanceClientIdParams } from '@/config/useInstanceClient';
import { authStore } from '@/features/auth/store/authStore';
import { containerActionsForStatus } from '@/features/cluster/containerActionsForStatus';
import { getClusterInfoQueryOptions } from '@/features/cluster/queries/getClusterInfoQuery';
import { signOutOfInstance } from '@/features/cluster/signOutOfInstance';
import { SafeModeConfirmDialog } from '@/features/clusters/components/SafeModeConfirmDialog';
import { isStartBlocked } from '@/features/clusters/lib/grantExpiry';
import { calculateInstanceFQDN } from '@/features/clusters/upsert/lib/calculateInstanceFQDN';
import { useInstanceAuth, useStaffPermission } from '@/hooks/useAuth';
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard';
import { useInstanceContainerOps } from '@/hooks/useInstanceContainerOps';
import { useContainerOpsPermission, useOrganizationClusterInstancePermissions } from '@/hooks/usePermissions';
import { Instance } from '@/integrations/api/api.patch';
import {
	getStatusQueryOptions,
	getSystemStatusById,
	supportsGetStatus,
} from '@/integrations/api/instance/status/getStatus';
import { useSetStatus } from '@/integrations/api/instance/status/setStatus';
import { excludeFalsy } from '@/lib/arrays/excludeFalsy';
import { buildAbsoluteLinkToPage } from '@/lib/urls/buildAbsoluteLinkToPage';
import { getInstanceAddress, getOperationsUrlForInstance } from '@/lib/urls/getOperationsUrlForInstance';
import { useQuery } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import {
	ClipboardIcon,
	LifeBuoyIcon,
	LogInIcon,
	LogOutIcon,
	PlayIcon,
	RotateCwIcon,
	Route,
	ServerIcon,
	ShieldCheckIcon,
	ShieldXIcon,
	SquareIcon,
} from 'lucide-react';
import { type ReactNode, useCallback, useMemo, useState } from 'react';

const READY_STATUSES = ['CLONE_READY', 'RUNNING', 'UPDATED', 'PENDING_UPGRADE'];

/**
 * The shared action list for an instance, rendered both as the row's right-click
 * context menu and its "…" dropdown. Mirrors the inline actions in
 * {@link InstanceLogInCell} (connect / sign in / sign out) and
 * {@link InstanceStatusCell} (rotation), plus copy helpers.
 *
 * `enabled` gates the availability status query so it only runs while a menu is
 * open — wrapping every row otherwise fires a status request per instance.
 */
export function useInstanceMenuItems(
	instance: Instance,
	isSelfManaged: boolean,
	enabled: boolean,
): { items: EntityMenuItem[]; dialog: ReactNode } {
	const { user: instanceUser } = useInstanceAuth(instance.id);
	// Both callers render under the cluster route, so this reuses that cached query rather than
	// threading a flag through InstanceActionsMenu and InstanceRowContextMenu.
	const { organizationId, clusterId }: { organizationId?: string; clusterId?: string } = useParams({ strict: false });
	const { data: cluster } = useQuery(getClusterInfoQueryOptions(clusterId, false));
	// Same rule as the cluster card and ClusterStateMenu, keyed on the server's own gate.
	const startBlocked = isStartBlocked(cluster ?? {});
	const instanceHref = buildAbsoluteLinkToPage({ organizationId, clusterId, instanceId: instance.id });
	const signInHref = buildAbsoluteLinkToPage({ organizationId, clusterId, instanceId: instance.id }, 'sign-in');
	const operationsUrl = useMemo(() => getOperationsUrlForInstance(instance), [instance]);
	const instanceClient = useInstanceClient({ operationsUrl });
	const { update: canManage } = useOrganizationClusterInstancePermissions();
	const canReadOnlyConnect = useStaffPermission('cluster:connectReadOnly');
	const canRunContainerOps = useContainerOpsPermission();
	const isFabricConnect = authStore.checkForFabricConnect(instance.id);

	const statusParams = useInstanceClientIdParams({ operationsUrl, instanceId: instance.id, forceFabricConnect: true });
	const statusSupported = supportsGetStatus(instance.version);
	const { data: statusResponse } = useQuery(
		getStatusQueryOptions(
			statusParams,
			enabled && canManage && !!operationsUrl && !isOperationsProxyRefused(instance.status) && statusSupported,
		),
	);
	const systemStatus = getSystemStatusById(statusResponse, 'availability') || 'Unknown';
	const isAvailable = systemStatus === 'Available';
	const isUnavailable = systemStatus === 'Unavailable';
	const { mutate: setStatus, isPending: isSettingStatus } = useSetStatus();
	const { run: runContainerOp, isPending: isContainerOpPending } = useInstanceContainerOps(instance);
	// Safe mode is jargon for a recovery action that drops user apps/components — explain it at the
	// point of use, same as the cluster path. Both safe-mode entries route through one dialog.
	const [safeModeAction, setSafeModeAction] = useState<'start' | 'restart' | null>(null);

	const fqdn = getInstanceAddress(instance);
	const apiUrl = fqdn
		? calculateInstanceFQDN({
			secure: instance.operationsApiSecure ? 'true' : 'false',
			port: instance.operationsApiPort,
			fqdn,
		})
		: '';
	const [onCopyFqdn, onCopyApiUrl] = useCopyToClipboard(fqdn ?? '', apiUrl);

	const onSignOut = useCallback(async () => {
		await signOutOfInstance({ instance, instanceClient });
	}, [instance, instanceClient]);

	const isReady = !!operationsUrl && !!instance.status && READY_STATUSES.includes(instance.status);
	const isDirectlyLoggedIn = !!instanceUser && !isFabricConnect;
	const hasAuth = isReady;
	const hasCopy = !!fqdn;
	const hasRotation = canManage && isReady && statusSupported && (isAvailable || isUnavailable);

	// Container lifecycle ops (stop/start/restart) — distinct from the proxied Harper "restart".
	// Hidden mid-transition (the instances poll reveals the resting state and the actions reappear).
	// Self-hosted clusters have no managed container lifecycle (Harper doesn't control their
	// runtime), so the group is hidden for them. Only Start dies with the plan or a failed payment:
	// central-manager refuses it with a 402, while Restart and Stop stay on the way down.
	const available = containerActionsForStatus(instance.status);
	const containerActions = startBlocked ? { ...available, start: false } : available;
	const hasContainerOps = canRunContainerOps
		&& !isSelfManaged
		&& (containerActions.start || containerActions.restart || containerActions.stop);

	const actions: EntityMenuItem[] = [
		hasAuth && isDirectlyLoggedIn && {
			key: 'direct-connect',
			to: instanceHref,
			icon: <ServerIcon className="text-green" />,
			label: 'Direct Connect',
		},
		hasAuth && isDirectlyLoggedIn && {
			key: 'direct-sign-out',
			onClick: onSignOut,
			variant: 'destructive' as const,
			icon: <LogOutIcon />,
			label: 'Direct Sign Out',
		},
		hasAuth && !isDirectlyLoggedIn && (canManage || canReadOnlyConnect) && !isSelfManaged && {
			key: 'fabric-connect',
			to: instanceHref,
			icon: <Route aria-hidden="true" className="text-green" />,
			label: 'Fabric Connect',
		},
		hasAuth && !isDirectlyLoggedIn && {
			key: 'direct-sign-in',
			to: signInHref,
			icon: <LogInIcon />,
			label: 'Direct Sign In',
		},

		hasAuth && hasCopy && { type: 'separator' as const, key: 'copy-sep' },
		hasCopy && { key: 'copy-fqdn', onClick: onCopyFqdn, icon: <ClipboardIcon />, label: 'Copy Instance FQDN' },
		hasCopy && { key: 'copy-api', onClick: onCopyApiUrl, icon: <ClipboardIcon />, label: 'Copy API URL' },

		(hasAuth || hasCopy) && hasRotation && { type: 'separator' as const, key: 'rotation-sep' },
		hasRotation && isAvailable && {
			key: 'out-of-rotation',
			variant: 'destructive' as const,
			disabled: isSettingStatus,
			onClick: () => setStatus({ ...statusParams, id: 'availability', status: 'Unavailable' }),
			icon: <ShieldXIcon />,
			label: 'Bring out of rotation',
		},
		hasRotation && isUnavailable && {
			key: 'into-rotation',
			disabled: isSettingStatus,
			onClick: () => setStatus({ ...statusParams, id: 'availability', status: 'Available' }),
			icon: <ShieldCheckIcon />,
			label: 'Bring back into rotation',
		},

		(hasAuth || hasCopy || hasRotation) && hasContainerOps && { type: 'separator' as const, key: 'container-sep' },
		hasContainerOps && {
			type: 'label' as const,
			key: 'container-label',
			className: 'text-gray-600 text-xs',
			label: 'Container',
		},
		hasContainerOps && containerActions.start && {
			key: 'container-start',
			disabled: isContainerOpPending,
			onClick: () => void runContainerOp('start', { safeMode: false }),
			icon: <PlayIcon />,
			label: 'Start',
		},
		hasContainerOps && containerActions.start && {
			key: 'container-start-safe',
			disabled: isContainerOpPending,
			onClick: () => setSafeModeAction('start'),
			icon: <LifeBuoyIcon />,
			label: 'Start in safe mode',
		},
		hasContainerOps && containerActions.restart && {
			key: 'container-restart',
			disabled: isContainerOpPending,
			onClick: () => void runContainerOp('restart', { safeMode: false }),
			icon: <RotateCwIcon />,
			label: 'Restart',
		},
		hasContainerOps && containerActions.restart && {
			key: 'container-restart-safe',
			disabled: isContainerOpPending,
			onClick: () => setSafeModeAction('restart'),
			icon: <LifeBuoyIcon />,
			label: 'Restart in safe mode',
		},
		hasContainerOps && containerActions.stop && {
			key: 'container-stop',
			variant: 'destructive' as const,
			disabled: isContainerOpPending,
			onClick: () => void runContainerOp('stop'),
			icon: <SquareIcon />,
			label: 'Stop',
		},
	].filter(excludeFalsy);

	const dialog = (
		<SafeModeConfirmDialog
			open={safeModeAction !== null}
			setOpen={(isOpen) => {
				if (!isOpen) { setSafeModeAction(null); }
			}}
			action={safeModeAction ?? 'restart'}
			targetName={instance.name ?? instance.id}
			scope="instance"
			isPending={isContainerOpPending}
			onConfirm={() => {
				const action = safeModeAction;
				setSafeModeAction(null);
				if (action) {
					void runContainerOp(action, {
						safeMode: true,
						label: action === 'start' ? 'Starting in safe mode' : 'Restarting in safe mode',
					});
				}
			}}
		/>
	);

	if (!actions.length) {
		return { items: [], dialog };
	}

	return {
		items: [
			{ type: 'label', key: 'label', className: 'text-gray-600 text-xs', label: 'Options' },
			{ type: 'separator', key: 'label-sep' },
			...actions,
		],
		dialog,
	};
}
