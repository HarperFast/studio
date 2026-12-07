import { useInstanceClientIdParams } from '@/config/useInstanceClient';
import { applicationsPagePath } from '@/features/instance/applications/applicationsPagePath';
import { declaringSchemaFiles } from '@/features/instance/databases/functions/describedTable';
import {
	getSchemaTableFilesQueryOptions,
	SchemaFile,
} from '@/features/instance/databases/functions/schemaRelationships';
import { useStudioConfiguration } from '@/features/instance/extensions/useStudioExtensions';
import { useInstanceOperationAccess } from '@/hooks/useInstanceOperationPermission';
import { AbsolutePath } from '@/lib/urls/buildAbsoluteLinkToPage';
import { useQuery } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';

export interface SchemaFileLinks {
	files: readonly SchemaFile[];
	label: 'Edit Schema' | 'View Schema';
	applicationsPath: AbsolutePath;
}

const NO_FILES: readonly SchemaFile[] = Object.freeze([]);

export function useSchemaFileLinks(databaseName: string, tableName: string): SchemaFileLinks {
	const params: { organizationId?: string; clusterId?: string; instanceId?: string } = useParams({ strict: false });
	const instanceParams = useInstanceClientIdParams();
	// A cluster that hides Applications sends its index to the landing page, which would drop `?open=`, and
	// until its configuration arrives nobody knows whether it does.
	const { configuration, isPending } = useStudioConfiguration();
	const linkable = !isPending && configuration.navigation.applications !== 'hidden';
	const canRead = useInstanceOperationAccess('get_component_file') === true;
	const { data } = useQuery(getSchemaTableFilesQueryOptions({ ...instanceParams, enabled: canRead && linkable }));
	const canEdit = useInstanceOperationAccess('set_component_file') === true;
	return {
		files: linkable ? declaringSchemaFiles(data, databaseName, tableName) : NO_FILES,
		label: canEdit ? 'Edit Schema' : 'View Schema',
		applicationsPath: applicationsPagePath(params),
	};
}
