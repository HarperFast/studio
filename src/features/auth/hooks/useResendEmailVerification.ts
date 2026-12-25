import { apiClient } from '@/config/apiClient';
import { useMutation } from '@tanstack/react-query';

export type ResendEmailVerificationRequest = {
	email: string;
	flow?: string;
};

type ResendVerificationEmailResponse = {
	email: string;
};

const onResendEmailVerificationSubmit = async ({
	email,
	flow,
}: ResendEmailVerificationRequest): Promise<ResendVerificationEmailResponse> => {
	// TODO: The OpenAPI request body for this endpoint isn't very descriptive.
	const { data } = await apiClient.post<ResendEmailVerificationRequest>('/ResendVerificationEmail/', {
		email,
		...(flow ? { flow } : {}),
	});
	return data;
};

export function useResendEmailVerification() {
	return useMutation<ResendVerificationEmailResponse, Error, ResendEmailVerificationRequest>({
		mutationFn: onResendEmailVerificationSubmit,
	});
}
