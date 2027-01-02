import { applicationsPagePath } from '@/features/instance/applications/applicationsPagePath';
import { useStudioConfiguration } from '@/features/instance/extensions/useStudioExtensions';
import { useInstanceOperationAccess } from '@/hooks/useInstanceOperationPermission';
import { AbsolutePath } from '@/lib/urls/buildAbsoluteLinkToPage';
import { useParams } from '@tanstack/react-router';

/**
 * Where a link opens an app in the Applications editor (with `?open=<app>`), or undefined when it shouldn't: the
 * editor sends a role without `get_components` to Databases, and a cluster that hides Applications is kept out of
 * it (where Applications is the index, the index goes to the landing page, dropping `?open=`). Until the cluster's
 * configuration arrives nobody knows whether it hides it.
 */
export function useApplicationsEditorPath(): AbsolutePath | undefined {
	const params: { organizationId?: string; clusterId?: string; instanceId?: string } = useParams({ strict: false });
	const canBrowse = useInstanceOperationAccess('get_components') === true;
	const { configuration, isPending } = useStudioConfiguration();
	return canBrowse && !isPending && configuration.navigation.applications !== 'hidden'
		? applicationsPagePath(params)
		: undefined;
}
