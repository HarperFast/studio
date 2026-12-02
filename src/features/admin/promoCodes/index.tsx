import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { PricingTable } from '@/features/admin/components/PricingTable';
import { CreatePromoCodeModal } from '@/features/admin/promoCodes/components/CreatePromoCodeModal';
import { PromoCodeRedemptions } from '@/features/admin/promoCodes/components/PromoCodeRedemptions';
import { getPromoCodesQueryOptions, useSetPromoCodeDisabled } from '@/features/admin/promoCodes/promoCodeAdminApi';
import { formatCents, formatDay } from '@/features/organization/billing/promoCodes/promoCodeApi';
import { useStaffPermission } from '@/hooks/useAuth';
import { useCopyTextToClipboard } from '@/hooks/useCopyToClipboard';
import { AdminPromoCode, PromoKind } from '@/integrations/api/api.patch';
import { describeError } from '@/react-query/queryClient';
import { useQuery } from '@tanstack/react-query';
import { ChevronRightIcon, CopyIcon, PlusIcon } from 'lucide-react';
import { Fragment, useState } from 'react';
import { toast } from 'sonner';

function gives(code: AdminPromoCode) {
	if (code.kind === 'credit') {
		return `${formatCents(code.creditCents ?? 0)} credit, use within ${code.creditValidDays} days`;
	}
	const shape = (code.shape ?? []).map((row) => (row.regionId ? `${row.planId} in ${row.regionId}` : row.planId));
	return `Free ${shape.join(', ')} for ${code.voucherDays} days`;
}

function redeemed(code: AdminPromoCode) {
	return code.maxRedemptions == null ? `${code.redemptions}` : `${code.redemptions} of ${code.maxRedemptions}`;
}

function creditTotals(code: AdminPromoCode) {
	if (code.kind !== 'credit') { return '—'; }
	return `${formatCents(code.issuedCents)} issued · ${formatCents(code.expiredCents)} expired · ${
		formatCents(code.liveCreditCents)
	} left`;
}

function statusOf(code: AdminPromoCode) {
	if (code.disabledAt) { return <Badge variant="secondary">Disabled</Badge>; }
	if (new Date(code.redeemBy).getTime() <= Date.now()) { return <Badge variant="secondary">Ended</Badge>; }
	return <Badge variant="outline">Live</Badge>;
}

