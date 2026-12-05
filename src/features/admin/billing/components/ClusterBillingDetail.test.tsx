/**
 * @vitest-environment jsdom
 */
import { FleetUsageCluster } from '@/features/admin/billing/queries/getFleetUsage';
import { ClusterUsageRegion, UsageValue } from '@/integrations/api/cluster/getClusterUsage';
import { TestProvider } from '@/lib/test/TestProvider';
import { cleanup, render, screen } from '@testing-library/react';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClusterBillingDetail } from './ClusterBillingDetail';

let invoiceRead: () => Promise<unknown> = async () => ({ invoices: [], noAccount: true });
vi.mock('@/features/admin/billing/queries/getClusterInvoices', () => ({
	getClusterInvoicesQueryOptions: (organizationId: string, enabled: boolean) => ({
		queryKey: ['test-invoices', organizationId],
		queryFn: () => invoiceRead(),
		enabled,
		retry: false,
		meta: { reportsOwnFailure: true },
	}),
}));

afterEach(() => {
	cleanup();
	invoiceRead = async () => ({ invoices: [], noAccount: true });
});

const value: UsageValue = { used: 0, limit: 100, unlimited: false, limitKnown: true };
const metrics = Object.fromEntries(
	['reads', 'readBytes', 'writes', 'writeBytes', 'realTimeMessages', 'realTimeBytes', 'cpuTimeHours', 'storageBytes']
		.map((k) => [k, value]),
) as unknown as ClusterUsageRegion['metrics'];

function region(overrides: Partial<ClusterUsageRegion>): ClusterUsageRegion {
	return {
		region: 'Global',
		regionIds: ['global-1'],
		planId: 'fabric-block-level-1',
		planName: null,
		planLevel: null,
		expiresAt: null,
		status: 'active',
		activeBlockCount: 1,
		metrics,
		rateLimits: null,
		resourcesPerInstance: null,
		stripeInvoiceIds: [],
		nonBillableBlockCount: 0,
		uninvoicedBlockCount: 0,
		...overrides,
	};
}

async function mount(...regions: ClusterUsageRegion[]) {
	const usage = {
		clusterId: 'clu-a',
		organizationId: 'org-1',
		name: 'Alpha',
		status: 'RUNNING',
		selfManaged: false,
		renewsAt: null,
		totals: null,
		mostConstrained: null,
		regions,
	} as FleetUsageCluster;
	const result = render(
		<TestProvider>
			<ClusterBillingDetail usage={usage} organizationId="org-1" />
		</TestProvider>,
	);
	// Two passes: one to render, one for the invoice query to settle off its microtask.
	await act(() => null);
	await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
	return result;
}

// The three states come from the per-block record, never from the cluster's current grant: a block's
// stamp says what covered it THEN, which is the only thing that can tell "never" from "not yet".
describe('ClusterBillingDetail invoice state', () => {
	it('says a non-billable history was never invoiced, not that it is pending', async () => {
		await mount(region({ nonBillableBlockCount: 2 }));
		expect(screen.getByText(/2 blocks billed offline or complimentary/)).toBeTruthy();
		expect(screen.queryByText(/awaiting invoice/)).toBeNull();
	});

	it('says a billable block with no invoice is pending', async () => {
		await mount(region({ uninvoicedBlockCount: 1 }));
		expect(screen.getByText(/1 block awaiting invoice/)).toBeTruthy();
		expect(screen.queryByText(/billed offline/)).toBeNull();
	});

	// A cluster converted to paid part-way through has both; picking one would misreport the other.
	it('shows both for a mixed history rather than choosing', async () => {
		await mount(region({ nonBillableBlockCount: 1, uninvoicedBlockCount: 1 }));
		expect(screen.getByText(/1 block billed offline/)).toBeTruthy();
		expect(screen.getByText(/1 block awaiting invoice/)).toBeTruthy();
		expect(screen.getByText(/converted to paid part-way through/)).toBeTruthy();
	});

	it('says nothing extra when every block is invoiced', async () => {
		await mount(region({ stripeInvoiceIds: ['in_1'] }));
		expect(screen.queryByText(/billed offline/)).toBeNull();
		expect(screen.queryByText(/awaiting invoice/)).toBeNull();
		expect(screen.getByText('in_1')).toBeTruthy();
	});
});

