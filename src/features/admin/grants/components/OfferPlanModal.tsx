import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog';
import { Form } from '@/components/ui/form/Form';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toLocalInput } from '@/features/admin/grants/components/GrantFormModal';
import { GrantShapeFields } from '@/features/admin/grants/components/GrantShapeFields';
import { addShapeIssues, ShapeRow, ShapeRowSchema } from '@/features/admin/grants/GrantFormSchema';
import { useOfferGrantMutation, useWithdrawGrantOfferMutation } from '@/features/admin/grants/mutations/useGrantOffer';
import { getClusterInfoQueryOptions, useClusterInfo } from '@/features/cluster/queries/getClusterInfoQuery';
import { AdminClusterGrant } from '@/integrations/api/api.patch';
import { describeOfferPlans, offerEndLabel } from '@/lib/grantOffer';
import { isOrganizationRegionId } from '@/lib/organizationRegionId';
import { describeError } from '@/react-query/queryClient';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useReducer, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';

export interface PlanOffer {
	grant: AdminClusterGrant;
	reason: string;
}

// The grant schema's limit (GrantFormSchema).
const REASON_MAX = 512;

const OfferShapeSchema = z
	.object({ shape: z.array(ShapeRowSchema) })
	.superRefine((values, ctx) => addShapeIssues(values.shape, ctx));
type OfferShapeValues = z.infer<typeof OfferShapeSchema>;

type ShapeEntry = { planId: string; regionId: string | null; quantity?: number };
const shapeKey = (entries: ShapeEntry[]) =>
	entries.map((entry) => `${entry.planId}@${entry.regionId ?? ''}x${entry.quantity ?? 1}`).sort().join(',');

/**
 * A new comp for the cluster, on any regions and plans one scaling update could reach. Nothing changes until someone in
 * the organization who can scale the cluster picks it on the Scaling page; a new one replaces a pending one.
 */
