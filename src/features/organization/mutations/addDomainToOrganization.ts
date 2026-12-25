import { apiClient } from '@/config/apiClient';
import { useMutation } from '@tanstack/react-query';
import z from 'zod';

export const DOMAIN_REQUIRED_MESSAGE = 'Enter a domain name.';

export const AddOrganizationDomainSchema = z.object({
	domain: z.string().trim().min(1, DOMAIN_REQUIRED_MESSAGE),
	organizationId: z.string(),
});

export async function onAddDomainToOrganizationSubmit(formData: z.infer<typeof AddOrganizationDomainSchema>) {
	// TODO: API does not describe this endpoint.
	const { data } = await apiClient.post('/Domain/' as any, formData);
	return data;
}

export function useAddDomainToOrganization() {
	return useMutation({
		mutationFn: (formData: z.infer<typeof AddOrganizationDomainSchema>) => onAddDomainToOrganizationSubmit(formData),
		meta: { skipGlobalErrorToast: true },
	});
}
