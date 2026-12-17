/**
 * @vitest-environment jsdom
 */
import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AxiosError } from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { post } = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock('@/config/apiClient', () => ({ apiClient: { post } }));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }));
vi.mock('@/hooks/useAuth', () => ({ useCloudAuth: () => ({ user: { firstname: 'Ada', lastname: 'Lovelace' } }) }));
vi.mock('@/features/auth/store/authStore', () => ({ authStore: { reloadUser: vi.fn() }, OverallAppSignIn: 'app' }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), dismiss: vi.fn() } }));

import { mutationErrorHandler } from '@/react-query/queryClient';
import { toast } from 'sonner';
import { NewOrgForm } from './NewOrgForm';

const reason = 'The subdomain www is reserved. Please choose another.';
function refusedAsReserved(): AxiosError {
	return {
		isAxiosError: true,
		message: 'Request failed with status code 400',
		response: { status: 400, data: { type: 'error:ClientError', code: 'ClientError', title: reason, status: 400 } },
	} as AxiosError;
}

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

describe('NewOrgForm — a refused subdomain', () => {
	it("shows central manager's reason when it refuses the subdomain as reserved", async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		post.mockRejectedValue(refusedAsReserved());
		render(
			<QueryClientProvider
				client={new QueryClient({
					mutationCache: new MutationCache({ onError: mutationErrorHandler }),
					defaultOptions: { mutations: { retry: false } },
				})}
			>
				<NewOrgForm />
			</QueryClientProvider>,
		);
		fireEvent.change(screen.getByLabelText('Subdomain'), { target: { value: 'www' } });
		fireEvent.click(screen.getByRole('button', { name: /Create organization/ }));

		await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
		expect(post).toHaveBeenCalledWith('/Organization/', expect.objectContaining({ subdomain: 'www' }));
		expect(vi.mocked(toast.error).mock.calls[0][1]).toEqual(expect.objectContaining({ description: reason }));
	});
});
