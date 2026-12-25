import { ContactUs } from '@/components/ContactUs';
import { Loading } from '@/components/Loading';
import { Button } from '@/components/ui/button';
import { Form } from '@/components/ui/form/Form';
import { FormControl } from '@/components/ui/form/FormControl';
import { FormField } from '@/components/ui/form/FormField';
import { FormItem } from '@/components/ui/form/FormItem';
import { FormLabel } from '@/components/ui/form/FormLabel';
import { FormMessage } from '@/components/ui/form/FormMessage';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { getOrganizationQueryOptions } from '@/features/organization/queries/getOrganizationQuery';
import { useIsOrganizationAdmin } from '@/hooks/usePermissions';
import { PromoRedemptionView } from '@/integrations/api/api.patch';
import { OfflineError } from '@/integrations/api/offlineError';
import { isUnrestrictedOrgType } from '@/integrations/api/orgType';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { ArrowUpRight } from 'lucide-react';
import { useCallback } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { formatCents, formatDay, getPromoRedemptionsQueryOptions, useRedeemPromoCode } from './promoCodeApi';

const RedeemSchema = z.object({
	code: z.string().trim().min(1, 'Enter a code').max(64, 'That code is too long'),
});
type RedeemValues = z.infer<typeof RedeemSchema>;

function describeValue(redemption: PromoRedemptionView) {
	if (redemption.kind === 'credit') {
		return `${formatCents(redemption.creditCents ?? 0)} credit`;
	}
	const rows = redemption.shape ?? [];
	return `Free cluster: ${
		rows.map((row) => (row.regionId ? `${row.planId} in ${row.regionId}` : row.planId)).join(', ') || 'see Clusters'
	}`;
}

// An unclaimed voucher past its end can no longer be claimed; central manager leaves its row APPLIED.
const voucherLapsed = (redemption: PromoRedemptionView) =>
	redemption.kind === 'voucher' && !redemption.voucherClaimed && !!redemption.voucherEndsAt
	&& new Date(redemption.voucherEndsAt).getTime() <= Date.now();

const voucherReady = (redemption: PromoRedemptionView) =>
	redemption.kind === 'voucher' && redemption.status === 'APPLIED' && !redemption.voucherClaimed
	&& !voucherLapsed(redemption);

function describeBalance(redemption: PromoRedemptionView) {
	if (redemption.status === 'CLAIMED') { return 'Being added…'; }
	if (redemption.status === 'FAILED') { return 'Didn’t go through — redeem the code again'; }
	if (redemption.status === 'EXPIRED' || voucherLapsed(redemption)) { return 'Expired'; }
	if (redemption.kind === 'credit') {
		if (redemption.remainingCents == null) { return '—'; }
		return `${formatCents(redemption.remainingCents)} left`;
	}
	return redemption.voucherClaimed ? 'In use' : 'Ready to use';
}

function useByDate(redemption: PromoRedemptionView) {
	const iso = redemption.kind === 'credit' ? redemption.creditExpiresAt : redemption.voucherEndsAt;
	return iso ? formatDay(iso) : '—';
}

