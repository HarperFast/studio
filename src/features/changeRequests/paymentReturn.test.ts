// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHANGE_REQUEST_ID, ORGANIZATION_ID } from './changeRequestTestHelpers';
import { forgetPaymentReturn, paymentReturnFor, rememberPaymentReturn } from './paymentReturn';

const NOW = 1_800_000_000_000;

beforeEach(() => {
	sessionStorage.clear();
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe('the change request to return to after a payment redirect', () => {
	it('is the one noted for this organization', () => {
		rememberPaymentReturn(ORGANIZATION_ID, CHANGE_REQUEST_ID, NOW);

		expect(paymentReturnFor(ORGANIZATION_ID, NOW + 60_000)).toBe(CHANGE_REQUEST_ID);
	});

	it('is kept in this tab only, with nothing about the change but its id', () => {
		rememberPaymentReturn(ORGANIZATION_ID, CHANGE_REQUEST_ID, NOW);

		expect(localStorage.length).toBe(0);
		expect(JSON.parse(sessionStorage.getItem('ChangeRequestPaymentReturn')!)).toEqual({
			organizationId: ORGANIZATION_ID,
			changeRequestId: CHANGE_REQUEST_ID,
			savedAt: NOW,
		});
	});

	it('is nothing for another organization’s payment', () => {
		rememberPaymentReturn(ORGANIZATION_ID, CHANGE_REQUEST_ID, NOW);

		expect(paymentReturnFor('org-other', NOW)).toBeUndefined();
		expect(paymentReturnFor(undefined, NOW)).toBeUndefined();
	});

	it('is nothing once forgotten, or after half an hour', () => {
		rememberPaymentReturn(ORGANIZATION_ID, CHANGE_REQUEST_ID, NOW);
		expect(paymentReturnFor(ORGANIZATION_ID, NOW + 30 * 60_000 + 1)).toBeUndefined();

		forgetPaymentReturn();
		expect(paymentReturnFor(ORGANIZATION_ID, NOW)).toBeUndefined();
	});

	it('is nothing when the noted id could not be a change request', () => {
		sessionStorage.setItem(
			'ChangeRequestPaymentReturn',
			JSON.stringify({ organizationId: ORGANIZATION_ID, changeRequestId: '../billing', savedAt: NOW }),
		);

		expect(paymentReturnFor(ORGANIZATION_ID, NOW)).toBeUndefined();
	});

	it('never throws when storage does', () => {
		vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
			throw new Error('quota');
		});
		vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
			throw new Error('denied');
		});
		vi.spyOn(console, 'debug').mockImplementation(() => {});

		expect(() => rememberPaymentReturn(ORGANIZATION_ID, CHANGE_REQUEST_ID, NOW)).not.toThrow();
		expect(paymentReturnFor(ORGANIZATION_ID, NOW)).toBeUndefined();
	});
});
