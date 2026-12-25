/** @vitest-environment jsdom */
import { apiClient } from '@/config/apiClient';
import type { User } from '@/integrations/api/api.patch';
import { removeStripeFromOrganization } from '@/integrations/stripe/removeStripeFromOrganization';
import { mutationErrorHandler } from '@/react-query/queryClient';
import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaymentMethodPage } from './PaymentMethodPage';

const state = vi.hoisted(() => ({ user: null as unknown, organizationId: 'org-1', toastError: vi.fn() }));

vi.mock('@tanstack/react-router', () => ({
	useParams: () => ({ organizationId: state.organizationId }),
	Link: ({ children }: { children: ReactNode }) => <a href="#invoices">{children}</a>,
}));
vi.mock('@/hooks/useAuth', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/hooks/useAuth')>()),
	useCloudAuth: () => ({ user: state.user }),
}));
// The real one opens a billing account with Stripe as soon as it mounts.
vi.mock('@/features/organization/billing/paymentMethod/AddNewPaymentMethod', () => ({
	AddNewPaymentMethod: ({ onPaymentAdded, replacing }: {
		onPaymentAdded: (added: boolean) => void;
		replacing: boolean;
	}) => (
		<div>
			<p>{replacing ? 'replacement card form' : 'new card form'}</p>
			<button type="button" onClick={() => onPaymentAdded(true)}>Save card</button>
		</div>
	),
}));
vi.mock('sonner', () => ({ toast: { error: state.toastError, success: vi.fn(), dismiss: vi.fn() } }));

const visa = { brand: 'visa', last4: '4242', expMonth: 1, expYear: 2030, status: 'pass' };
const withCard = {
	id: 'org-1',
	type: 'SELF_SERVICE',
	clusters: [],
	stripeId: 'cus_old',
	billing: { paymentMethod: visa },
};
/** What central manager answers after a removal: the account is gone, the card's details are not. */
const afterRemoval = { ...withCard, stripeId: null };
const withNewCard = { ...withCard, stripeId: 'cus_new', billing: { paymentMethod: { ...visa, last4: '1881' } } };

const user = (role: object | undefined, staffPermissions: string[] = []) =>
	({
		fabricRole: staffPermissions.length ? 'fabric_staff' : 'least_privileged',
		staffPermissions,
		roles: role ? { 'org-1': role, 'org-2': role } : {},
	}) as unknown as User;
const admin = user({ role: 'admin', organization: { update: true, delete: true } });

type Answer = { status: number; data?: unknown };
let organization: Record<string, unknown>;
let deletes: string[];
let answerDelete: () => Promise<Answer> | Answer;
let readable: Promise<void> | undefined;
let reported: unknown[];

function answer(config: InternalAxiosRequestConfig, { status, data }: Answer) {
	const response = { data, status, statusText: '', headers: {}, config };
	if (status >= 400) {
		throw new AxiosError(`Request failed with status code ${status}`, undefined, config, undefined, response);
	}
	return response;
}

const originalAdapter = apiClient.defaults.adapter;
beforeEach(() => {
	state.user = admin;
	state.organizationId = 'org-1';
	organization = withCard;
	deletes = [];
	readable = undefined;
	reported = [];
	vi.spyOn(console, 'error').mockImplementation((...args) => void reported.push(args));
	answerDelete = () => {
		organization = afterRemoval;
		return { status: 200, data: { organizationId: 'org-1', deleted: true, removalPending: false } };
	};
	apiClient.defaults.adapter = async (config) => {
		if (config.method === 'delete') {
			deletes.push(config.url!);
			return answer(config, await answerDelete());
		}
		await readable;
		return answer(config, { status: 200, data: { ...organization, id: state.organizationId } });
	};
});
afterEach(() => {
	cleanup();
	apiClient.defaults.adapter = originalAdapter;
	state.toastError.mockReset();
	vi.restoreAllMocks();
});

