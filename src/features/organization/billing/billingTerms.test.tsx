/**
 * @vitest-environment jsdom
 */
import { Invoices } from '@/features/organization/billing/invoices/Invoices';
import { PaymentMethodsDisplay } from '@/features/organization/billing/paymentMethod/PaymentMethodsDisplay';
import { queryErrorHandler } from '@/react-query/queryClient';
import { QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
	organization: {} as Record<string, unknown>,
	canManage: true,
	invoiceFetches: 0,
	invoiceError: undefined as unknown,
	toastError: vi.fn(),
}));

vi.mock('@tanstack/react-router', () => ({ useParams: () => ({ organizationId: 'org-1' }) }));
vi.mock('@/hooks/usePermissions', () => ({
	useOrganizationBillingPermissions: () => ({ view: true, manage: state.canManage }),
}));
vi.mock('@/features/organization/queries/getOrganizationQuery', () => ({
	getOrganizationQueryOptions: () => ({
		queryKey: ['org', state.organization],
		queryFn: async () => state.organization,
	}),
}));
vi.mock('@/features/organization/billing/paymentMethod/AddNewPaymentMethod', () => ({
	AddNewPaymentMethod: () => <div>card form</div>,
}));
vi.mock('@/config/apiClient', () => ({
	apiClient: {
		get: async () => {
			state.invoiceFetches += 1;
			if (state.invoiceError) { throw state.invoiceError; }
			return { data: [] };
		},
	},
}));
vi.mock('sonner', () => ({ toast: { error: state.toastError, dismiss: vi.fn() } }));
vi.mock('@/components/ContactUs', () => ({ ContactUs: () => <span>Contact us</span> }));

afterEach(() => {
	cleanup();
	state.canManage = true;
	state.invoiceFetches = 0;
	state.invoiceError = undefined;
	state.toastError.mockReset();
});

function renderWith(organization: Record<string, unknown>, node: ReactNode) {
	state.organization = organization;
	const client = new QueryClient({
		queryCache: new QueryCache({ onError: queryErrorHandler }),
		defaultOptions: { queries: { retry: false } },
	});
	const page = (content: ReactNode) => <QueryClientProvider client={client}>{content}</QueryClientProvider>;
	const view = render(page(node));
	return {
		...view,
		show: (changed: Record<string, unknown>, content: ReactNode) => {
			state.organization = changed;
			client.setQueryData(['org', changed], changed);
			view.rerender(page(content));
		},
	};
}

const contracted = { id: 'org-1', type: 'UNRESTRICTED', clusters: [{ id: 'clu-a', commercialSource: null }] };
const withPaidCluster = {
	...contracted,
	stripeId: 'cus_1',
	clusters: [{ id: 'clu-a', commercialSource: null }, { id: 'clu-b', commercialSource: 'purchased' }],
};

describe('card screen', () => {
	// Switch to paid is refused without a card on file, so the card has to be addable before any cluster is paid.
	it('lets a billing manager of an unrestricted organization add a card before any cluster is paid', async () => {
		renderWith(contracted, <PaymentMethodsDisplay />);
		expect(await screen.findByText(/charged only for a cluster your account team moves onto paid terms/)).toBeTruthy();
		expect(screen.getByText('card form')).toBeTruthy();
	});

	it('shows a member of an unrestricted organization with no paid cluster what it always has', async () => {
		state.canManage = false;
		renderWith(contracted, <PaymentMethodsDisplay />);
		expect(await screen.findByText(/We don.t currently show your payment methods/)).toBeTruthy();
		expect(screen.queryByText('card form')).toBeNull();
	});

	it('keeps a card added early from a member until a cluster is on paid terms', async () => {
		state.canManage = false;
		renderWith(
			{ ...contracted, stripeId: 'cus_1', billing: { paymentMethod: { brand: 'visa', last4: '4242' } } },
			<PaymentMethodsDisplay />,
		);
		expect(await screen.findByText(/We don.t currently show your payment methods/)).toBeTruthy();
		expect(screen.queryByText(/ending in 4242/)).toBeNull();
	});

	it('lets an unrestricted organization with a paid cluster manage its card, saying what it is charged for', async () => {
		renderWith(withPaidCluster, <PaymentMethodsDisplay />);
		expect(await screen.findByText(/charged only for a cluster your account team moves onto paid terms/)).toBeTruthy();
		expect(screen.getByText('card form')).toBeTruthy();
	});

	it('keeps the contract message for a member who cannot add a card', async () => {
		state.canManage = false;
		renderWith(withPaidCluster, <PaymentMethodsDisplay />);
		expect(await screen.findByText(/We don.t currently show your payment methods/)).toBeTruthy();
		expect(screen.queryByText('card form')).toBeNull();
	});

	it('says nothing about a contract to a self-service organization', async () => {
		renderWith({ id: 'org-1', type: 'SELF_SERVICE', clusters: [] }, <PaymentMethodsDisplay />);
		await waitFor(() => expect(screen.getByText('card form')).toBeTruthy());
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(screen.queryByText(/billed by your contract/)).toBeNull();
	});
});

describe('invoice screen', () => {
	it('keeps the contract message, and fetches nothing, while no cluster is on paid terms', async () => {
		renderWith(contracted, <Invoices />);
		expect(await screen.findByText(/We don.t currently show your invoices/)).toBeTruthy();
		expect(state.invoiceFetches).toBe(0);
	});

	it('shows Stripe invoices once a cluster of the organization is on paid terms', async () => {
		renderWith(withPaidCluster, <Invoices />);
		await waitFor(() => expect(state.invoiceFetches).toBe(1));
		expect(await screen.findByText(/Your invoices will be shown here/)).toBeTruthy();
	});

	it('asks for no invoices once the card is removed, and says why there are none', async () => {
		renderWith({ ...withPaidCluster, stripeId: null }, <Invoices />);
		expect(await screen.findByText(/no payment method on file, so there are no invoices to show/)).toBeTruthy();
		expect(state.invoiceFetches).toBe(0);
	});

	it('says the same, with no error, when the billing account went after the organization was read', async () => {
		state.invoiceError = Object.assign(new Error('No billing account found'), { response: { status: 404 } });
		renderWith(withPaidCluster, <Invoices />);
		expect(await screen.findByText(/no payment method on file, so there are no invoices to show/)).toBeTruthy();
		expect(state.toastError).not.toHaveBeenCalled();
	});

	it('asks again for the next billing account', async () => {
		state.invoiceError = Object.assign(new Error('No billing account found'), { response: { status: 404 } });
		const { show } = renderWith(withPaidCluster, <Invoices />);
		await screen.findByText(/no payment method on file/);

		state.invoiceError = undefined;
		show({ ...withPaidCluster, stripeId: 'cus_2' }, <Invoices />);
		expect(await screen.findByText(/Your invoices will be shown here/)).toBeTruthy();
		expect(state.invoiceFetches).toBe(2);
	});

	it('still reports invoices that could not be read', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		state.invoiceError = Object.assign(new Error('Stripe is down'), { response: { status: 500 } });
		renderWith(withPaidCluster, <Invoices />);
		await waitFor(() => expect(state.toastError).toHaveBeenCalled());
		expect(screen.queryByText(/no payment method on file/)).toBeNull();
	});
});
