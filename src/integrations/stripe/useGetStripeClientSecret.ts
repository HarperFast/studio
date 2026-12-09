import { SchemaStripeAccount } from '@/integrations/api/api.gen';
import { useAddStripeToOrganizationAndGetIntent } from '@/integrations/stripe/addStripeToOrganizationAndGetIntent';
import { useGetNewStripeIntentForOrganization } from '@/integrations/stripe/getNewStripeIntentForOrganization';
import { useCallback, useEffect, useState } from 'react';

interface Params {
	enabled: boolean;
	organizationId: string;
	existingStripeId: string | undefined;
}

export function useGetStripeClientSecret(params: Params) {
	const { enabled, existingStripeId, organizationId } = params;
	const {
		mutate: addStripeToOrganizationAndGetIntent,
		reset: resetAdd,
		error: addError,
	} = useAddStripeToOrganizationAndGetIntent();
	const {
		mutate: getNewStripeIntentForOrganization,
		reset: resetIntent,
		error: intentError,
	} = useGetNewStripeIntentForOrganization();
	const [clientSecret, setClientSecret] = useState<string | undefined>(undefined);
	const [attempt, setAttempt] = useState(0);

	const gotClientSecret = useCallback((data: SchemaStripeAccount) => {
		setClientSecret(data.clientSecret);
	}, []);

	useEffect(() => {
		if (enabled && import.meta.env.VITE_PUBLIC_STRIPE_KEY) {
			resetAdd();
			resetIntent();
			if (existingStripeId) {
				getNewStripeIntentForOrganization({ organizationId }, { onSuccess: gotClientSecret });
			} else {
				addStripeToOrganizationAndGetIntent({ organizationId }, { onSuccess: gotClientSecret });
			}
		}
	}, [
		addStripeToOrganizationAndGetIntent,
		attempt,
		enabled,
		existingStripeId,
		getNewStripeIntentForOrganization,
		gotClientSecret,
		organizationId,
		resetAdd,
		resetIntent,
	]);

	const retry = useCallback(() => setAttempt((count) => count + 1), []);
	return { clientSecret, error: existingStripeId ? intentError : addError, retry };
}
