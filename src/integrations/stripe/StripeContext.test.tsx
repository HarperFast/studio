/** @vitest-environment jsdom */
import { OFFLINE_MESSAGE, OfflineError } from '@/integrations/api/offlineError';
import { defaultOptions, mutationErrorHandler } from '@/react-query/queryClient';
import { MutationCache, onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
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
	onlineManager.setOnline(true);
});

function mount(organization: object = { id: 'org-1' }) {
	get.mockResolvedValue({ data: organization });
	const client = new QueryClient({
		mutationCache: new MutationCache({ onError: mutationErrorHandler }),
		defaultOptions: { ...defaultOptions, queries: { retry: false } },
	});
	// Already read, as it is by the page the form opens on.
	client.setQueryData(['org-1'], organization);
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

	it('tries again from the failure, and shows the form once that succeeds', async () => {
		post.mockRejectedValueOnce(refusal(503, 'Billing migration pending')).mockResolvedValue({
			data: { clientSecret: 'seti_secret' },
		});
		mount();
		const alert = await screen.findByRole('alert');
		await act(async () => fireEvent.click(alert.querySelector('button')!));
		expect(await screen.findByText('payment form')).toBeTruthy();
		expect(screen.queryByRole('alert')).toBeNull();
		expect(post).toHaveBeenCalledTimes(2);
	});

	it('drops the earlier refusal once the organization has a billing account', async () => {
		post.mockImplementation(async (url: string) => {
			if (url === '/Payment/') { return { data: { clientSecret: 'seti_secret' } }; }
			throw refusal(409, 'The previous billing account is still being removed');
		});
		mount();
		const alert = await screen.findByRole('alert');
		get.mockResolvedValue({ data: { id: 'org-1', stripeId: 'cus_1' } });
		await act(async () => fireEvent.click(alert.querySelector('button')!));
		expect(await screen.findByText('payment form')).toBeTruthy();
		expect(post.mock.calls.filter(([url]) => url === '/StripeAccount/')).toHaveLength(1);
	});

	describe('opened offline', () => {
		beforeEach(() => {
			post.mockReset();
			post.mockRejectedValueOnce(new OfflineError(undefined)).mockResolvedValue({
				data: { clientSecret: 'seti_secret' },
			});
			onlineManager.setOnline(false);
		});
		const reconnect = () => act(async () => onlineManager.setOnline(true));

		it('loads the payment form once the connection is back', async () => {
			mount();
			expect((await screen.findByRole('alert')).textContent).toContain(OFFLINE_MESSAGE);
			await reconnect();
			expect(await screen.findByText('payment form')).toBeTruthy();
			expect(post).toHaveBeenCalledTimes(2);
		});

		it('sends one request when Try again was pressed before the connection came back', async () => {
			mount();
			// Long enough that two retries would each send their own request.
			get.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve({ data: { id: 'org-1' } }), 10)));
			const alert = await screen.findByRole('alert');
			await act(async () => fireEvent.click(alert.querySelector('button')!));
			expect(post).toHaveBeenCalledTimes(1);
			await reconnect();
			expect(await screen.findByText('payment form')).toBeTruthy();
			await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
			expect(post).toHaveBeenCalledTimes(2);
		});

		it('sends nothing for a form that was closed before the connection came back', async () => {
			const { unmount } = mount();
			await screen.findByRole('alert');
			unmount();
			await reconnect();
			await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
			expect(post).toHaveBeenCalledTimes(1);
		});
	});

	it('shows the payment form once the intent is ready', async () => {
		post.mockResolvedValue({ data: { clientSecret: 'seti_secret' } });
		mount();
		expect(await screen.findByText('payment form')).toBeTruthy();
	});
});
