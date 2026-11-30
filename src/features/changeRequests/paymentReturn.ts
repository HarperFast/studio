import { isValidChangeRequestId } from '@/features/changeRequests/clusterChangeRequest';
import { getSessionStorage } from '@/lib/storage/getSessionStorage';
import { setSessionStorage } from '@/lib/storage/setSessionStorage';

/**
 * Some payment methods leave Studio to authorize (3-D Secure, bank redirects), and Stripe sends the person back to
 * the billing confirm page rather than the page they started on. The change-request page notes itself here just
 * before Stripe may leave, and the confirm page sends the person back to it.
 *
 * Session storage, not local: Stripe returns in the same tab, a sign-out clears it, and another tab's payment never
 * picks it up. Only ids are kept, never anything about the change.
 */
export interface PaymentReturn {
	organizationId: string;
	changeRequestId: string;
	savedAt: number;
}

const KEY = 'ChangeRequestPaymentReturn';
/**
 * A redirect that takes longer than this was abandoned, so a later payment in this tab goes where its own page says.
 * Coming back to the change-request page (Back from the bank's page) forgets it at once.
 */
const MAX_AGE_MS = 30 * 60_000;

export function rememberPaymentReturn(organizationId: string, changeRequestId: string, now = Date.now()): void {
	try {
		setSessionStorage(KEY, { organizationId, changeRequestId, savedAt: now } satisfies PaymentReturn);
	} catch (error) {
		console.debug('Could not note the change request to return to after payment', error);
	}
}

export function forgetPaymentReturn(): void {
	try {
		setSessionStorage(KEY, null);
	} catch (error) {
		console.debug('Could not forget the change request to return to after payment', error);
	}
}

/** The change request to return to for a payment in this organization, if one was noted recently. */
export function paymentReturnFor(organizationId: string | undefined, now = Date.now()): string | undefined {
	let saved: unknown;
	try {
		saved = getSessionStorage<unknown, typeof KEY>(KEY, undefined);
	} catch {
		return undefined;
	}
	if (typeof saved !== 'object' || saved === null) {
		return undefined;
	}
	const { organizationId: savedOrganization, changeRequestId, savedAt } = saved as Partial<PaymentReturn>;
	if (
		!organizationId
		|| savedOrganization !== organizationId
		|| !isValidChangeRequestId(changeRequestId)
		|| typeof savedAt !== 'number'
		|| !(now - savedAt >= 0 && now - savedAt <= MAX_AGE_MS)
	) {
		return undefined;
	}
	return changeRequestId;
}
