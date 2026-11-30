/** @vitest-environment jsdom */
import { paymentReturnFor, rememberPaymentReturn } from '@/features/changeRequests/paymentReturn';
import { cleanup, render, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProcessSetupIntent } from './ProcessSetupIntent';

const state = vi.hoisted(() => ({
	navigate: vi.fn(),
	saved: null as unknown,
	stripe: { retrieveSetupIntent: vi.fn() },
}));
vi.mock('@stripe/react-stripe-js', () => ({ useStripe: () => state.stripe }));
vi.mock('@tanstack/react-router', () => ({
	useNavigate: () => state.navigate,
	useParams: () => ({ organizationId: 'org-a' }),
	useSearch: () => ({}),
}));
vi.mock('@/hooks/useLocalStorage', () => ({ useLocalStorage: () => [state.saved] }));
vi.mock('@/integrations/stripe/useProcessStripePaymentMethod', () => {
	const process = (_paymentMethod: string, onProcessed: () => void) => onProcessed();
	return { useProcessStripePaymentMethod: () => process };
});

afterEach(() => {
	cleanup();
	state.navigate.mockReset();
	state.stripe.retrieveSetupIntent.mockReset();
	state.saved = null;
	sessionStorage.clear();
	window.history.replaceState(null, '', '/');
});

function returnFromStripe(setupIntent: { status: string; payment_method: string | null }, strict = false) {
	window.history.pushState(null, '', '/?setup_intent_client_secret=seti_secret#/org-a/billing/confirm');
	state.stripe.retrieveSetupIntent.mockResolvedValue({ setupIntent });
	render(
		strict
			? (
				<StrictMode>
					<ProcessSetupIntent />
				</StrictMode>
			)
			: <ProcessSetupIntent />,
	);
}

describe('ProcessSetupIntent', () => {
	it('replaces itself with the cluster draft, so Back from the form skips this page (#1326)', async () => {
		state.saved = { clusterName: 'Draft' };
		returnFromStripe({ status: 'succeeded', payment_method: 'pm_card' });

		await waitFor(() => expect(state.navigate).toHaveBeenCalled());
		expect(state.navigate).toHaveBeenCalledWith({ search: undefined, to: '../../new-cluster', replace: true });
		expect(window.location.search).toBe('');
		expect(window.location.hash).toBe('#/org-a/billing/confirm');
	});

	it('goes back to the change request that sent the person to authorize, and forgets it', async () => {
		state.saved = { clusterName: 'Older draft' };
		rememberPaymentReturn('org-a', 'f2d7a5c0-9d3b-4f1e-8a6c-1b2c3d4e5f60');
		returnFromStripe({ status: 'succeeded', payment_method: 'pm_card' });

		await waitFor(() => expect(state.navigate).toHaveBeenCalled());
		expect(state.navigate).toHaveBeenCalledWith({
			search: undefined,
			to: '../../change-requests/f2d7a5c0-9d3b-4f1e-8a6c-1b2c3d4e5f60',
			replace: true,
		});
		expect(paymentReturnFor('org-a')).toBeUndefined();
	});

	it('goes back to the change request on every run of its effect, as StrictMode runs it twice', async () => {
		rememberPaymentReturn('org-a', 'f2d7a5c0-9d3b-4f1e-8a6c-1b2c3d4e5f60');
		returnFromStripe({ status: 'succeeded', payment_method: 'pm_card' }, true);

		await waitFor(() => expect(state.navigate).toHaveBeenCalledTimes(2));
		for (const [call] of state.navigate.mock.calls) {
			expect(call).toMatchObject({ to: '../../change-requests/f2d7a5c0-9d3b-4f1e-8a6c-1b2c3d4e5f60' });
		}
	});

	it('ignores a change request noted for another organization', async () => {
		rememberPaymentReturn('org-b', 'f2d7a5c0-9d3b-4f1e-8a6c-1b2c3d4e5f60');
		returnFromStripe({ status: 'succeeded', payment_method: 'pm_card' });

		await waitFor(() => expect(state.navigate).toHaveBeenCalled());
		expect(state.navigate).toHaveBeenCalledWith({ search: undefined, to: '../', replace: true });
	});

	it('replaces itself on the way back to a cluster edit too', async () => {
		state.saved = { clusterId: 'clu-a' };
		returnFromStripe({ status: 'processing', payment_method: null });

		await waitFor(() => expect(state.navigate).toHaveBeenCalled());
		expect(state.navigate).toHaveBeenCalledWith({ search: undefined, to: '../../clu-a/edit', replace: true });
	});
});