export function OfferPlanModal({ open, onOpenChange, offering }: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	offering: PlanOffer | null;
}) {
	const queryClient = useQueryClient();
	const grant = offering?.grant ?? null;
	const isTrial = grant?.source === 'trial';
	const {
		data: cluster,
		isLoading: clusterLoading,
		isError: clusterFailed,
	} = useClusterInfo(open && (grant?.clusterId ?? false));
	const { mutate: sendOffer, isPending: sending } = useOfferGrantMutation();
	const { mutate: withdraw, isPending: withdrawing } = useWithdrawGrantOfferMutation();
	const isPending = sending || withdrawing;
	const inFlight = useRef(false);

	const regions = cluster?.plans ?? [];
	const openOffer = cluster?.grantOffer ?? null;
	// central-manager refuses an offer for a self-hosted cluster, whose rows carry no region id.
	const selfHosted = regions.some((plan) => !plan.regionId);
	// Only staff change an organization region, directly, so a comp keeps those rows as they are.
	const organizationRows: ShapeEntry[] = regions
		.filter((plan) => isOrganizationRegionId(plan.regionId))
		.map((plan) => ({ planId: plan.planId, regionId: plan.regionId!, quantity: plan.quantity ?? 1 }));
	const form = useForm<OfferShapeValues>({
		resolver: zodResolver(OfferShapeSchema),
		defaultValues: { shape: [] },
		mode: 'onChange',
	});
	// Seeded once per opening, from a read this opening started: a cached copy, or a read already in flight, can miss a
	// region, and a later refetch never discards staff's rows.
	const seeded = useRef(false);
	const opening = useRef(0);
	const [endsAt, setEndsAt] = useState('');
	const [reason, setReason] = useState('');
	const [refusal, setRefusal] = useState<string | null>(null);
	const [, recheck] = useReducer((n: number) => n + 1, 0);

	useEffect(() => {
		opening.current += 1;
		if (!open) { seeded.current = false; }
		if (open) {
			if (grant?.clusterId) { void seedFromFreshRead(grant.clusterId, opening.current); }
			// A trial's end is the trial's, not the comp's.
			setEndsAt(isTrial ? '' : toLocalInput(grant?.endsAt));
			setReason(offering?.reason ?? '');
			setRefusal(null);
		}
	}, [open, offering, grant?.endsAt, grant?.clusterId, isTrial, queryClient]);

	async function seedFromFreshRead(clusterId: string, thisOpening: number) {
		const options = getClusterInfoQueryOptions(clusterId);
		await queryClient.cancelQueries({ queryKey: options.queryKey, exact: true });
		const fresh = await queryClient.fetchQuery({ ...options, staleTime: 0 }).catch(() => null);
		if (!fresh || opening.current !== thisOpening) { return; }
		seeded.current = true;
		form.reset({
			shape: (fresh.plans ?? [])
				.filter((plan) => plan.regionId && !isOrganizationRegionId(plan.regionId))
				.map((plan): ShapeRow => ({ planId: plan.planId, regionId: plan.regionId! })),
		});
	}

	const rows = form.watch('shape');
	const shape: ShapeEntry[] = [
		...rows.map((row) => ({ planId: row.planId, regionId: row.regionId || null })),
		...organizationRows,
	];
	const rowsComplete = rows.every((row) => row.planId && row.regionId);
	// The Scaling page applies a comp with a form that runs one plan in every region, organization regions included,
	// and those keep their plan.
	const onePlan = new Set([...rows, ...organizationRows].map((row) => row.planId)).size <= 1;
	const organizationPlanId = organizationRows[0]?.planId;
	const runsAlready = shapeKey(shape) === shapeKey(regions.map((plan) => ({
		planId: plan.planId,
		regionId: plan.regionId ?? null,
		quantity: plan.quantity ?? 1,
	})));
	const missingEnd = isTrial && !endsAt;
	const untouchedEnd = !isTrial && !!grant?.endsAt && endsAt === toLocalInput(grant.endsAt);
	// The input drops seconds; an end staff left alone is checked, and sent, as the comp has it.
	const endInFuture = (now: number) => !endsAt || new Date(untouchedEnd ? grant!.endsAt! : endsAt).getTime() > now;
	const endProblem = endInFuture(Date.now()) ? null : 'The comp has to end in the future.';
	const reasonProblem = reason.trim().length > REASON_MAX ? `Keep the reason to ${REASON_MAX} characters.` : null;
	const canSubmit = !!grant?.clusterId && !!cluster && seeded.current && !selfHosted && shape.length > 0 && rowsComplete
		&& onePlan && !runsAlready
		&& !missingEnd && !endProblem && !!reason.trim() && !reasonProblem && !isPending;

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
					toast.success('Comp created', {
						description: 'Someone in the organization who can scale the cluster picks it on its Scaling page.',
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
			onSuccess: (result) =>
				result.withdrawnOfferId
					? toast.success('Pending comp withdrawn')
					: toast.info('There was no pending comp to withdraw: it was taken or withdrawn already.'),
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
				<DialogTitle className="pr-8">New comp for this cluster</DialogTitle>
				<DialogDescription>
					{grant
						? `${grant.clusterId}'s organization picks this comp under Available grants on the cluster's Scaling page, which scales the cluster to it at no charge and replaces ${grant.source} grant ${grant.id}. Nothing changes until then.`
						: ''}
				</DialogDescription>

				<div className="flex flex-col gap-4">
					{openOffer && (
						<Alert>
							<AlertDescription className="flex flex-col gap-2">
								<span>
									Pending comp: {describeOfferPlans(openOffer, regions)},{' '}
									{offerEndLabel(openOffer.endsAt)}. Not picked yet; a new comp replaces it.
								</span>
								<Button
									type="button"
									variant="outline"
									className="self-start"
									disabled={isPending}
									onClick={onWithdraw}
								>
									{withdrawing ? 'Withdrawing…' : 'Withdraw pending comp'}
								</Button>
							</AlertDescription>
						</Alert>
					)}

					{clusterLoading && <p className="text-xs text-muted-foreground">Loading the cluster's regions…</p>}
					{clusterFailed && (
						<p className="text-xs text-destructive">Could not load the cluster's plans; close and try again.</p>
					)}
					{selfHosted
						? <p className="text-xs text-destructive">A self-hosted cluster can't be offered a new comp.</p>
						: cluster && (
							<Form {...form}>
								<GrantShapeFields
									enabled={open}
									label="Regions and plans"
									hint="Starts as what the cluster runs now. Add, drop or re-plan regions; scaling to this comp has to keep at least one of the cluster's regions."
								/>
							</Form>
						)}
					{organizationRows.length > 0 && (
						<p className="text-xs text-muted-foreground">
							The cluster's organization regions stay as they are; change those directly.
						</p>
					)}
					{!onePlan && (
						<p className="text-xs text-destructive">
							{organizationPlanId
								? `Organization regions keep their plan, so every region stays on ${organizationPlanId}.`
								: 'Use one plan for every region: that is how the cluster is scaled to the comp.'}
						</p>
					)}
					{cluster && !selfHosted && runsAlready && (
						<p className="text-xs text-muted-foreground">That is what the cluster runs now.</p>
					)}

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
							placeholder="Why this cluster gets a comp on these plans"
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
						{sending ? 'Creating…' : openOffer ? 'Replace pending comp' : 'Create comp'}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
