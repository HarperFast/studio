import { ContactUs } from '@/components/ContactUs';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { SubmitErrorMessage } from '@/features/auth/components/SubmitErrorMessage';
import { onDate } from '@/features/clusters/lib/grantExpiry';
import { SubmitPendingNote } from '@/features/clusters/upsert/components/SubmitPendingNote';
import { renewalTerms } from '@/features/clusters/upsert/lib/renewalTerms';
import { PaymentMethodsDisplay } from '@/features/organization/billing/paymentMethod/PaymentMethodsDisplay';
import { getOrganizationQueryOptions } from '@/features/organization/queries/getOrganizationQuery';
import { SchemaPlan } from '@/integrations/api/api.gen';
import { onContractedTerms } from '@/integrations/api/orgType';
import { cardOnFile } from '@/integrations/stripe/cardOnFile';
import { PaymentMethodStatus } from '@/integrations/stripe/paymentMethodStatus';
import { isPositive } from '@/lib/types/isPositive';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeftIcon, ArrowRightIcon, CreditCard, Loader2 } from 'lucide-react';
import { ReactNode, useState } from 'react';

interface ClusterBillingProps {
	readonly priceSummary?: ReactNode;
	readonly clusterId?: string;
	readonly isPending: boolean;
	readonly onGoBackToDetails: () => void;
	readonly onSaveStateForBillingRedirect: (redirecting: boolean) => void;
	readonly onSubmit?: () => void;
	readonly organizationId: string;
	/** Keeping a comp's plan: the paid plan starts when the comp ends, not today. */
	readonly paidFrom?: Date;
	readonly selectedPlan: SchemaPlan | undefined;
	readonly submitError?: string;
}

export function ClusterBilling({
	priceSummary,
	clusterId,
	isPending,
	onGoBackToDetails,
	onSaveStateForBillingRedirect,
	onSubmit,
	organizationId,
	paidFrom,
	selectedPlan,
	submitError,
}: ClusterBillingProps) {
	const { data: organization } = useQuery(getOrganizationQueryOptions(organizationId));
	const allowBypass = import.meta.env.DEV && !import.meta.env.VITE_PUBLIC_STRIPE_KEY;
	const isEnterprise = onContractedTerms(organization, clusterId);
	const hasValidPaymentMethod = allowBypass || isEnterprise
		|| cardOnFile(organization)?.status === PaymentMethodStatus.PASS;
	const [replacingPaymentMethod, setReplacingPaymentMethod] = useState(false);
	const expirationMonths = isPositive(selectedPlan?.planLimits?.expirationMonths)
		&& selectedPlan.planLimits.expirationMonths < 1000 && selectedPlan.planLimits.expirationMonths;

	return (
		<div className="space-y-6">
			<div className={priceSummary ? 'grid items-start gap-6 lg:grid-cols-2' : ''}>
				<Card className="min-w-0 border border-border py-5 shadow-sm ring-0 sm:py-6">
					<CardHeader>
						<h2 className="flex items-center gap-2 text-base font-semibold">
							<CreditCard className="size-4 text-muted-foreground" aria-hidden="true" />Payment details
						</h2>
					</CardHeader>
					<CardContent>
						{isEnterprise
							? (
								<ul className="list-disc space-y-1 pl-5">
									<li>
										Reminder: you will be billed at your contracted rate for any additional infrastructure.
									</li>
									<li>
										Your account representative can work with you to sort out more precise details, and to help
										accomplish your objectives with this cluster. <ContactUs overEmail={true} />, we are here to help.
									</li>
								</ul>
							)
							: allowBypass
							? <p>Stripe is not configured, and will be bypassed during cluster creation.</p>
							: (
								<PaymentMethodsDisplay
									onSaveStateForBillingRedirect={onSaveStateForBillingRedirect}
									onReplacingPaymentMethod={setReplacingPaymentMethod}
								/>
							)}
					</CardContent>
				</Card>
				{priceSummary}
			</div>
			{!isEnterprise && !allowBypass && (
				<section>
					<h2 className="text-base font-semibold">Billing terms</h2>
					<ul className="mt-2 max-w-prose list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-muted-foreground">
						<li>
							{paidFrom
								? `Your payment method is checked now, and nothing is charged before ${
									onDate(paidFrom)
								}. The paid plan starts when your complimentary plan ends, and the cluster keeps running.`
								: "You'll be charged today, and your cluster will be licensed for the usage you've selected immediately."}
						</li>
						<li>{renewalTerms(expirationMonths, paidFrom ?? (clusterId ? null : new Date()))}</li>
						<li>
							If you use it all before then, your cluster keeps running. The extra usage is added to your next bill on
							top of your plan's price, at the same rate.
						</li>
						{clusterId && !paidFrom && (
							<li>
								Scaling up or changing plans charges for the new usage today, and starts a new billing period from
								today.
							</li>
						)}
						<li>
							Payments are non-refundable. <ContactUs overEmail={true} /> if you need help planning your usage.
						</li>
					</ul>
				</section>
			)}
			<div className="border-t border-border pt-4">
				{submitError && (
					<div className="mt-3 max-w-xl">
						<SubmitErrorMessage message={submitError} />
					</div>
				)}
				<SubmitPendingNote
					className="mt-3 max-w-xl"
					isPending={isPending}
					dedicated={selectedPlan?.deploymentType === 'dedicated'}
				/>
				<div className="grid gap-2 sm:ml-auto sm:w-fit sm:grid-cols-2">
					<Button
						type="button"
						variant="outline"
						disabled={isPending}
						onClick={onGoBackToDetails}
					>
						<ArrowLeftIcon /> Back to Details
					</Button>
					<Button
						disabled={isPending || !hasValidPaymentMethod || replacingPaymentMethod}
						type="submit"
						variant="submit"
						onClick={onSubmit}
					>
						{paidFrom ? 'Keep this plan' : clusterId ? 'Edit Cluster' : 'Create New Cluster'}{' '}
						{isPending ? <Loader2 className="animate-spin" aria-hidden="true" /> : <ArrowRightIcon />}
					</Button>
				</div>
			</div>
		</div>
	);
}
