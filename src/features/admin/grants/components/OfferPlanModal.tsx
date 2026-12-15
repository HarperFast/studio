import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toLocalInput } from '@/features/admin/grants/components/GrantFormModal';
import { useOfferGrantMutation, useWithdrawGrantOfferMutation } from '@/features/admin/grants/mutations/useGrantOffer';
import { getPlansQueryOptions } from '@/features/admin/plans/queries/getPlans';
import { getClusterInfoQueryOptions, useClusterInfo } from '@/features/cluster/queries/getClusterInfoQuery';
import { AdminClusterGrant } from '@/integrations/api/api.patch';
import { describeOfferPlans, offerEndLabel } from '@/lib/grantOffer';
import { describeError } from '@/react-query/queryClient';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { toast } from 'sonner';

export interface PlanOffer {
	grant: AdminClusterGrant;
	reason: string;
}

// The grant schema's limit (GrantFormSchema).
const REASON_MAX = 512;

// Nothing changes until the organization accepts from the scaling page; a new offer replaces an open one.
export function OfferPlanModal({ open, onOpenChange, offering }: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	offering: PlanOffer | null;
}) {
	const queryClient = useQueryClient();
	const grant = offering?.grant ?? null;
	const isTrial = grant?.source === 'trial';
	const { data: cluster, isLoading: clusterLoading, isError: clusterFailed } = useClusterInfo(
		open && (grant?.clusterId ?? false),
	);
	const { data: plans, isLoading: plansLoading, isError: plansFailed } = useQuery({
		...getPlansQueryOptions(),
		enabled: open,
	});
	const { mutate: sendOffer, isPending: sending } = useOfferGrantMutation();
	const { mutate: withdraw, isPending: withdrawing } = useWithdrawGrantOfferMutation();
	const isPending = sending || withdrawing;
	const inFlight = useRef(false);

	const regions = cluster?.plans ?? [];
	const openOffer = cluster?.grantOffer ?? null;
	// central-manager refuses an offer for a self-hosted cluster, whose rows carry no region id.
	const selfHosted = regions.some((plan) => !plan.regionId);
	// Keyed by region, so a refetch that reorders the rows keeps each choice on its region.
	const [targets, setTargets] = useState<Record<string, string>>({});
	const [endsAt, setEndsAt] = useState('');
	const [reason, setReason] = useState('');
	const [refusal, setRefusal] = useState<string | null>(null);
	const [, recheck] = useReducer((n: number) => n + 1, 0);

	useEffect(() => {
		if (open) {
			setTargets({});
			// A trial's end is the trial's, not the comp's.
			setEndsAt(isTrial ? '' : toLocalInput(grant?.endsAt));
			setReason(offering?.reason ?? '');
			setRefusal(null);
		}
	}, [open, offering, grant?.endsAt, isTrial]);

	// central-manager refuses a lower plan level or another deployment type on a region it keeps.
	const choicesByPlan = useMemo(() => {
		const catalogue = plans ?? [];
		const choices = new Map<string, typeof catalogue>();
		for (const current of catalogue) {
			choices.set(
				current.id,
				catalogue
					.filter((plan) =>
						(plan.status === 'ACTIVE' || plan.id === current.id)
						&& plan.deploymentType === current.deploymentType && plan.planLevel >= current.planLevel
					)
					.sort((a, b) => a.planLevel - b.planLevel || a.id.localeCompare(b.id)),
			);
		}
		return choices;
	}, [plans]);
	const targetFor = (regionId: string | null | undefined, currentPlanId: string) =>
		(regionId && targets[regionId]) || currentPlanId;
	const changesAPlan = regions.some((plan) => targetFor(plan.regionId, plan.planId) !== plan.planId);
	const missingEnd = isTrial && !endsAt;
	const untouchedEnd = !isTrial && !!grant?.endsAt && endsAt === toLocalInput(grant.endsAt);
	// The input drops seconds; an end staff left alone is checked, and sent, as the comp has it.
	const endInFuture = (now: number) => !endsAt || new Date(untouchedEnd ? grant!.endsAt! : endsAt).getTime() > now;
	const endProblem = endInFuture(Date.now()) ? null : 'The comp has to end in the future.';
	const reasonProblem = reason.trim().length > REASON_MAX ? `Keep the reason to ${REASON_MAX} characters.` : null;
	// central-manager checks every row's plan, kept ones included, against the catalogue.
	const allListed = regions.every((plan) => choicesByPlan.has(plan.planId));
	const canSubmit = !!grant?.clusterId && regions.length > 0 && !selfHosted && allListed && changesAPlan && !missingEnd
		&& !endProblem && !!reason.trim() && !reasonProblem && !isPending;

	const refreshCluster = (clusterId: string) =>
		void queryClient.invalidateQueries({ queryKey: getClusterInfoQueryOptions(clusterId).queryKey });

	const onSubmit = () => {
		if (!grant?.clusterId || !canSubmit || inFlight.current) { return; }
		// The dialog may have sat open past the end it shows: render again to show that under the field.
		if (!endInFuture(Date.now())) {
			recheck();
			return;
		}
		const clusterId = grant.clusterId;
		const shape = regions.map((plan) => ({
			planId: targetFor(plan.regionId, plan.planId),
			regionId: plan.regionId ?? null,
			...((plan.quantity ?? 1) > 1 ? { quantity: plan.quantity } : {}),
		}));
		inFlight.current = true;
		setRefusal(null);
		sendOffer(
			{
				clusterId,
				replaceGrantId: grant.id,
				shape,
				endsAt: untouchedEnd ? grant.endsAt! : endsAt ? new Date(endsAt).toISOString() : null,
				reason: reason.trim(),
			},
			{
				onSuccess: () => {
					toast.success('Offer sent', {
						description: "The organization accepts it from the cluster's scaling page.",
					});
					onOpenChange(false);
				},
				// Sending it again is safe: a new offer replaces the open one.
				onError: (error) => setRefusal(describeError(error).message),
				onSettled: () => {
					inFlight.current = false;
					refreshCluster(clusterId);
				},
			},
		);
	};

	const onWithdraw = () => {
		if (!grant?.clusterId || inFlight.current) { return; }
		const clusterId = grant.clusterId;
		inFlight.current = true;
		setRefusal(null);
		withdraw(clusterId, {
			onSuccess: () => toast.success('Offer withdrawn'),
			onError: (error) => setRefusal(describeError(error).message),
			onSettled: () => {
				inFlight.current = false;
				refreshCluster(clusterId);
			},
		});
	};

	return (
		<Dialog open={open} onOpenChange={(next) => (next || (!isPending && !inFlight.current)) && onOpenChange(next)}>
			<DialogContent className="pricing-dialog w-[calc(100%-2rem)] max-w-lg max-h-[calc(100%-2rem)] lg:max-w-lg">
				<DialogTitle className="pr-8">Offer a different plan</DialogTitle>
				<DialogDescription>
					{grant
						? `${grant.clusterId}'s organization can move it to the plans below at no charge, from the cluster's scaling page. Accepting replaces ${grant.source} grant ${grant.id} with a comp; nothing changes until then.`
						: ''}
				</DialogDescription>

				<div className="flex flex-col gap-4">
					{openOffer && (
						<Alert>
							<AlertDescription className="flex flex-col gap-2">
								<span>
									Open offer: {describeOfferPlans(openOffer, regions)},{' '}
									{offerEndLabel(openOffer.endsAt)}. Not accepted yet; a new offer replaces it.
								</span>
								<Button
									type="button"
									variant="outline"
									className="self-start"
									disabled={isPending}
									onClick={onWithdraw}
								>
									{withdrawing ? 'Withdrawing…' : 'Withdraw offer'}
								</Button>
							</AlertDescription>
						</Alert>
					)}

					<div className="flex flex-col gap-2">
						<Label>Plan per region</Label>
						{(clusterLoading || plansLoading) && (
							<p className="text-xs text-muted-foreground">Loading the cluster's regions…</p>
						)}
						{(clusterFailed || plansFailed) && (
							<p className="text-xs text-destructive">Could not load the cluster's plans; close and try again.</p>
						)}
						{selfHosted && (
							<p className="text-xs text-destructive">
								A self-hosted cluster can't be offered a different plan.
							</p>
						)}
						{regions.map((plan, row) => {
							const regionId = plan.regionId ?? '';
							const choices = choicesByPlan.get(plan.planId);
							return (
								<div key={regionId || row} className="grid grid-cols-[1fr_1fr] items-center gap-2">
									<span className="text-sm">
										{plan.region ?? regionId}
										{(plan.quantity ?? 1) > 1 ? ` ×${plan.quantity}` : ''}
										<span className="block text-xs font-light opacity-60">now {plan.planId}</span>
										{plans && !choices && (
											<span className="block text-xs text-destructive">
												Not in the plan catalogue, so it can't be offered here.
											</span>
										)}
									</span>
									<Select
										value={targetFor(plan.regionId, plan.planId)}
										disabled={!choices || selfHosted}
										onValueChange={(planId) => setTargets((prev) => ({ ...prev, [regionId]: planId }))}
									>
										<SelectTrigger className="w-full" aria-label={`Plan for ${plan.region ?? regionId}`}>
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											{(choices ?? [{ id: plan.planId }]).map((choice) => (
												<SelectItem key={choice.id} value={choice.id}>
													{choice.id}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
								</div>
							);
						})}
					</div>

					<div className="flex flex-col gap-2">
						<Label htmlFor="offer-plan-ends">Comp ends</Label>
						<Input
							id="offer-plan-ends"
							type="datetime-local"
							value={endsAt}
							onChange={(event) => setEndsAt(event.target.value)}
						/>
						<p className="text-xs text-muted-foreground">
							{isTrial
								? "Required: the comp does not take over the trial's end."
								: "Starts as the current comp's end. Leave empty for a comp that never expires."}
						</p>
						{endProblem && <p className="text-xs text-destructive">{endProblem}</p>}
					</div>

					<div className="flex flex-col gap-2">
						<Label htmlFor="offer-plan-reason">Reason</Label>
						<Input
							id="offer-plan-reason"
							placeholder="Why this cluster is offered a comp on these plans"
							value={reason}
							onChange={(event) => setReason(event.target.value)}
						/>
						<p className="text-xs text-muted-foreground">For the audit trail; the organization does not see it.</p>
						{reasonProblem && <p className="text-xs text-destructive">{reasonProblem}</p>}
					</div>

					{refusal && (
						<Alert variant="destructive">
							<AlertDescription>{refusal}</AlertDescription>
						</Alert>
					)}
				</div>

				<DialogFooter className="gap-2">
					<Button
						type="button"
						variant="ghost"
						disabled={isPending}
						onClick={() => !inFlight.current && onOpenChange(false)}
					>
						Cancel
					</Button>
					<Button type="button" variant="submit" disabled={!canSubmit} onClick={onSubmit}>
						{sending ? 'Sending…' : openOffer ? 'Replace offer' : 'Send offer'}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
