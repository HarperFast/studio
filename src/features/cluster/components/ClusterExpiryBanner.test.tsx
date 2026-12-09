/**
 * @vitest-environment jsdom
 */
import { Cluster, ClusterGrant } from '@/integrations/api/api.patch';
import { TestProvider } from '@/lib/test/TestProvider';
import { cleanup, render, screen } from '@testing-library/react';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClusterExpiryBanner } from './ClusterExpiryBanner';

const billingPermissions = { view: true, manage: true };
vi.mock('@/hooks/usePermissions', () => ({ useOrganizationBillingPermissions: () => billingPermissions }));

afterEach(() => {
	cleanup();
	billingPermissions.view = true;
	billingPermissions.manage = true;
});

const DAY_MS = 24 * 60 * 60 * 1000;
const daysFromNow = (days: number) => new Date(Date.now() + days * DAY_MS).toISOString();

function cluster(grant: Partial<ClusterGrant> | null): Cluster {
	return {
		id: 'clu-test',
		name: 'Test Cluster',
		organizationId: 'org-test',
		status: 'RUNNING',
		grant: grant && {
			id: 'cgr-test',
			source: 'trial',
			status: 'ACTIVE',
			isActive: true,
			startsAt: daysFromNow(-30),
			endsAt: daysFromNow(30),
			cycleAnchor: null,
			expiryPolicy: 'consumer-trial',
			currentStage: null,
			stageUpdatedAt: null,
			allowedPlanIds: null,
			allowedRegionIds: null,
			...grant,
		},
	} as Cluster;
}

// TestProvider mounts children through the router's defaultComponent, so nothing is in the DOM
// until the router settles — hence the act() after every render (same as OrgCard.test.tsx).
async function renderBanner(c: Cluster | undefined, canUpdate = true, onPlanPage = false) {
	const result = render(
		<TestProvider>
			<ClusterExpiryBanner cluster={c} canUpdate={canUpdate} onPlanPage={onPlanPage} />
		</TestProvider>,
	);
	await act(() => null);
	return result;
}

const upgradeLink = () => screen.queryByRole('link', { name: 'Choose a Plan' });

