/** @vitest-environment jsdom */
import { mutationErrorHandler } from '@/react-query/queryClient';
import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('@/config/apiClient', () => ({ apiClient: { get, post, put: vi.fn() } }));
vi.mock('@tanstack/react-router', () => ({ useParams: () => ({ organizationId: 'org-1' }) }));
vi.mock('@/integrations/stripe/stripePromise', () => ({ stripePromise: () => null }));
vi.mock('@stripe/react-stripe-js', () => ({ Elements: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), dismiss: vi.fn() } }));

import { toast } from 'sonner';
import { StripeWrapper } from './StripeContext';

const refusal = (status: number, title: string) => ({
	isAxiosError: true,
	message: `Request failed with status code ${status}`,
	response: { status, data: { code: 'ClientError', title, status } },
});

beforeEach(() => {
	vi.stubEnv('VITE_PUBLIC_STRIPE_KEY', 'pk_test');
	vi.spyOn(console, 'error').mockImplementation(() => {});
	get.mockResolvedValue({ data: { id: 'org-1' } });
});
afterEach(() => {
	cleanup();
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

function mount() {
	const client = new QueryClient({
		mutationCache: new MutationCache({ onError: mutationErrorHandler }),
		defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
	});
	return render(
		<QueryClientProvider client={client}>
			<StripeWrapper>
				<p>payment form</p>
			</StripeWrapper>
		</QueryClientProvider>,
	);
}

describe('StripeWrapper', () => {
	// central manager refuses a new billing account while the organization's previous one is still being removed.
	it('says why the payment form cannot load instead of spinning', async () => {
		post.mockRejectedValue(refusal(409, 'The previous billing account is still being removed'));
		mount();
		const alert = await screen.findByRole('alert');
		expect(alert.textContent).toContain('The previous billing account is still being removed');
		expect(alert.textContent).toContain('Try again in a few minutes.');
		expect(toast.error).not.toHaveBeenCalled();
	});

	it('shows the payment form once the intent is ready', async () => {
		post.mockResolvedValue({ data: { clientSecret: 'seti_secret' } });
		mount();
		expect(await screen.findByText('payment form')).toBeTruthy();
	});
});
