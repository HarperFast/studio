import { apiClient } from '@/config/apiClient';
import { configurationQueryKey } from '@/features/admin/configuration/queries/getConfiguration';
import { AdminConfigurationEntry } from '@/integrations/api/api.patch';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { toast } from 'sonner';

export type UpdateConfigurationInput = { name: string; value: unknown; expected: unknown };

/** Central-manager refuses a key this account may not change. */
export async function updateConfiguration({ name, value, expected }: UpdateConfigurationInput): Promise<void> {
	const path = `/Admin/Configuration/${encodeURIComponent(name)}` as '/Admin/Configuration/{name}';
	const changed = () =>
		new Error(`${name} was changed by someone else after you opened it. Reopen it to edit the current value.`);
	// A central manager without central-manager#1054 ignores `expected` and writes unconditionally, so the re-read
	// stays as the check there. With it, the server compares inside the write and answers 409 on a mismatch; that
	// narrows the race to one transaction on one node rather than closing it.
	const { data } = await apiClient.get(path);
	const current = (data as unknown as AdminConfigurationEntry | null)?.value ?? null;
	if (JSON.stringify(current) !== JSON.stringify(expected ?? null)) { throw changed(); }
	try {
		await apiClient.patch(path, { value, expected: expected ?? null });
	} catch (error) {
		if (isValueChanged(error)) { throw changed(); }
		throw error;
	}
}

function isValueChanged(error: unknown): boolean {
	return isAxiosError(error) && error.response?.status === 409
		&& (error.response.data as { error?: unknown } | undefined)?.error === 'valueChanged';
}

export function useUpdateConfigurationMutation() {
	const queryClient = useQueryClient();
	return useMutation<void, Error, UpdateConfigurationInput>({
		mutationFn: updateConfiguration,
		onSuccess: (_data, { name }) => {
			toast.success(`${name} updated`);
		},
		onSettled: () => {
			void queryClient.invalidateQueries({ queryKey: configurationQueryKey });
		},
	});
}
