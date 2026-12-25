import { Loading } from '@/components/Loading';
import { Button } from '@/components/ui/button';
import { getOrganizationQueryOptions } from '@/features/organization/queries/getOrganizationQuery';
import { useSystemTheme } from '@/hooks/useSystemTheme';
import { OfflineError } from '@/integrations/api/offlineError';
import { stripePromise } from '@/integrations/stripe/stripePromise';
import { useGetStripeClientSecret } from '@/integrations/stripe/useGetStripeClientSecret';
import { StripeContext } from '@/integrations/stripe/useStripeOptions';
import { errorStatus } from '@/lib/errorStatus';
import { describeError } from '@/react-query/queryClient';
import { Elements } from '@stripe/react-stripe-js';
import { useQuery } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { ReactNode, useCallback, useEffect, useMemo } from 'react';

export function StripeWrapper({ children }: { children: ReactNode }) {
	const { organizationId } = useParams({ strict: false });
	const { data: organization, refetch: refetchOrganization } = useQuery(getOrganizationQueryOptions(organizationId));
	const { clientSecret, error, retry } = useGetStripeClientSecret({
		organizationId,
		enabled: !!organization,
		existingStripeId: organization?.stripeId,
	});
	const stripeId = organization?.stripeId;
	const onRetry = useCallback(async () => {
		const { data: latest } = await refetchOrganization();
		// A new billing account re-runs the request on its own; retrying first would POST for the old one.
		if (latest?.stripeId === stripeId) { retry(); }
	}, [refetchOrganization, retry, stripeId]);
	// The organization read in `onRetry` waits for the connection, so this loads the form once it is back.
	useEffect(() => {
		if (error instanceof OfflineError) { void onRetry(); }
	}, [error, onRetry]);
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
		return <StripeSetupFailure error={error} onRetry={onRetry} />;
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

// A 409 (the organization's previous billing account is still being removed) and a 503 clear on their own.
function StripeSetupFailure({ error, onRetry }: { error: Error; onRetry: () => Promise<void> }) {
	const status = errorStatus(error);
	return (
		<div role="alert" className="space-y-2 text-sm text-destructive">
			<p>{describeError(error).message}</p>
			{(status === 409 || status === 503) && <p>Try again in a few minutes.</p>}
			<Button type="button" variant="outline" size="sm" onClick={() => void onRetry()}>Try again</Button>
		</div>
	);
}