function open() {
	const client = new QueryClient({
		mutationCache: new MutationCache({ onError: mutationErrorHandler }),
		defaultOptions: { queries: { retry: false } },
	});
	const page = () => (
		<QueryClientProvider client={client}>
			<PaymentMethodPage />
		</QueryClientProvider>
	);
	const view = render(page());
	return { client, show: () => view.rerender(page()) };
}

const rereadOrganization = (client: QueryClient) =>
	act(async () => {
		await client.invalidateQueries({ queryKey: ['org-1'] });
		await new Promise((resolve) => setTimeout(resolve, 0));
	});

const removeButton = () => screen.queryByRole('button', { name: 'Remove payment method' });
const refusal = (status: number, title: string) => () => ({ status, data: { code: 'ClientError', title, status } });

async function openDialog() {
	await screen.findByText(/ending in 4242/);
	fireEvent.click(removeButton()!);
	return screen.findByRole('alertdialog');
}

async function confirmRemoval() {
	const dialog = await openDialog();
	fireEvent.click(within(dialog).getByRole('button', { name: 'Remove payment method' }));
	return dialog;
}

describe('who is offered the removal', () => {
	it.each([
		['an admin of the organization', admin, true],
		['staff with billing:write', user(undefined, ['org:read', 'billing:read', 'billing:write']), true],
		// Central manager's isOrgAdmin passes only the admin role, so this member's DELETE would be refused.
		['a member who can update the organization', user({ role: 'ops', organization: { update: true } }), false],
		['staff with billing:read', user(undefined, ['org:read', 'billing:read']), false],
	])('%s: %#', async (_who, who, offered) => {
		state.user = who;
		open();
		await screen.findByText(/ending in 4242/);
		expect(!!removeButton()).toBe(offered);
	});
});

