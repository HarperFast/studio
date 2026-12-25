// @vitest-environment jsdom
import { apiClient } from '@/config/apiClient';
import { mutationErrorHandler, queryErrorHandler } from '@/react-query/queryClient';
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	CHANGE_REQUEST_ID,
	createRequestFixture,
	type FakeCentralManager,
	installFakeCentralManager,
	NEW_CLUSTER_ID,
	ORGANIZATION_ID,
	updateRequestFixture,
} from './changeRequestTestHelpers';

const state = vi.hoisted(() => ({
	params: { organizationId: '', changeRequestId: '' },
	canManageBilling: true,
	paymentMethodsShown: vi.fn(),
	toastError: vi.fn(),
}));

vi.mock('@tanstack/react-router', () => {
	const useParams = () => state.params;
	return {
		useParams,
		Link: ({ to, params, children }: { to: string; params?: Record<string, string>; children: ReactNode }) => (
			<a href={to.replace(/\$(\w+)/g, (_, name: string) => params?.[name] ?? '')}>{children}</a>
		),
	};
});
vi.mock('@/components/SubNavSimpleLayout', () => ({
	SubNavSimpleLayout: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
vi.mock('@/hooks/usePermissions', () => ({
	useOrganizationPermissions: () => ({ update: state.canManageBilling, remove: false }),
}));
// Stripe's form needs Stripe; the page's part is which billing UI it shows and what it does around it.
vi.mock('@/features/organization/billing/paymentMethod/PaymentMethodsDisplay', () => ({
	PaymentMethodsDisplay: (props: {
		onSaveStateForBillingRedirect?: (redirecting: boolean) => void;
		onReplacingPaymentMethod?: (replacing: boolean) => void;
	}) => {
		state.paymentMethodsShown(props);
		return (
			<div data-testid="payment-methods">
				<button type="button" onClick={() => props.onSaveStateForBillingRedirect?.(true)}>Authorize with bank</button>
				<button type="button" onClick={() => props.onReplacingPaymentMethod?.(true)}>Replace card</button>
			</div>
		);
	},
}));
vi.mock('sonner', () => ({ toast: { error: state.toastError, success: vi.fn(), warning: vi.fn() } }));

import { ChangeRequestPage } from './ChangeRequestPage';

const originalAdapter = apiClient.defaults.adapter;
let cm: FakeCentralManager;
const REQUEST_URL = `/ClusterChangeRequest/${CHANGE_REQUEST_ID}`;

beforeEach(() => {
	cm = installFakeCentralManager();
	state.params = { organizationId: ORGANIZATION_ID, changeRequestId: CHANGE_REQUEST_ID };
	state.canManageBilling = true;
	sessionStorage.clear();
	// Without a key, a dev build skips payment altogether, as the cluster form does.
	vi.stubEnv('VITE_PUBLIC_STRIPE_KEY', 'pk_test_studio');
	vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
	cleanup();
	apiClient.defaults.adapter = originalAdapter;
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	state.paymentMethodsShown.mockReset();
	state.toastError.mockReset();
});

function open(record?: Record<string, unknown>) {
	if (record) {
		cm.requests.set(CHANGE_REQUEST_ID, record);
	}
	const client = new QueryClient({
		queryCache: new QueryCache({ onError: queryErrorHandler }),
		mutationCache: new MutationCache({ onError: mutationErrorHandler }),
	});
	render(
		<QueryClientProvider client={client}>
			<ChangeRequestPage />
		</QueryClientProvider>,
	);
	return client;
}

const button = (name: RegExp | string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const queryButton = (name: RegExp | string) => screen.queryByRole('button', { name });
const click = (name: RegExp | string) => act(async () => void fireEvent.click(button(name)));

describe('a pending change request', () => {
	it('shows nothing about the change until central-manager answers', async () => {
		const held: (() => void)[] = [];
		const adapter = apiClient.defaults.adapter as (config: unknown) => Promise<unknown>;
		apiClient.defaults.adapter = (config) =>
			new Promise((resolve) => {
				held.push(() => resolve(adapter(config)));
			}) as never;
		open(createRequestFixture());

		expect(screen.getByLabelText('Loading the change request')).toBeTruthy();
		expect(screen.queryByText('shop')).toBeNull();
		expect(screen.queryByText(/\$240/)).toBeNull();
		expect(queryButton(/Approve/)).toBeNull();

		await act(async () => held.forEach((answer) => answer()));
		await screen.findByText('shop');
	});

	it('shows a new cluster, its regions and its monthly price, with Approve and Cancel', async () => {
		open(createRequestFixture());

		await screen.findByRole('heading', { name: 'Create a cluster' });
		expect(screen.getByText('shop')).toBeTruthy();
		expect(screen.getByText('5.4.2')).toBeTruthy();
		expect(screen.getByText('us-east')).toBeTruthy();
		expect(screen.getByText('Pro, 2 instances')).toBeTruthy();
		expect(screen.getByLabelText('Price summary').textContent).toContain('240');
		expect(screen.getByText(/Billed as \$2,880\.00 every 12 months/)).toBeTruthy();
		expect(screen.getByText(/this request expires/)).toBeTruthy();
		expect(button('Approve and pay').disabled).toBe(false);
		expect(button('Cancel change').disabled).toBe(false);
	});

	it('shows a scale-up as each region now and after, and the price it replaces', async () => {
		open(updateRequestFixture());

		await screen.findByRole('heading', { name: 'Change a cluster' });
		const rows = screen.getAllByRole('row').map((row) => row.textContent);
		expect(rows).toEqual([
			'RegionNowAfter',
			'us-eastPro, 2 instancesPro, 4 instances',
			'eu-westNonePro, 2 instances',
		]);
		expect(screen.getByText('Now $240.00/mo')).toBeTruthy();
	});

	it('says a contracted rate when central-manager sends one, and needs no card', async () => {
		cm.organization = { ...cm.organization, billing: undefined };
		open(createRequestFixture({ price: { contractedRate: true }, hasPaymentMethod: true }));

		await screen.findByText('Billed at your contracted rate.');
		expect(screen.queryByTestId('payment-methods')).toBeNull();
		expect(button('Approve').disabled).toBe(false);
	});

	it('says why the last approval was refused, and offers the card form after a 402', async () => {
		cm.organization = { ...cm.organization, billing: undefined };
		open(createRequestFixture({ hasPaymentMethod: false, error: 'A payment method is required', errorStatus: 402 }));

		await screen.findByText("The last approval didn't go through: A payment method is required");
		expect(screen.getByTestId('payment-methods')).toBeTruthy();
	});

	it('reads an enterprise price, which has no amounts, as a contracted rate, and approves it with no body', async () => {
		cm.organization = { ...cm.organization, type: 'ENTERPRISE', billing: undefined };
		const enterprisePrice = { currency: 'USD', contractedRate: true, regions: [], note: 'Contracted rate' };
		open(createRequestFixture({ price: enterprisePrice, hasPaymentMethod: true }));

		await screen.findByText('Billed at your contracted rate.');
		expect(screen.queryByTestId('payment-methods')).toBeNull();
		await click('Approve');

		await screen.findByRole('heading', { name: 'Your cluster is being created' });
		expect(cm.approveBodies).toEqual([undefined]);
	});
});

describe('approving', () => {
	it('applies the change, then links to the new cluster and sends the person back to their agent', async () => {
		open(createRequestFixture());
		await screen.findByText('shop');

		await click('Approve and pay');

		await screen.findByRole('heading', { name: 'Your cluster is being created' });
		expect(cm.calls).toContainEqual({ method: 'POST', url: `${REQUEST_URL}/approve` });
		expect(screen.getByText('You can go back to your agent; it will see this change.')).toBeTruthy();
		expect(screen.getByRole('link', { name: 'Open the cluster' }).getAttribute('href'))
			.toBe(`/${ORGANIZATION_ID}/${NEW_CLUSTER_ID}`);
		expect(queryButton(/Approve/)).toBeNull();
		// Its progress, from the new cluster's own record.
		await waitFor(() => expect(cm.calls).toContainEqual({ method: 'GET', url: `/Cluster/${NEW_CLUSTER_ID}` }));
	});

	it('shows no progress, and no toast, to someone who may not read the new cluster', async () => {
		open(createRequestFixture());
		await screen.findByText('shop');
		cm.failNext('GET', `/Cluster/${NEW_CLUSTER_ID}`, { status: 403 });

		await click('Approve and pay');

		await screen.findByRole('heading', { name: 'Your cluster is being created' });
		await waitFor(() => expect(cm.calls).toContainEqual({ method: 'GET', url: `/Cluster/${NEW_CLUSTER_ID}` }));
		await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
		expect(state.toastError).not.toHaveBeenCalled();
		expect(screen.getByText('You can go back to your agent; it will see this change.')).toBeTruthy();
	});

	it('keeps a 403 on the progress bar’s own poll quiet too', async () => {
		open(createRequestFixture());
		await screen.findByText('shop');
		const clusterReads = () => cm.calls.filter(({ url }) => url === `/Cluster/${NEW_CLUSTER_ID}`).length;

		await click('Approve and pay');
		await waitFor(() => expect(clusterReads()).toBe(1));
		// Access is withdrawn after the bar has loaded; its next poll is refused.
		cm.failNext('GET', `/Cluster/${NEW_CLUSTER_ID}`, { status: 403 });

		await waitFor(() => expect(clusterReads()).toBe(2), { timeout: 4_000 });
		await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
		expect(state.toastError).not.toHaveBeenCalled();
	}, 10_000);

	it('links a scale-up to the cluster’s scaling page, which shows the update', async () => {
		open(updateRequestFixture());
		await screen.findByText('eu-west');

		await click('Approve and pay');

		await screen.findByRole('heading', { name: 'Your cluster is being updated' });
		expect(screen.getByRole('link', { name: 'View the update' }).getAttribute('href'))
			.toBe(`/${ORGANIZATION_ID}/clu-existing0000001/scaling`);
	});

	it('names the monthly price on screen, so central-manager charges only what the person saw', async () => {
		open(createRequestFixture());
		await screen.findByText('shop');

		await click('Approve and pay');

		await screen.findByRole('heading', { name: 'Your cluster is being created' });
		expect(cm.approveBodies).toEqual([{ expectedMonthlyUsd: 240 }]);
	});

	it('names no price for a free change', async () => {
		open(createRequestFixture({ price: { monthlyUsd: 0 } }));
		await screen.findByText('Free');

		await click('Approve');

		await screen.findByRole('heading', { name: 'Your cluster is being created' });
		expect(cm.approveBodies).toEqual([undefined]);
	});

	it('shows the new price when it changed since it was shown, and approves only once it is seen', async () => {
		open(createRequestFixture());
		await screen.findByText('shop');
		cm.requests.get(CHANGE_REQUEST_ID)!.price = { monthlyUsd: 300, termMonths: 12, termUsd: 3600 };

		await click('Approve and pay');

		await screen.findByText('The price has changed to $300 a month since it was shown; review it again');
		await waitFor(() => expect(screen.getByLabelText('Price summary').textContent).toContain('300'));
		expect(cm.requests.get(CHANGE_REQUEST_ID)!.status).toBe('PENDING');

		await click('Approve and pay');

		await screen.findByRole('heading', { name: 'Your cluster is being created' });
		expect(cm.approveBodies).toEqual([{ expectedMonthlyUsd: 240 }, { expectedMonthlyUsd: 300 }]);
	});

	it("won't offer to approve a billed change central-manager can't price, nor ask for a card toward it", async () => {
		open(createRequestFixture({ price: { monthlyUsd: null, termMonths: null }, hasPaymentMethod: false }));

		await screen.findByText(/has no price it can show for this change/);
		expect(button(/Approve/).disabled).toBe(true);
		expect(button('Cancel change').disabled).toBe(false);
		expect(screen.queryByTestId('payment-methods')).toBeNull();
		expect(button('Approve')).toBeTruthy();
	});

	it('shows the change being applied while central-manager reports it so, and follows it', async () => {
		cm.approveOutcome = 'APPLYING';
		open(createRequestFixture());
		await screen.findByText('shop');

		await click('Approve and pay');

		await screen.findByRole('heading', { name: 'Applying the change…' });
		cm.requests.get(CHANGE_REQUEST_ID)!.status = 'APPLIED';
		cm.requests.get(CHANGE_REQUEST_ID)!.result = { clusterId: NEW_CLUSTER_ID };
		await screen.findByRole('heading', { name: 'Your cluster is being created' }, { timeout: 4_000 });
	});

	it('shows why the change failed when central-manager could not apply it', async () => {
		cm.approveOutcome = 'FAILED';
		open(createRequestFixture());
		await screen.findByText('shop');

		await click('Approve and pay');

		await screen.findByRole('heading', { name: "The change didn't go through" });
		expect(screen.getByText(/The plan is no longer offered in us-east\./)).toBeTruthy();
	});

	it('says so inline, never as a toast, and reads the request again when the answer is lost', async () => {
		open(createRequestFixture());
		await screen.findByText('shop');
		cm.failNext('POST', `${REQUEST_URL}/approve`, 'network');
		// The approve reached central-manager; only its answer was lost.
		cm.requests.get(CHANGE_REQUEST_ID)!.status = 'APPLIED';
		cm.requests.get(CHANGE_REQUEST_ID)!.result = { clusterId: NEW_CLUSTER_ID };

		await click('Approve and pay');

		await screen.findByRole('heading', { name: 'Your cluster is being created' });
		expect(state.toastError).not.toHaveBeenCalled();
	});

	it('explains a refusal and offers Approve again while the request still waits', async () => {
		open(createRequestFixture());
		await screen.findByText('shop');
		cm.failNext('POST', `${REQUEST_URL}/approve`, { status: 402, data: { title: 'Payment method required' } });

		await click('Approve and pay');

		await screen.findByText('Payment method required');
		expect(button('Approve and pay').disabled).toBe(false);
		expect(state.toastError).not.toHaveBeenCalled();
		// An expected answer, not a fault, so it isn't reported.
		expect(console.error).not.toHaveBeenCalled();
	});

	it('keeps both buttons off until the page has read where a refused request stands', async () => {
		open(createRequestFixture());
		await screen.findByText('shop');
		cm.failNext('POST', `${REQUEST_URL}/approve`, { status: 409 });
		cm.requests.get(CHANGE_REQUEST_ID)!.status = 'CANCELLED';
		let release!: () => void;
		const adapter = apiClient.defaults.adapter as (config: { url?: string; method?: string }) => Promise<unknown>;
		apiClient.defaults.adapter =
			((config: { url?: string; method?: string }) =>
				config.url === REQUEST_URL && config.method === 'get'
					? new Promise((resolve) => {
						release = () => resolve(adapter(config) as never);
					})
					: adapter(config)) as typeof apiClient.defaults.adapter;

		await click('Approve and pay');
		await waitFor(() => expect(release).toBeDefined());

		expect(button('Approve and pay').disabled).toBe(true);
		expect(button('Cancel change').disabled).toBe(true);
		await act(async () => release());
		await screen.findByRole('heading', { name: 'This change request was cancelled' });
	});

	it('fails an answer it cannot read, and shows where the request stands', async () => {
		open(createRequestFixture());
		await screen.findByText('shop');
		cm.failNext('POST', `${REQUEST_URL}/approve`, { status: 200, data: { surprise: true } });
		cm.requests.get(CHANGE_REQUEST_ID)!.status = 'APPLIED';
		cm.requests.get(CHANGE_REQUEST_ID)!.result = { clusterId: NEW_CLUSTER_ID };

		await click('Approve and pay');

		await screen.findByRole('heading', { name: 'Your cluster is being created' });
	});

	it('shows the card form after a 402, even for a change priced as free', async () => {
		open(createRequestFixture({ price: { monthlyUsd: 0 } }));
		await screen.findByText('Free');
		expect(screen.queryByTestId('payment-methods')).toBeNull();
		cm.failNext('POST', `${REQUEST_URL}/approve`, { status: 402 });

		await click('Approve');

		await screen.findByText('Refused with 402');
		expect(screen.getByTestId('payment-methods')).toBeTruthy();
	});

	// A working card doesn't settle this one, so "needs a payment method" would send the customer the wrong way.
	it('shows central-manager’s reason for a 402 that is about an unpaid invoice, not the card', async () => {
		open(updateRequestFixture());
		await screen.findByText('eu-west');
		cm.failNext('POST', `${REQUEST_URL}/approve`, {
			status: 402,
			data: { title: 'The organization has an unpaid invoice. Pay it before changing plans.' },
		});

		await click('Approve and pay');

		await screen.findByText('The organization has an unpaid invoice. Pay it before changing plans.');
		expect(screen.queryByText(/needs a payment method that works/)).toBeNull();
	});

	it('falls back to its own words when the refusal carries no reason', async () => {
		open(updateRequestFixture());
		await screen.findByText('eu-west');
		cm.failNext('POST', `${REQUEST_URL}/approve`, { status: 402, data: { code: 'ClientError', title: '' } });

		await click('Approve and pay');

		await screen.findByText('Harper Fabric needs a payment method that works before it can apply this change.');
	});

	it('shows central-manager’s reason for a 409, such as a cluster that changed since the request was prepared', async () => {
		open(updateRequestFixture());
		await screen.findByText('eu-west');
		cm.failNext('POST', `${REQUEST_URL}/approve`, {
			status: 409,
			data: { title: 'The cluster has changed since this change was prepared' },
		});

		await click('Approve and pay');

		await screen.findByText('The cluster has changed since this change was prepared');
	});

	it('reports an unexpected failure and shows central-manager’s reason', async () => {
		open(createRequestFixture());
		await screen.findByText('shop');
		cm.failNext('POST', `${REQUEST_URL}/approve`, { status: 400, data: { title: 'Plan plan-pro is not offered' } });

		await click('Approve and pay');

		await screen.findByText('Plan plan-pro is not offered');
		expect(console.error).toHaveBeenCalled();
	});
});

describe('cancelling', () => {
	it('cancels the request and says nothing was changed or charged', async () => {
		open(createRequestFixture());
		await screen.findByText('shop');

		await click('Cancel change');

		await screen.findByRole('heading', { name: 'This change request was cancelled' });
		expect(cm.calls).toContainEqual({ method: 'DELETE', url: REQUEST_URL });
		expect(screen.getByText(/Nothing was changed or charged/)).toBeTruthy();
		expect(screen.getByText(/You can go back to your agent; it will see that it was cancelled/)).toBeTruthy();
	});

	it('shows where the request stands when it ended another way first', async () => {
		open(createRequestFixture());
		await screen.findByText('shop');
		cm.requests.get(CHANGE_REQUEST_ID)!.status = 'APPLIED';
		cm.requests.get(CHANGE_REQUEST_ID)!.result = { clusterId: NEW_CLUSTER_ID };

		await click('Cancel change');

		await screen.findByRole('heading', { name: 'Your cluster is being created' });
	});
});

describe('without a payment method', () => {
	const noCard = () => {
		cm.organization = { ...cm.organization, billing: undefined };
		return createRequestFixture({ hasPaymentMethod: false });
	};

	it('lets an admin add one here, and keeps Approve off until there is one', async () => {
		open(noCard());

		await screen.findByText('Add a payment method to approve this change.');
		expect(screen.getByTestId('payment-methods')).toBeTruthy();
		expect(button('Approve and pay').disabled).toBe(true);
	});

	it('turns Approve on once the organization has a card that passes', async () => {
		const client = open(noCard());
		await screen.findByTestId('payment-methods');

		cm.organization = { ...cm.organization, billing: { paymentMethod: { status: 'pass' } } };
		await act(() => client.invalidateQueries({ queryKey: [ORGANIZATION_ID] }));

		await waitFor(() => expect(button('Approve and pay').disabled).toBe(false));
	});

	// Central manager keeps a removed card's details; only `stripeId` says the card is gone.
	it('keeps Approve off when the only card is one that was removed', async () => {
		cm.organization = { ...cm.organization, stripeId: undefined, billing: { paymentMethod: { status: 'pass' } } };
		open(createRequestFixture({ hasPaymentMethod: false }));

		await screen.findByText('Add a payment method to approve this change.');
		expect(button('Approve and pay').disabled).toBe(true);
	});

	it('notes this page before a bank redirect, so the billing confirm page sends the person back', async () => {
		open(noCard());
		await screen.findByTestId('payment-methods');

		await click('Authorize with bank');

		expect(JSON.parse(sessionStorage.getItem('ChangeRequestPaymentReturn')!)).toMatchObject({
			organizationId: ORGANIZATION_ID,
			changeRequestId: CHANGE_REQUEST_ID,
		});
	});

	it('tells a member who is not an admin to ask one, with no form', async () => {
		state.canManageBilling = false;
		open(noCard());

		await screen.findByText(/only an organization admin\s+can add one/);
		expect(screen.queryByTestId('payment-methods')).toBeNull();
		expect(button('Approve and pay').disabled).toBe(true);
	});

	it('keeps Approve off while a card is being replaced', async () => {
		open(createRequestFixture());
		await screen.findByTestId('payment-methods');

		await click('Replace card');

		expect(button('Approve and pay').disabled).toBe(true);
	});
});

describe('a request that has ended', () => {
	it('says an applied change is under way and links to the cluster', async () => {
		open(createRequestFixture({ status: 'APPLIED', result: { clusterId: NEW_CLUSTER_ID } }));

		await screen.findByRole('heading', { name: 'Your cluster is being created' });
		expect(screen.getByRole('link', { name: 'Open the cluster' })).toBeTruthy();
	});

	it('says a failed change failed, and why', async () => {
		open(createRequestFixture({ status: 'FAILED', error: 'Region us-east is full.' }));

		await screen.findByRole('heading', { name: "The change didn't go through" });
		expect(screen.getByText(/Region us-east is full\./)).toBeTruthy();
		expect(queryButton(/Approve/)).toBeNull();
	});

	it('says when a change has been applying for a long time with no sign it finished', async () => {
		open(createRequestFixture({ status: 'APPLYING', outcomeUnknown: true }));

		await screen.findByRole('heading', { name: 'Applying, outcome not yet known' });
		expect(queryButton(/Approve/)).toBeNull();
	});

	it('says an expired request changed nothing', async () => {
		open(createRequestFixture({ status: 'EXPIRED', expiresAt: new Date(Date.now() - 60_000).toISOString() }));

		await screen.findByRole('heading', { name: 'This change request expired' });
		expect(screen.getByText(/Nothing was changed or charged/)).toBeTruthy();
		expect(queryButton(/Approve/)).toBeNull();
	});

	it('turns a pending request expired on screen once its expiry passes, and reads it again once', async () => {
		// Central-manager still says PENDING: a clock ahead of its own, or a sweep that expires requests later.
		open(createRequestFixture({ expiresAt: new Date(Date.now() + 300).toISOString() }));
		await screen.findByRole('button', { name: 'Approve and pay' });
		const reads = () => cm.calls.filter(({ method, url }) => method === 'GET' && url === REQUEST_URL).length;
		const before = reads();

		await screen.findByRole('heading', { name: 'This change request expired' });
		expect(queryButton(/Approve/)).toBeNull();
		await waitFor(() => expect(reads()).toBe(before + 1));
		await act(() => new Promise((resolve) => setTimeout(resolve, 500)));
		expect(reads()).toBe(before + 1);
	});

	it('says a cancelled request was cancelled', async () => {
		open(updateRequestFixture({ status: 'CANCELLED', decidedAt: new Date().toISOString() }));

		await screen.findByRole('heading', { name: 'This change request was cancelled' });
		expect(screen.getByRole('link', { name: 'View the update' })).toBeTruthy();
	});
});

describe('a request the person cannot open', () => {
	it('is not found when central-manager answers 404, as it does for another account’s request', async () => {
		open();

		await screen.findByRole('heading', { name: 'Change request not found' });
		expect(screen.getByRole('link', { name: 'Go to your clusters' }).getAttribute('href')).toBe(`/${ORGANIZATION_ID}`);
		expect(console.error).not.toHaveBeenCalled();
	});

	it('is not found under another organization’s link, so no other organization’s billing shows beside it', async () => {
		open(createRequestFixture({ organizationId: 'org-someoneelse0001' }));

		await screen.findByRole('heading', { name: 'Change request not found' });
		expect(screen.queryByText('shop')).toBeNull();
		expect(state.paymentMethodsShown).not.toHaveBeenCalled();
	});

	it('is not found for a malformed id, without asking central-manager', async () => {
		state.params = { organizationId: ORGANIZATION_ID, changeRequestId: '..' };
		open();

		await screen.findByRole('heading', { name: 'Change request not found' });
		expect(cm.calls.some(({ url }) => url.startsWith('/ClusterChangeRequest'))).toBe(false);
	});

	it('offers a retry when central-manager’s answer can’t be read, and shows nothing of it', async () => {
		open(createRequestFixture({ status: 'SOMETHING_NEW' }));

		await screen.findByRole('heading', { name: "Studio couldn't load this change request" });
		expect(screen.queryByText('shop')).toBeNull();
		cm.requests.get(CHANGE_REQUEST_ID)!.status = 'PENDING';

		await click('Try again');

		await screen.findByText('shop');
	});
});

describe('the payment-return note', () => {
	it('is forgotten when the page opens, so Back from a bank page leaves no stale return', async () => {
		sessionStorage.setItem(
			'ChangeRequestPaymentReturn',
			JSON.stringify({ organizationId: ORGANIZATION_ID, changeRequestId: CHANGE_REQUEST_ID, savedAt: Date.now() }),
		);
		open(createRequestFixture());

		await screen.findByText('shop');
		expect(sessionStorage.getItem('ChangeRequestPaymentReturn')).toBeNull();
	});
});
