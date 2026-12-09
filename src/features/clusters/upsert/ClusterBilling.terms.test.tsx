/**
 * @vitest-environment jsdom
 */
import { ClusterBilling } from '@/features/clusters/upsert/ClusterBilling';
import { SchemaPlan } from '@/integrations/api/api.gen';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/features/organization/queries/getOrganizationQuery', () => ({
	getOrganizationQueryOptions: () => ({
		queryKey: ['org-terms'],
		queryFn: async () => ({
			id: 'org-1',
			type: 'UNRESTRICTED',
			clusters: [{ id: 'clu-contract', commercialSource: null }, { id: 'clu-paid', commercialSource: 'purchased' }],
		}),
	}),
}));
vi.mock('@/features/organization/billing/paymentMethod/PaymentMethodsDisplay', () => ({
	PaymentMethodsDisplay: () => <div>payment method</div>,
}));
vi.mock('@/components/ContactUs', () => ({ ContactUs: () => <span>Contact us</span> }));

afterEach(cleanup);

function renderStep(clusterId?: string, props: Partial<Parameters<typeof ClusterBilling>[0]> = {}) {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	return render(
		<QueryClientProvider client={client}>
			<ClusterBilling
				clusterId={clusterId}
				isPending={false}
				onGoBackToDetails={() => {}}
				onSaveStateForBillingRedirect={() => {}}
				organizationId="org-1"
				selectedPlan={undefined}
				{...props}
			/>
		</QueryClientProvider>,
	);
}

describe('ClusterBilling in an unrestricted organization', () => {
	it('reminds a contracted cluster of its contract', async () => {
		renderStep('clu-contract');
		expect(await screen.findByText(/billed at your contracted rate/)).toBeTruthy();
	});

	it('does the same for a new cluster', async () => {
		renderStep();
		expect(await screen.findByText(/billed at your contracted rate/)).toBeTruthy();
	});

	it('takes the paid cluster through billing instead', async () => {
		renderStep('clu-paid');
		await screen.findByRole('button', { name: /Edit Cluster/ });
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(screen.queryByText(/billed at your contracted rate/)).toBeNull();
	});
});

describe('ClusterBilling while the submit is in flight', () => {
	const dedicated = { deploymentType: 'dedicated' } as SchemaPlan;
	const submitButton = () => screen.getByRole('button', { name: /Create New Cluster/ });

	it('spins the submit button and says the dedicated hosts are being set up', async () => {
		renderStep(undefined, { isPending: true, selectedPlan: dedicated });
		expect(await screen.findByText(/Setting up dedicated hosts/)).toBeTruthy();
		expect(submitButton().querySelector('.animate-spin')).toBeTruthy();
	});

	it('spins without the hosts note for any other plan', async () => {
		renderStep(undefined, { isPending: true, selectedPlan: { deploymentType: 'colocated' } as SchemaPlan });
		await screen.findByRole('button', { name: /Create New Cluster/ });
		expect(submitButton().querySelector('.animate-spin')).toBeTruthy();
		expect(screen.queryByText(/Setting up dedicated hosts/)).toBeNull();
	});
});

describe('ClusterBilling when keeping a comp’s plan', () => {
	// Without a Stripe key a dev build bypasses billing and shows no terms.
	beforeEach(() => vi.stubEnv('VITE_PUBLIC_STRIPE_KEY', 'pk_test_terms'));
	afterEach(() => vi.unstubAllEnvs());

	it('charges nothing before the comp ends, and renews from that day', async () => {
		renderStep('clu-paid', {
			paidFrom: new Date(2027, 2, 15, 12),
			selectedPlan: { planLimits: { expirationMonths: 1 } } as SchemaPlan,
		});
		expect(await screen.findByRole('button', { name: /Keep this plan/ })).toBeTruthy();
		const terms = screen.getByRole('heading', { name: 'Billing terms' }).parentElement!.textContent;
		expect(terms).toContain('nothing is charged before March 15');
		expect(terms).toContain('on the 15th of each month');
		expect(terms).not.toContain('charged today');
		expect(terms).not.toContain('Scaling up');
	});
});
