import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/buttonVariants';
import { isOperationsProxyRefused, isStoppedOrTransitioning } from '@/components/ui/utils/badgeStatus';
import { useInstanceClient } from '@/config/useInstanceClient';
import { authStore } from '@/features/auth/store/authStore';
import { containerActionsForStatus } from '@/features/cluster/containerActionsForStatus';
import { DownInstanceConnectHelp } from '@/features/cluster/DownInstanceConnectHelp';
import { signOutOfInstance } from '@/features/cluster/signOutOfInstance';
import { useInstanceAuth, useStaffPermission } from '@/hooks/useAuth';
import { useOrganizationClusterInstancePermissions } from '@/hooks/usePermissions';
import { Instance } from '@/integrations/api/api.patch';
import { cn } from '@/lib/cn';
import { buildAbsoluteLinkToPage } from '@/lib/urls/buildAbsoluteLinkToPage';
import { getOperationsUrlForInstance } from '@/lib/urls/getOperationsUrlForInstance';
import { Link, useParams } from '@tanstack/react-router';
import { Cable, KeyIcon, LoaderCircleIcon, LogOut, Route } from 'lucide-react';
import { useCallback, useMemo } from 'react';

const connectButton = cn(
	buttonVariants({ variant: 'outline', size: 'sm' }),
	'border border-emerald-700/25 bg-emerald-50 text-emerald-900 hover:bg-emerald-100 dark:border-emerald-400/25 dark:bg-emerald-400/10 dark:text-emerald-200 dark:hover:bg-emerald-400/20',
);
const secondaryBorder = 'border border-border dark:border-white/15';
const secondaryButton = cn(buttonVariants({ variant: 'outline', size: 'sm' }), secondaryBorder);

export function InstanceLogInCell(
	{ isSelfManaged, instance }: { readonly isSelfManaged: boolean; readonly instance: Instance },
) {
	const { user: instanceUser, isLoading: instanceAuthIsLoading } = useInstanceAuth(instance.id);
	const { organizationId, clusterId }: { organizationId?: string; clusterId?: string } = useParams({ strict: false });
	const instanceHref = buildAbsoluteLinkToPage({ organizationId, clusterId, instanceId: instance.id });
	const signInHref = buildAbsoluteLinkToPage({ organizationId, clusterId, instanceId: instance.id }, 'sign-in');
	const operationsUrl = useMemo(() => getOperationsUrlForInstance(instance), [instance]);
	const instanceClient = useInstanceClient({ operationsUrl });
	const { update } = useOrganizationClusterInstancePermissions();
	const canFabricConnect = useStaffPermission('cluster:connectReadOnly') || update;
	const isFabricConnect = authStore.checkForFabricConnect(instance.id);

	const onSignOutClick = useCallback(async () => {
		await signOutOfInstance({ instance, instanceClient });
	}, [instance, instanceClient]);

	const isDown = isOperationsProxyRefused(instance.status) && containerActionsForStatus(instance.status).start;
	if (operationsUrl && isDown && canFabricConnect && !isSelfManaged) {
		return <DownInstanceConnectHelp key={instance.id} instance={instance} />;
	}

	// A stopped / mid-transition instance, or one without an address yet, isn't reachable — you can't
	// connect or sign in — so show a neutral placeholder instead of the perpetual spinner (which is meant
	// for instances coming up).
	if (!operationsUrl || isDown || isStoppedOrTransitioning(instance.status)) {
		return <span className="text-muted-foreground text-sm">—</span>;
	}

	if (
		instanceAuthIsLoading || !instance.status
		|| !['CLONE_READY', 'RUNNING', 'UPDATED', 'PENDING_UPGRADE'].includes(instance.status)
	) {
		return <LoaderCircleIcon className="animate-spin" color="gray" />;
	}

	if (!instanceUser || isFabricConnect) {
		return (
			<span className="flex flex-wrap gap-2">
				{canFabricConnect && !isSelfManaged && (
					<Link
						to={instanceHref}
						className={connectButton}
						aria-label={`Fabric Connect to ${instance.name} instance`}
						title="Connect to this instance through the Host Manager proxy."
					>
						<Route aria-hidden="true" /> Fabric Connect
					</Link>
				)}
				<Link
					to={signInHref}
					className={canFabricConnect && !isSelfManaged ? secondaryButton : connectButton}
					aria-label={`Sign in to ${instance.name} instance`}
					title={`Sign in to ${instance.name} instance`}
				>
					<KeyIcon aria-hidden="true" /> Direct Sign In
				</Link>
			</span>
		);
	}

	return (
		<span className="flex flex-wrap gap-2">
			<Link
				to={instanceHref}
				className={connectButton}
				aria-label={`Go to ${instance.name} instance`}
				title={`Go to ${instance.name} instance`}
			>
				<Cable aria-hidden="true" /> Direct Connect
			</Link>
			<Button
				variant="outline"
				size="sm"
				className={cn(secondaryBorder, 'hover:text-red')}
				aria-label={`Sign out from ${instance.name} instance`}
				title={`Sign out from ${instance.name} instance`}
				onClick={onSignOutClick}
			>
				<LogOut aria-hidden="true" /> Direct Sign Out
			</Button>
		</span>
	);
}