export function PromoCodes() {
	const { organizationId } = useParams({ strict: false }) as { organizationId?: string };
	const queryClient = useQueryClient();
	const { data: organization } = useQuery(getOrganizationQueryOptions(organizationId));
	const unrestricted = isUnrestrictedOrgType(organization?.type);
	const isAdmin = useIsOrganizationAdmin(organizationId ?? '');
	const { data: redemptions, isLoading, isError, isFetching, refetch } = useQuery({
		...getPromoRedemptionsQueryOptions(organizationId),
		enabled: !!organizationId && !!organization && !unrestricted,
	});
	const { mutate, isPending } = useRedeemPromoCode();

	const form = useForm<RedeemValues>({ resolver: zodResolver(RedeemSchema), defaultValues: { code: '' } });

	// A voucher adds one of the organization's unbound grants, so the organization reloads with the list.
	const refresh = useCallback(() => {
		void queryClient.invalidateQueries({ queryKey: getOrganizationQueryOptions(organizationId).queryKey, exact: true });
		void queryClient.invalidateQueries({ queryKey: getPromoRedemptionsQueryOptions(organizationId).queryKey });
	}, [organizationId, queryClient]);

	const onSubmit = useCallback(
		(values: RedeemValues) => {
			if (!organizationId) { return; }
			mutate(
				{ organizationId, code: values.code.trim().toUpperCase() },
				{
					onSuccess: (result) => {
						if (!result.ok) {
							form.setError('code', { message: result.message });
							return;
						}
						form.reset({ code: '' });
						refresh();
						toast.success('Code redeemed', {
							description: result.kind === 'credit'
								? 'The credit comes off your next invoices automatically.'
								: 'Your free cluster is ready. Choose it when you create a cluster.',
						});
					},
					// A timeout or 5xx may still have redeemed the code, so the list is refreshed either way.
					onError: (error) => {
						form.setError('code', {
							message: error instanceof OfflineError
								? error.message
								: 'We couldn’t confirm the redemption. Check Your codes below before trying again.',
						});
						refresh();
					},
				},
			);
		},
		[form, mutate, organizationId, refresh],
	);

	if (unrestricted) {
		return (
			<p className="max-w-prose rounded-xl border border-border bg-muted/30 p-4 text-sm text-muted-foreground">
				Your organization is billed by contract, so promo codes don&rsquo;t apply. <ContactUs /> with any questions.
			</p>
		);
	}

	return (
		<div className="flex flex-col gap-8">
			<section className="max-w-xl space-y-3">
				<h2 className="text-lg">Redeem a code</h2>
				{isAdmin
					? (
						<Form {...form}>
							<form onSubmit={form.handleSubmit(onSubmit)} className="flex flex-col gap-3 sm:flex-row sm:items-start">
								<FormField
									control={form.control}
									name="code"
									render={({ field }) => (
										<FormItem className="min-w-0 flex-1">
											<FormLabel className="sr-only">Promo code</FormLabel>
											<FormControl>
												<Input
													{...field}
													placeholder="e.g. WELCOME100"
													autoCapitalize="characters"
													autoComplete="off"
													spellCheck={false}
													disabled={isPending}
												/>
											</FormControl>
											<FormMessage />
										</FormItem>
									)}
								/>
								<Button type="submit" variant="default" disabled={isPending}>
									{isPending ? 'Redeeming…' : 'Redeem'}
								</Button>
							</form>
						</Form>
					)
					: (
						<p className="text-sm text-muted-foreground">
							Only an organization admin can redeem a code.
						</p>
					)}
				<p className="text-xs text-muted-foreground">
					Promo credit comes off your invoices as a discount, before tax. It has no cash value, can&rsquo;t be refunded
					or transferred, and expires on its use-by date.
				</p>
			</section>

			<section aria-labelledby="redeemed-codes" className="flex min-w-0 flex-col gap-3">
				<h2 id="redeemed-codes" className="text-lg font-semibold">Your codes</h2>
				{isLoading
					? <Loading role="status" text="Loading codes…" />
					: isError
					? (
						<div className="flex flex-wrap items-center gap-3 rounded-xl border border-border p-4">
							<p role="alert" className="text-sm text-destructive">Your codes couldn&rsquo;t be loaded.</p>
							<Button type="button" variant="outline" size="sm" disabled={isFetching} onClick={() => void refetch()}>
								{isFetching ? 'Retrying…' : 'Try again'}
							</Button>
						</div>
					)
					: !redemptions?.length
					? (
						<p className="rounded-xl border border-dashed border-border px-4 py-6 text-sm text-muted-foreground">
							You haven&rsquo;t redeemed a code yet.
						</p>
					)
					: (
						<Table
							aria-labelledby="redeemed-codes"
							containerTabIndex={0}
							containerClassName="focus-visible:outline-2 focus-visible:outline-ring"
							className="[&_th]:pr-4 [&_td]:pr-4"
						>
							<TableHeader>
								<TableRow>
									<TableHead>Code</TableHead>
									<TableHead>Value</TableHead>
									<TableHead>Remaining</TableHead>
									<TableHead>Use by</TableHead>
									<TableHead>Redeemed</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{redemptions.map((redemption) => (
									<TableRow key={redemption.code}>
										<TableCell className="font-mono">{redemption.code}</TableCell>
										<TableCell className="min-w-40 max-w-64 whitespace-normal [overflow-wrap:anywhere]">
											{describeValue(redemption)}
										</TableCell>
										<TableCell>
											{voucherReady(redemption)
												? (
													<Link
														to={`/${organizationId}/new-cluster`}
														className="inline-flex items-center gap-1.5 rounded-sm font-medium text-primary dark:text-grey-200 underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
													>
														Ready to use <ArrowUpRight className="size-3.5" aria-hidden="true" />
													</Link>
												)
												: describeBalance(redemption)}
										</TableCell>
										<TableCell>{useByDate(redemption)}</TableCell>
										<TableCell>{formatDay(redemption.redeemedAt)}</TableCell>
									</TableRow>
								))}
							</TableBody>
						</Table>
					)}
				{redemptions?.some((redemption) => redemption.kind === 'credit' && redemption.status === 'APPLIED') && (
					<p className="text-xs text-muted-foreground">
						Remaining is credit no invoice has used yet. Usage above your plan this month is charged at renewal, so it
						is taken from the credit then.
					</p>
				)}
			</section>
		</div>
	);
}