describe('removing the payment method', () => {
	it('says what it does before anything is sent', async () => {
		open();
		const dialog = await openDialog();

		expect(dialog.textContent).toContain('VISA ending in 4242 will be deleted from this organization.');
		expect(dialog.textContent).toMatch(/add another card before you can pay for a cluster/);
		expect(dialog.textContent).toMatch(/past invoices will stop showing in Studio/);
		expect(deletes).toEqual([]);

		fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
		expect(screen.queryByRole('alertdialog')).toBeNull();
		expect(deletes).toEqual([]);
	});

	it('tells a contracted organization which clusters it matters for', async () => {
		organization = { ...withCard, type: 'UNRESTRICTED' };
		open();
		const dialog = await openDialog();
		expect(dialog.textContent).toMatch(/account team can't move a cluster onto paid terms/);
		expect(dialog.textContent).not.toMatch(/pay for a cluster/);
	});

	it('sends one request however often it is confirmed, then waits to be asked for a new card', async () => {
		open();
		const dialog = await openDialog();
		const confirm = within(dialog).getByRole('button', { name: 'Remove payment method' });
		act(() => {
			confirm.click();
			confirm.click();
			fireEvent.keyDown(dialog, { key: 'Escape' });
		});
		expect(screen.getByRole('alertdialog')).toBeTruthy();

		await screen.findByText('The payment method was removed.');
		expect(deletes).toEqual(['/StripeAccount/org-1']);
		expect(screen.getByRole('status').textContent).toContain('This organization has no card on file.');
		expect(screen.queryByRole('alertdialog')).toBeNull();
		expect(screen.queryByText(/ending in 4242/)).toBeNull();
		expect(screen.queryByText('new card form')).toBeNull();

		fireEvent.click(screen.getByRole('button', { name: 'Add a payment method' }));
		expect(screen.getByText('new card form')).toBeTruthy();
	});

	it.each([
		'Your billing account cannot be removed yet: Cluster orders is on a paid plan; move it to a free plan or delete it first.',
		'A paid change to cluster clu-1 is in progress. Try again once it finishes.',
		'An earlier removal of your billing account is still pending. Try again shortly.',
	])('shows a 409 as central manager wrote it, and keeps the card: %s', async (reason) => {
		answerDelete = refusal(409, reason);
		open();
		const dialog = await confirmRemoval();

		const alert = await within(dialog).findByRole('alert');
		expect(within(alert).getByText(reason)).toBeTruthy();
		expect(alert.textContent).toContain("The payment method wasn't removed");
		expect(state.toastError).not.toHaveBeenCalled();
		expect(reported).toEqual([]);

		fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
		expect(screen.getByText(/ending in 4242/)).toBeTruthy();
	});

	it('can be tried again once the reason is dealt with', async () => {
		const succeed = answerDelete;
		answerDelete = refusal(409, 'Invoice in_1 is not paid yet.');
		open();
		const dialog = await confirmRemoval();
		await within(dialog).findByRole('alert');

		answerDelete = succeed;
		fireEvent.click(within(dialog).getByRole('button', { name: 'Remove payment method' }));
		await screen.findByText('The payment method was removed.');
		expect(deletes).toHaveLength(2);
	});

	it('says a removal without an answer may have gone through, until the organization shows that it did', async () => {
		answerDelete = () => ({ status: 504, data: '' });
		const { client } = open();
		const dialog = await confirmRemoval();
		const alert = await within(dialog).findByRole('alert');
		expect(alert.textContent).toContain('Outcome unknown');
		expect(alert.textContent).not.toContain("wasn't removed");
		expect(reported).toHaveLength(1);

		organization = afterRemoval;
		await rereadOrganization(client);
		expect(screen.queryByRole('alertdialog')).toBeNull();
		expect(screen.getByText('The payment method was removed.')).toBeTruthy();

		organization = withCard;
		await rereadOrganization(client);
		expect(screen.queryByText(/ending in 4242/)).toBeNull();

		organization = withNewCard;
		await rereadOrganization(client);
		fireEvent.click(removeButton()!);
		expect(within(await screen.findByRole('alertdialog')).queryByRole('alert')).toBeNull();
	});

	it('is not sent once someone else has removed the card', async () => {
		const { client } = open();
		await openDialog();
		organization = withNewCard;
		await rereadOrganization(client);
		expect(screen.queryByRole('alertdialog')).toBeNull();
		expect(screen.getByText(/ending in 1881/)).toBeTruthy();
		expect(deletes).toEqual([]);
	});

	it.each([
		['another card', { ...visa, last4: '1881' }, /ending in 1881/],
		['the same card, renewed', { ...visa, expYear: 2034 }, /Expires .*34$/],
	])('is not sent once someone else has replaced it with %s', async (_with, paymentMethod, shown) => {
		const { client } = open();
		await openDialog();
		organization = { ...withCard, billing: { paymentMethod } };
		await rereadOrganization(client);
		expect(screen.queryByRole('alertdialog')).toBeNull();
		expect(screen.getByText(shown)).toBeTruthy();
		expect(removeButton()).toBeTruthy();
	});

	it('stays open when only the check on the card changes', async () => {
		const { client } = open();
		await openDialog();
		organization = { ...withCard, billing: { paymentMethod: { ...visa, status: 'fail' } } };
		await rereadOrganization(client);
		expect(screen.getByRole('alertdialog')).toBeTruthy();
	});

	it('looks at the organization again after a removal without an answer', async () => {
		answerDelete = () => {
			organization = afterRemoval;
			return { status: 504, data: '' };
		};
		open();
		await confirmRemoval();
		await screen.findByText('The payment method was removed.');
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
	});

	it('keeps the organization id within its part of the address', async () => {
		await removeStripeFromOrganization('org-1?a=1');
		expect(deletes).toEqual(['/StripeAccount/org-1%3Fa%3D1']);
	});

	it('counts an account someone else already removed as removed', async () => {
		answerDelete = () => {
			organization = afterRemoval;
			return refusal(404, 'No Stripe account found for organization')();
		};
		open();
		await confirmRemoval();
		await screen.findByText('The payment method was removed.');
		expect(screen.queryByRole('alertdialog')).toBeNull();
	});
});

describe('a removal Stripe has still to finish', () => {
	it('is reported even when the organization loses its card while the request is running', async () => {
		let finish!: (answer: Answer) => void;
		answerDelete = () => {
			organization = afterRemoval;
			return new Promise((resolve) => (finish = resolve));
		};
		const { client } = open();
		const dialog = await openDialog();
		expect(within(dialog).getByRole('link', { name: 'Invoices' })).toBeTruthy();
		fireEvent.click(within(dialog).getByRole('button', { name: 'Remove payment method' }));
		await waitFor(() => expect(deletes).toHaveLength(1));
		await rereadOrganization(client);
		expect(within(dialog).queryByRole('link')).toBeNull();
		expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Removing…' }).disabled).toBe(true);
		fireEvent.keyDown(dialog, { key: 'Escape' });
		expect(screen.getByRole('alertdialog')).toBeTruthy();

		await act(async () => finish({ status: 200, data: { deleted: true, removalPending: true } }));

		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		expect(screen.getByRole('status').textContent).toMatch(/hasn't finished deleting it/);
		expect(screen.getByRole('status').textContent).toMatch(/Come back after that to add another card/);
		expect(screen.queryByRole('button', { name: 'Add a payment method' })).toBeNull();

		organization = withNewCard;
		await rereadOrganization(client);
		expect(screen.getByText(/ending in 1881/)).toBeTruthy();
		organization = { ...withNewCard, stripeId: null };
		await rereadOrganization(client);
		expect(screen.getByRole('status').textContent).toContain('This organization has no card on file.');
	});
});

describe('after a removal', () => {
	it('does not take the details central manager keeps for a card on file', async () => {
		organization = afterRemoval;
		open();
		await screen.findByText('The payment method was removed.');
		expect(screen.queryByText(/ending in 4242/)).toBeNull();
		expect(screen.queryByText('new card form')).toBeNull();
	});

	it('tells someone who cannot manage billing, without offering them the form', async () => {
		state.user = user(undefined, ['org:read', 'billing:read']);
		organization = afterRemoval;
		open();
		await screen.findByText('The payment method was removed.');
		expect(screen.getByRole('status').textContent).toContain('Please contact your administrator.');
		expect(screen.queryByRole('button')).toBeNull();
	});

	it('stays removed when the organization is read before every node has the removal', async () => {
		answerDelete = () => ({ status: 200, data: { deleted: true, removalPending: false } });
		const { client } = open();
		await confirmRemoval();
		await screen.findByText('The payment method was removed.');
		await rereadOrganization(client);
		expect(screen.queryByText(/ending in 4242/)).toBeNull();
		const add = screen.getByRole<HTMLButtonElement>('button', { name: 'Add a payment method' });
		expect(add.disabled).toBe(true);

		organization = afterRemoval;
		await rereadOrganization(client);
		expect(add.disabled).toBe(false);
	});

	it('keeps the form open when the new billing account appears, and shows the new card once it is saved', async () => {
		organization = afterRemoval;
		const { client } = open();
		fireEvent.click(await screen.findByRole('button', { name: 'Add a payment method' }));

		organization = { ...afterRemoval, stripeId: 'cus_new' };
		await rereadOrganization(client);
		expect(screen.getByText('new card form')).toBeTruthy();

		organization = withNewCard;
		let answerRead!: () => void;
		readable = new Promise((resolve) => (answerRead = resolve));
		fireEvent.click(screen.getByRole('button', { name: 'Save card' }));
		await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
		expect(screen.getByText('new card form')).toBeTruthy();
		answerRead();
		await screen.findByText(/ending in 1881/);
		expect(screen.queryByText('new card form')).toBeNull();
	});

	it('says nothing about it on another organization', async () => {
		const { show } = open();
		await confirmRemoval();
		await screen.findByText('The payment method was removed.');

		organization = { ...withCard, stripeId: null, billing: undefined };
		state.organizationId = 'org-2';
		show();
		await screen.findByText('new card form');
		expect(screen.queryByText('The payment method was removed.')).toBeNull();
	});
});
