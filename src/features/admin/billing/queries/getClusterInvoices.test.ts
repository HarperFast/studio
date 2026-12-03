import { AxiosError, AxiosHeaders } from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getClusterInvoices } from './getClusterInvoices';

const getStripeInvoices = vi.hoisted(() => vi.fn());
vi.mock('@/integrations/stripe/useGetStripeInvoices', () => ({ getStripeInvoices }));

const refused = (status: number) =>
	new AxiosError('refused', undefined, undefined, undefined, {
		status,
		statusText: '',
		data: null,
		headers: {},
		config: { headers: new AxiosHeaders() },
	});

afterEach(() => getStripeInvoices.mockReset());

describe('getClusterInvoices', () => {
	it.each([403, 404])('reads a %s as an organization with no billing account', async (status) => {
		getStripeInvoices.mockRejectedValue(refused(status));
		expect(await getClusterInvoices('org-1')).toEqual({ invoices: [], noAccount: true });
	});

	it('rejects on any other failure, so it is never reported as a missing billing account', async () => {
		getStripeInvoices.mockRejectedValue(refused(500));
		await expect(getClusterInvoices('org-1')).rejects.toThrow('refused');
		getStripeInvoices.mockRejectedValue(new Error('timeout'));
		await expect(getClusterInvoices('org-1')).rejects.toThrow('timeout');
	});
});
