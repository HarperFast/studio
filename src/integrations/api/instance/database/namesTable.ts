import type { InstanceClientIdConfig } from '@/config/instanceClientConfig';

export function namesTable(entityId: InstanceClientIdConfig['entityId'], databaseName: string, tableName: string) {
	return (mutation: { state: { variables: unknown } }) => {
		const variables = mutation.state.variables as
			| { entityId?: unknown; databaseName?: unknown; tableName?: unknown }
			| undefined;
		return variables?.entityId === entityId
			&& variables.databaseName === databaseName
			&& variables.tableName === tableName;
	};
}