describe('ClusterBillingDetail regions', () => {
	// These rows carry no grant, so they can't tell a renewal from a comp's last cycle.
	it('names the block’s expiry without claiming it renews', async () => {
		await mount(region({ expiresAt: '2026-08-12T00:00:00.000Z' }));
		expect(screen.getByText(/^block expires /)).toBeTruthy();
		expect(screen.queryByText(/renews/)).toBeNull();
	});

	// An org region's name is free text, so two regions can share one; their ids tell them apart.
	it('renders two regions that share a name as two rows', async () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		await mount(region({ region: 'US', regionIds: ['us-1'] }), region({ region: 'US', regionIds: ['oreg-a'] }));
		const logged = consoleError.mock.calls.flat().join(' ');
		consoleError.mockRestore();
		expect(screen.getAllByText('US')).toHaveLength(2);
		expect(logged).not.toMatch(/same key/);
	});
});

describe('ClusterBillingDetail invoices', () => {
	const invoice = (currency: string, amountPaid: number) => ({
		id: 'in_1',
		number: 'INV-1',
		currency,
		amountPaid,
		amountDue: amountPaid,
		periodStart: 1_780_000_000,
		periodEnd: 1_782_000_000,
	});
	const invoiced = region({ stripeInvoiceIds: ['in_1'] });

	it('says an organization without a Stripe account has no billing account', async () => {
		await mount(invoiced);
		expect(screen.getByText('no billing account for this organization')).toBeTruthy();
	});

	it('says a failed read failed, rather than that the organization has no billing account', async () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		invoiceRead = async () => {
			throw new Error('Request failed with status code 500');
		};
		await mount(invoiced);
		consoleError.mockRestore();
		expect(screen.getByText("couldn't load this organization's invoices")).toBeTruthy();
		expect(screen.queryByText('no billing account for this organization')).toBeNull();
	});

	it('reads a two-decimal currency in hundredths and a zero-decimal one whole', async () => {
		invoiceRead = async () => ({ invoices: [invoice('usd', 5000)], noAccount: false });
		const first = await mount(invoiced);
		expect(first.container.textContent).toMatch(/50\.00\s+paid/);
		first.unmount();
		invoiceRead = async () => ({ invoices: [invoice('jpy', 5000)], noAccount: false });
		const second = await mount(region({ stripeInvoiceIds: ['in_1'], regionIds: ['global-2'] }));
		expect(second.container.textContent).toMatch(/5,000\s+paid/);
	});

	const listOf = (length: number) =>
		Array.from({ length }, (_, index) => ({ ...invoice('usd', 5000), id: `in_new_${index}` }));

	it('says an invoice past central manager’s cap is older than what was loaded, not missing from Stripe', async () => {
		invoiceRead = async () => ({ invoices: listOf(1000), noAccount: false });
		await mount(invoiced);
		expect(screen.getByText('older than the 1000 newest invoices loaded here')).toBeTruthy();
		expect(screen.queryByText('not found in Stripe')).toBeNull();
	});

	it('says not found in Stripe when a list of Stripe’s old page size came back without it', async () => {
		invoiceRead = async () => ({ invoices: listOf(10), noAccount: false });
		await mount(invoiced);
		expect(screen.getByText('not found in Stripe')).toBeTruthy();
	});

	it('says not found in Stripe when the whole list came back without it', async () => {
		invoiceRead = async () => ({ invoices: [{ ...invoice('usd', 5000), id: 'in_other' }], noAccount: false });
		await mount(invoiced);
		expect(screen.getByText('not found in Stripe')).toBeTruthy();
	});

	it('shows the raw amount for a currency code it cannot format', async () => {
		invoiceRead = async () => ({ invoices: [invoice('not-a-currency', 5000)], noAccount: false });
		const { container } = await mount(invoiced);
		expect(container.textContent).toContain('5000 not-a-currency paid');
	});
});
