import { AbsolutePath, buildAbsoluteLinkToPage } from '@/lib/urls/buildAbsoluteLinkToPage';

/**
 * Where the Applications editor lives. In cluster context the bare index is the cluster home, so it
 * moves to /apps; instance and local modes keep it at their index. Takes `?open=<project>/<file>`.
 */
export function applicationsPagePath(params: {
	clusterId?: string;
	instanceId?: string;
	organizationId?: string;
}): AbsolutePath {
	return params.clusterId && !params.instanceId
		? buildAbsoluteLinkToPage(params, 'apps')
		: buildAbsoluteLinkToPage(params);
}
