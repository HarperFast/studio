import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import type { ClusterGrantOffer, RegionPlan } from '@/integrations/api/api.patch';
import { describeOfferPlans, offerEndLabel } from '@/lib/grantOffer';
import { Gift } from 'lucide-react';

/**
 * A comp Harper offered this cluster. Accepting is the plan change itself, run under the comp, so there is no billing
 * step; the pickers below stay for any other change.
 */
export function GrantOfferCard({ offer, plans, planName, fits, isPending, onAccept }: {
	offer: ClusterGrantOffer;
	plans: RegionPlan[] | undefined;
	planName: (planId: string) => string;
	/** False when the cluster's regions changed since the offer was made; Harper has to send a new one. */
	fits: boolean;
	isPending: boolean;
	onAccept: () => void;
}) {
	return (
		<Alert>
			<Gift className="size-4" aria-hidden="true" />
			<AlertTitle>Harper has offered this cluster a complimentary plan</AlertTitle>
			<AlertDescription className="flex flex-col gap-3">
				<span>
					{describeOfferPlans(offer, plans, planName)}, at no charge{' '}
					{offerEndLabel(offer.endsAt)}. Accepting changes the cluster's plan now and replaces its current complimentary
					or trial plan.
				</span>
				{fits
					? (
						<Button type="button" className="self-start" disabled={isPending} onClick={onAccept}>
							{isPending ? 'Accepting…' : 'Accept offer'}
						</Button>
					)
					: (
						<span className="text-destructive">
							The cluster's regions changed since this offer was made. Contact Harper for a new one.
						</span>
					)}
			</AlertDescription>
		</Alert>
	);
}
