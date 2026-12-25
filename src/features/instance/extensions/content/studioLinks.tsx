import type { StudioLink } from '@/features/instance/extensions/manifest';
import { type ResolvedStudioLink, resolveStudioLink } from '@/features/instance/extensions/studioLink';
import { useExtensionPermission } from '@/features/instance/extensions/useStudioExtensions';
import { useInstanceOperationVersion } from '@/hooks/useInstanceOperationPermission';
import { useParams } from '@tanstack/react-router';
import { createContext, type ReactNode, useCallback, useContext } from 'react';

type ResolveStudioLink = (link: StudioLink) => ResolvedStudioLink;

const StudioLinks = createContext<ResolveStudioLink>(() => ({
	blocked: 'Studio can open this only from a component page.',
}));

/** Resolves a page's links for its viewer, so the sections that draw them need neither the route nor the version. */
export function StudioLinkProvider({ application, children }: { application: string; children: ReactNode }) {
	const { organizationId, clusterId, instanceId }: {
		organizationId?: string;
		clusterId?: string;
		instanceId?: string;
	} = useParams({ strict: false });
	const permission = useExtensionPermission();
	const version = useInstanceOperationVersion();
	const resolve = useCallback<ResolveStudioLink>(
		(link) => resolveStudioLink(link, { organizationId, clusterId, instanceId, application, permission, version }),
		[organizationId, clusterId, instanceId, application, permission, version],
	);
	return <StudioLinks value={resolve}>{children}</StudioLinks>;
}

export function useResolveStudioLink(): ResolveStudioLink {
	return useContext(StudioLinks);
}