// A cap is soft on central manager: redemptions at the same moment can pass it, so it is flagged, not prevented.
export function PromoCodesAdminIndex() {
	const canWriteCredit = useStaffPermission('billing:write');
	const canWriteVoucher = useStaffPermission('grant:write');
	const creatable: PromoKind[] = [
		...(canWriteCredit ? ['credit' as const] : []),
		...(canWriteVoucher ? ['voucher' as const] : []),
	];
	const { data: codes, isLoading, isError } = useQuery(getPromoCodesQueryOptions());
	const [creating, setCreating] = useState(0);
	const [expanded, setExpanded] = useState<string | null>(null);
	const { mutate: setDisabled, isPending: switching } = useSetPromoCodeDisabled();
	const copyCode = useCopyTextToClipboard();

	const canWrite = (code: AdminPromoCode) => (code.kind === 'credit' ? canWriteCredit : canWriteVoucher);
	const toggle = (code: AdminPromoCode) =>
		setDisabled({ id: code.id, disabled: !code.disabledAt }, {
			onError: (error) => toast.error('Could not change the code', { description: describeError(error).message }),
		});

	return (
		<div className="max-w-6xl">
			<div className="flex flex-col items-start gap-4 sm:flex-row sm:justify-between">
				<div>
					<h1 className="text-2xl font-light">Promo codes</h1>
					<p className="mt-2 max-w-prose text-sm leading-relaxed text-muted-foreground">
						Create invoice credits or vouchers for a free cluster. Organization admins redeem codes under Billing.
					</p>
				</div>
				{creatable.length > 0 && (
					<Button
						variant="submit"
						onClick={() => setCreating((key) => key + 1)}
						className="shrink-0"
					>
						<PlusIcon />
						Create code
					</Button>
				)}
			</div>

			<div className="mt-6">
				{isLoading
					? <p className="text-sm text-muted-foreground">Loading promo codes…</p>
					: isError
					? <p className="text-sm text-destructive">Could not load promo codes.</p>
					: !codes?.length
					? (
						<p className="rounded-xl border border-dashed border-border px-4 py-6 text-sm text-muted-foreground">
							No promo codes yet.
						</p>
					)
					: (
						<PricingTable aria-label="Promo codes">
							<TableHeader>
								<TableRow>
									<TableHead className="w-0" />
									<TableHead>Code</TableHead>
									<TableHead>Gives</TableHead>
									<TableHead>Redeem by</TableHead>
									<TableHead>Redeemed</TableHead>
									<TableHead>Credit</TableHead>
									<TableHead>Status</TableHead>
									<TableHead />
								</TableRow>
							</TableHeader>
							<TableBody>
								{codes.map((code) => {
									const isOpen = expanded === code.id;
									return (
										<Fragment key={code.id}>
											<TableRow>
												<TableCell className="w-0 align-middle">
													<button
														type="button"
														aria-label={`${isOpen ? 'Hide' : 'Show'} redemptions of ${code.id}`}
														aria-expanded={isOpen}
														disabled={code.redemptions === 0}
														onClick={() => setExpanded(isOpen ? null : code.id)}
														className="grid size-8 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-default disabled:opacity-25"
													>
														<ChevronRightIcon
															className={`size-4 transition-transform motion-reduce:transition-none ${
																isOpen ? 'rotate-90' : ''
															}`}
														/>
													</button>
												</TableCell>
												<TableCell className="font-mono">
													<div className="flex items-center gap-1.5">
														{code.id}
														<Button
															type="button"
															size="sm"
															variant="ghost"
															className="h-6 w-6 p-0 shrink-0"
															aria-label={`Copy ${code.id}`}
															onClick={() => copyCode(code.id)}
														>
															<CopyIcon className="w-3.5 h-3.5" aria-hidden="true" />
														</Button>
													</div>
													{code.campaign && (
														<div className="text-xs text-muted-foreground font-sans">{code.campaign}</div>
													)}
												</TableCell>
												<TableCell className="min-w-44 max-w-72 whitespace-normal [overflow-wrap:anywhere]">
													{gives(code)}
												</TableCell>
												<TableCell>{formatDay(code.redeemBy)}</TableCell>
												<TableCell>
													{redeemed(code)}
													{code.overCap && (
														<Badge
															variant="destructive"
															className="ml-2"
															title="Redemptions at the same moment passed the cap"
														>
															Over cap
														</Badge>
													)}
												</TableCell>
												<TableCell className="text-xs">{creditTotals(code)}</TableCell>
												<TableCell>{statusOf(code)}</TableCell>
												<TableCell className="text-right">
													{canWrite(code) && (
														<Button
															variant="ghost"
															size="sm"
															disabled={switching}
															onClick={() => toggle(code)}
														>
															{code.disabledAt ? 'Enable' : 'Disable'}
														</Button>
													)}
												</TableCell>
											</TableRow>
											{isOpen && (
												<TableRow>
													<TableCell colSpan={8} className="whitespace-normal bg-muted/25">
														<PromoCodeRedemptions code={code.id} kind={code.kind} />
													</TableCell>
												</TableRow>
											)}
										</Fragment>
									);
								})}
							</TableBody>
						</PricingTable>
					)}
			</div>

			{creating > 0 && (
				<CreatePromoCodeModal
					key={creating}
					kinds={creatable}
					onClose={() => setCreating(0)}
					onCreated={(code) =>
						toast.success('Promo code created', { description: `${code.id} — share it as written.` })}
				/>
			)}
		</div>
	);
}
