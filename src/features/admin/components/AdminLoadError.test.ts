import { describe, expect, it } from 'vitest';
import { adminLoadFailure } from './AdminLoadError';

const refused = (status: number, title: string) => ({ isAxiosError: true, response: { status, data: { title } } });

describe('adminLoadFailure', () => {
	it('names the permission only for a 403', () => {
		expect(adminLoadFailure(refused(403, 'Forbidden'), ['org:read', 'grant:read'])).toBe(
			'This needs org:read and grant:read.',
		);
	});

	// Every staff role holds these reads, so a timeout or a 500 blamed on one sent staff looking for a role problem.
	it('gives the reason for any other failure', () => {
		expect(adminLoadFailure(refused(500, 'Stripe timed out'), ['grant:read'])).toBe('Stripe timed out');
		expect(adminLoadFailure(new Error('Network Error'), ['grant:read'])).toBe('Network Error');
	});
});
