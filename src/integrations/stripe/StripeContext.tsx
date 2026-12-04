import { Loading } from '@/components/Loading';
import { getOrganizationQueryOptions } from '@/features/organization/queries/getOrganizationQuery';
import { useSystemTheme } from '@/hooks/useSystemTheme';
import { stripePromise } from '@/integrations/stripe/stripePromise';
import { useGetStripeClientSecret } from '@/integrations/stripe/useGetStripeClientSecret';
import { StripeContext } from '@/integrations/stripe/useStripeOptions';
import { errorStatus } from '@/lib/errorStatus';
import { describeError } from '@/react-query/queryClient';
import { Elements } from '@stripe/react-stripe-js';
import { useQuery } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { ReactNode, useMemo } from 'react';

export function StripeWrapper({ children }: { children: ReactNode }) {
	const { organizationId } = useParams({ strict: false });
	const { data: organization } = useQuery(getOrganizationQueryOptions(organizationId));
	const { clientSecret, error } = useGetStripeClientSecret({
		organizationId,
		enabled: !!organization,
		existingStripeId: organization?.stripeId,
	});
	const systemTheme = useSystemTheme();
	const options = useMemo(() => {
		return {
			clientSecret: clientSecret || '',
			appearance: {
				theme: systemTheme === 'dark' ? 'night' as const : 'stripe' as const,
			},
		};
	}, [clientSecret, systemTheme]);

	if (!import.meta.env.VITE_PUBLIC_STRIPE_KEY) {
		console.error('No VITE_PUBLIC_STRIPE_KEY is configured for this environment.');
		return (
			<div className="mt-20 px-4 pt-4 md:px-12 min-h-[calc(100vh-theme(spacing.32)-var(--notification-banner-height))]">
				Setting up your billing is currently disabled. Please check back again later.
			</div>
		);
	}

	if (error) {
		return <StripeSetupFailure error={error} />;
	}

	if (!clientSecret || !organization) {
		return <Loading centered />;
	}

	return (
		<StripeContext value={options}>
			<Elements stripe={stripePromise()} options={options}>
				{children}
			</Elements>
		</StripeContext>
	);
}

/**
 * Without this the form spun forever. central manager's reason is shown as sent; a 409 (the organization's
 * previous billing account is still being removed) and a 503 both clear on their own.
 */
function StripeSetupFailure({ error }: { error: Error }) {
	const status = errorStatus(error);
	return (
		<div role="alert" className="text-sm text-destructive">
			<p>{describeError(error).message}</p>
			{(status === 409 || status === 503) && <p>Try again in a few minutes.</p>}
		</div>
	);
}