describe('ClusterExpiryBanner', () => {
	it('renders nothing without a cluster', async () => {
		await renderBanner(undefined);
		expect(screen.queryByRole('alert')).toBeNull();
	});

	it('renders nothing for a cluster that never had a grant', async () => {
		await renderBanner(cluster(null));
		expect(screen.queryByRole('alert')).toBeNull();
	});

	it('renders nothing for a live grant the runner has not staged', async () => {
		await renderBanner(cluster({}));
		expect(screen.queryByRole('alert')).toBeNull();
	});

	it('warns with a countdown once the runner stages the grant, and offers the upgrade', async () => {
		await renderBanner(cluster({ currentStage: 'WARNED', endsAt: daysFromNow(5) }));
		expect(screen.getByRole('alert').textContent).toContain('Trial ends in 5 days');
		// The upgrade is offered while the cluster is still healthy — that is the point of warning.
		expect(upgradeLink()?.getAttribute('href')).toBe('/#/org-test/clu-test/edit?upgrade=hobbyist');
	});

	it('keeps the warning but drops the button on the plan page it would open', async () => {
		await renderBanner(cluster({ currentStage: 'WARNED', endsAt: daysFromNow(5) }), true, true);
		expect(screen.getByRole('alert').textContent).toContain('Trial ends in 5 days');
		expect(upgradeLink()).toBeNull();
	});

	it('offers the upgrade route once service has been withdrawn', async () => {
		await renderBanner(
			cluster({ isActive: false, status: 'EXPIRED', currentStage: 'SHUTDOWN', endsAt: daysFromNow(-2) }),
		);
		expect(screen.getByRole('alert').textContent).toContain('Trial ended 2 days ago');
		expect(upgradeLink()?.getAttribute('href')).toBe('/#/org-test/clu-test/edit?upgrade=hobbyist');
	});

	// A viewer without update permission can't act on it, so the link would only lead to a refusal.
	it('states the problem but offers no action without update permission', async () => {
		await renderBanner(cluster({ isActive: false, currentStage: 'SHUTDOWN', endsAt: daysFromNow(-2) }), false);
		expect(screen.getByRole('alert').textContent).toContain('Trial ended 2 days ago');
		expect(upgradeLink()).toBeNull();
	});

	it('shows a conversion in flight as progress rather than an expiry warning', async () => {
		await renderBanner(cluster({ source: 'purchased', expiryPolicy: 'conversion-pending', endsAt: daysFromNow(0) }));
		const alert = screen.getByRole('alert');
		expect(alert.textContent).toContain('Your new plan is being applied');
		expect(alert.textContent).not.toContain('ended');
		expect(upgradeLink()).toBeNull();
	});

	it('shows a failed upgrade as a problem to act on, not as progress that never ends', async () => {
		await renderBanner({
			...cluster({ source: 'purchased', expiryPolicy: 'conversion-pending' }),
			conversionState: 'FAILED',
		} as Cluster);
		const alert = screen.getByRole('alert');
		expect(alert.textContent).toContain('did not go through');
		expect(alert.querySelector('.animate-spin')).toBeNull();
		expect(upgradeLink()).toBeTruthy();
	});

	it('does not offer an upgrade for a cluster already deleted', async () => {
		await renderBanner(cluster({ isActive: false, status: 'EXPIRED', currentStage: 'DELETED' }));
		expect(screen.getByRole('alert').textContent).toContain('deleted after its plan ended');
		expect(upgradeLink()).toBeNull();
	});

	describe('a comp that ends', () => {
		const ending = (overrides: Partial<ClusterGrant>) =>
			cluster({
				source: 'comped',
				expiryPolicy: 'comped',
				currentStage: 'WARNED',
				endsAt: daysFromNow(5),
				...overrides,
			});

		// Hobbyist is below the comp's plan, so the editor would open on a tier it greys out.
		it('opens the editor on the plan the comp runs, asking to keep it', async () => {
			await renderBanner(ending({ continueAsPaid: null }));
			const keep = screen.getByRole('link', { name: 'Keep this plan' });
			expect(keep.getAttribute('href')).toBe('/#/org-test/clu-test/edit?upgrade=keep');
		});

		it('still opens the editor on the plan the comp runs without central manager’s continueAsPaid', async () => {
			await renderBanner(ending({}));
			expect(upgradeLink()?.getAttribute('href')).toBe('/#/org-test/clu-test/edit');
		});

		it('says when the kept plan starts, with nothing to choose', async () => {
			await renderBanner(ending({ continueAsPaid: { requestedAt: daysFromNow(-1) } }));
			expect(screen.getByRole('alert').textContent).toMatch(/^Paid plan starts /);
			expect(screen.queryByRole('link')).toBeNull();
		});
	});

	describe('stopped over a failed payment', () => {
		const paymentStopped = () =>
			({
				...cluster({ source: 'purchased', expiryPolicy: null, endsAt: null }),
				status: 'STOPPED',
				suspendedReason: 'PAYMENT_FAILED',
				lastContainerActionBy: 'unpaid-invoices',
			}) as Cluster;
		const paymentLink = () => screen.queryByRole('link', { name: 'Update Payment Method' });

		it('says why it stopped and sends a billing manager to the payment method', async () => {
			await renderBanner(paymentStopped());
			const alert = screen.getByRole('alert');
			expect(alert.textContent).toContain('This cluster was stopped because a payment failed');
			expect(alert.textContent).toContain('starts again automatically');
			expect(paymentLink()?.getAttribute('href')).toBe('/#/org-test/billing');
			expect(upgradeLink()).toBeNull();
		});

		it('tells anyone who cannot manage billing to ask an admin', async () => {
			billingPermissions.manage = false;
			await renderBanner(paymentStopped());
			expect(screen.getByRole('alert').textContent).toContain(
				'Ask an organization admin to update the payment method.',
			);
			expect(paymentLink()).toBeNull();
		});
	});
});
