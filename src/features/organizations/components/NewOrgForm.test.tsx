/**
 * @vitest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

type TestUser = { firstname: string; lastname: string; roles?: Record<string, { organizationName?: string }> };

const { auth, mutate } = vi.hoisted(() => ({
	auth: { user: { firstname: 'Ada', lastname: 'Lovelace' } as TestUser },
	mutate: vi.fn(),
}));

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }));
vi.mock('@/hooks/useAuth', () => ({ useCloudAuth: () => auth }));
vi.mock('@/features/auth/store/authStore', () => ({ authStore: { reloadUser: vi.fn() }, OverallAppSignIn: 'app' }));
vi.mock('@/features/organizations/hooks/useCreateNewOrganization', () => ({
	useCreateNewOrganizationMutation: () => ({ mutate, isPending: false }),
}));

import { NewOrgForm } from './NewOrgForm';

afterEach(() => {
	cleanup();
	mutate.mockReset();
	auth.user = { firstname: 'Ada', lastname: 'Lovelace' };
});

function submit() {
	fireEvent.click(screen.getByRole('button', { name: /Create organization/ }));
}

function submittedPayload() {
	return mutate.mock.calls[0][0];
}

// Found through the name input's accessible description, so the test also proves the input points at it.
function similarNameWarning() {
	const ids = screen.getByLabelText('Name').getAttribute('aria-describedby')?.split(' ') ?? [];
	const live = ids.map(id => document.getElementById(id))
		.filter(element => element?.getAttribute('aria-live') === 'polite' && element.dataset.slot !== 'form-length-hint');
	expect(live).toHaveLength(1);
	return live[0]!;
}

function renderForm() {
	render(
		<QueryClientProvider client={new QueryClient()}>
			<NewOrgForm />
		</QueryClientProvider>,
	);
}

describe('NewOrgForm', () => {
	it('stops the name and subdomain at the lengths the form accepts, and says so there', () => {
		renderForm();
		const name = screen.getByLabelText('Name') as HTMLInputElement;
		const subdomain = screen.getByLabelText('Subdomain') as HTMLInputElement;
		expect(name.maxLength).toBe(255);
		expect(subdomain.maxLength).toBe(62);

		fireEvent.change(name, { target: { value: 'n'.repeat(255) } });
		fireEvent.change(subdomain, { target: { value: 's'.repeat(62) } });
		expect(screen.getByText('Maximum 255 characters reached.')).toBeTruthy();
		expect(screen.getByText('Maximum 62 characters reached.')).toBeTruthy();
	});

	it('submits a typed name unchanged', async () => {
		renderForm();
		fireEvent.change(screen.getByLabelText('Name'), { target: { value: "Ben & Jerry's (EU)" } });
		submit();
		await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1));
		expect(submittedPayload()).toEqual({ name: "Ben & Jerry's (EU)", subdomain: 'ben-jerry-s-eu' });
	});

	it('refuses to submit a typed name with other characters, and says which are allowed', async () => {
		renderForm();
		fireEvent.change(screen.getByLabelText('Name'), { target: { value: '@mallory@evil.com' } });
		submit();
		expect(await screen.findByText(/Please only use letters A–Z, digits, spaces/)).toBeTruthy();
		expect(mutate).not.toHaveBeenCalled();
	});

	it("submits the user's name without accents when the name is left blank", async () => {
		auth.user = { firstname: 'José', lastname: 'García' };
		renderForm();
		submit();
		await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1));
		expect(submittedPayload()).toEqual({ name: 'Jose Garcia Org', subdomain: 'jose-garcia-org' });
	});

	it("submits the fallback name, but a subdomain from the user's name, when the name has letters with no unaccented form", async () => {
		auth.user = { firstname: 'Łukasz', lastname: 'Nowak' };
		renderForm();
		submit();
		await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1));
		expect(submittedPayload()).toEqual({ name: 'My Organization', subdomain: 'ukasz-nowak-org' });
	});

	it('submits the fallback name and subdomain when the user has no name', async () => {
		auth.user = { firstname: '', lastname: '' };
		renderForm();
		submit();
		await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1));
		expect(submittedPayload()).toEqual({ name: 'My Organization', subdomain: 'my-organization' });
	});

	describe("when the name is close to one of the user's organizations", () => {
		const roles = {
			'org-1': { organizationName: 'Acme Inc' },
			'org-2': { organizationName: 'Ada Lovelace Org' },
			'org-3': {},
		};

		it('warns about an exact name, without blocking the submit', async () => {
			auth.user = { firstname: 'Ada', lastname: 'Lovelace', roles };
			renderForm();
			fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Acme Inc' } });

			expect(similarNameWarning().textContent).toBe(
				'You already belong to an organization with a similar name: “Acme Inc”',
			);
			submit();
			await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1));
			expect(submittedPayload()).toEqual({ name: 'Acme Inc', subdomain: 'acme-inc' });
		});

		it('warns about a name that differs only in case and punctuation', () => {
			auth.user = { firstname: 'Ada', lastname: 'Lovelace', roles };
			renderForm();
			fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'ACME, inc.' } });

			expect(similarNameWarning().textContent).toBe(
				'You already belong to an organization with a similar name: “Acme Inc”',
			);
		});

		it('warns about the default name a blank name submits', () => {
			auth.user = { firstname: 'Ada', lastname: 'Lovelace', roles };
			renderForm();

			expect(similarNameWarning().textContent).toBe(
				'You already belong to an organization with a similar name: “Ada Lovelace Org”',
			);
		});

		it('names every similar organization', () => {
			auth.user = {
				firstname: 'Ada',
				lastname: 'Lovelace',
				roles: { ...roles, 'org-4': { organizationName: 'ACME INC' } },
			};
			renderForm();
			fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Acme Inc' } });

			expect(similarNameWarning().textContent).toBe(
				'You already belong to organizations with similar names: “Acme Inc” and “ACME INC”',
			);
		});

		it('says nothing for a different name, from a live region that is already in place', () => {
			auth.user = { firstname: 'Ada', lastname: 'Lovelace', roles };
			renderForm();
			fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Acme Industries' } });

			expect(similarNameWarning().textContent).toBe('');
			expect(similarNameWarning().getAttribute('aria-live')).toBe('polite');
		});
	});
});
