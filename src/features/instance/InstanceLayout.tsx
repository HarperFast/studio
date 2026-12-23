import { Loading } from '@/components/Loading';
import { isLocalStudio } from '@/config/constants';
import { authStore, OverallAppSignIn } from '@/features/auth/store/authStore';
import { ClusterExpiryStrip } from '@/features/cluster/components/ClusterExpiryStrip';
import { InstanceNavBar } from '@/features/instance/InstanceNavBar';
import { RestartingNotice } from '@/features/restart/RestartingNotice';
import { useInstanceAuth } from '@/hooks/useAuth';
import { useChatPermission } from '@/hooks/usePermissions';
import { publishHeightAs } from '@/lib/publishHeightAs';
import { Outlet, useParams } from '@tanstack/react-router';
import { Fragment, lazy, Suspense } from 'react';

// The chat widget pulls in the AI SDK and motion. It's a floating overlay that
// isn't needed on first paint, so load it lazily to keep both off the initial
// bundle; a null fallback is fine while its chunk fetches.
const FloatingChat = lazy(() =>
	import('./applications/components/Chat/FloatingChat').then((m) => ({ default: m.FloatingChat }))
);

// PROTOTYPE: the component-pages scenario switcher, on the dev server only. Gated where it is declared, not
// only where it renders: a production build keeps any `lazy()` it can reach, and so would still emit the
// panel's chunk with the demo components in it, though nothing ever loads it.
const PrototypePanel = import.meta.env.DEV
	? lazy(() => import('./extensions/prototype/PrototypePanel').then((m) => ({ default: m.PrototypePanel })))
	: undefined;

// The Applications editor is fixed below the sub-nav, and would otherwise draw over these notices.
export const NOTICES_HEIGHT_VAR = '--instance-notices-height';
const publishNoticesHeight = publishHeightAs(NOTICES_HEIGHT_VAR);

export function InstanceLayout() {
	const { instanceId, clusterId }: { instanceId?: string; clusterId?: string } = useParams({ strict: false });
	const canChat = useChatPermission();
	const { isLoading: isSignInLoading, user } = useInstanceAuth();
	const entityId = isLocalStudio ? OverallAppSignIn : instanceId ?? clusterId;

	// What is mounted holds clients with its sign-in's credential, so it goes when that ends (the guard is about to
	// redirect or reconnect) and mounts again for a new one.
	if (!isSignInLoading && !user) {
		return <Loading className="fixed z-50 translate-1/2" />;
	}

	return (
		<Fragment key={entityId && authStore.getSignInRevision(entityId)}>
			<div className="studio-subnav fixed top-20 w-full z-39 h-12 px-4 lg:px-12 bg-violet-50 border-b border-violet-100 dark:bg-grey-700 dark:border-none">
				<InstanceNavBar />
			</div>
			<div className="mt-32 min-h-[calc(100vh-(--spacing(32))-var(--notification-banner-height))]">
				<div ref={publishNoticesHeight}>
					<ClusterExpiryStrip />
					<RestartingNotice
						entityId={entityId}
						clusterId={clusterId}
						noun={isLocalStudio || instanceId ? 'instance' : 'cluster'}
						className="px-4 pt-4 md:px-12"
					/>
				</div>
				<Outlet />
			</div>
			{!isLocalStudio && canChat && (
				<Suspense fallback={null}>
					<FloatingChat />
				</Suspense>
			)}
			{PrototypePanel && (
				<Suspense fallback={null}>
					<PrototypePanel />
				</Suspense>
			)}
		</Fragment>
	);
}
