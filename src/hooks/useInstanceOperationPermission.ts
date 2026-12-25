import { useInstanceClientIdParams } from '@/config/useInstanceClient';
import { checkInstanceOperationAllowed } from '@/hooks/checkOperationPermission';
import { useInstanceAuth } from '@/hooks/useAuth';
import { getRegistrationInfoQueryOptions } from '@/integrations/api/instance/status/getRegistrationInfo';
import { useQuery } from '@tanstack/react-query';

/** The instance's version as {@link checkInstanceOperationAllowed} takes it: `undefined` while loading, `null` if unread. */
export function useInstanceOperationVersion(): string | null | undefined {
	const registrationInfo = useQuery(getRegistrationInfoQueryOptions(useInstanceClientIdParams()));
	return registrationInfo.data
		? registrationInfo.data.version || null
		: registrationInfo.isError
		? null
		: undefined;
}

function useCheckInstanceOperation(): (operation: string) => boolean | undefined {
	const { user } = useInstanceAuth(useInstanceClientIdParams().entityId);
	const version = useInstanceOperationVersion();
	return (operation) => checkInstanceOperationAllowed(user?.role?.permission, operation, version);
}

/** `undefined` while the answer is loading, for a caller that must wait rather than deny. */
export function useInstanceOperationAccess(operation: string): boolean | undefined {
	const checkOperation = useCheckInstanceOperation();
	return checkOperation(operation);
}

/** False until the operation is known to be allowed, so it is safe as a query's `enabled`. */
export function useInstanceOperationPermission(operation: string): boolean {
	return useInstanceOperationAccess(operation) === true;
}

/** Like {@link useInstanceOperationPermission}, but false until every operation is known to be allowed. */
export function useInstanceOperationsPermission(operations: readonly [string, ...string[]]): boolean {
	const checkOperation = useCheckInstanceOperation();
	return operations.every((operation) => checkOperation(operation) === true);
}
