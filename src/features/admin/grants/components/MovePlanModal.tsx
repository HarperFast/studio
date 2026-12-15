import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toLocalInput } from '@/features/admin/grants/components/GrantFormModal';
import { useMovePlanMutation } from '@/features/admin/grants/mutations/useMovePlan';
import { grantsQueryKey } from '@/features/admin/grants/queries/getGrants';
import { getPlansQueryOptions } from '@/features/admin/plans/queries/getPlans';
import { getClusterInfoQueryOptions, useClusterInfo } from '@/features/cluster/queries/getClusterInfoQuery';
import { AdminClusterGrant } from '@/integrations/api/api.patch';
import { describeError } from '@/react-query/queryClient';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

export interface PlanMove {
	grant: AdminClusterGrant;
	reason: string;
}

// The grant schema's limit (GrantFormSchema).
const REASON_MAX = 512;

export function MovePlanModal({ open, onOpenChange, moving }: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	moving: PlanMove | null;
}) {
	const queryClient = useQueryClient();
	const grant = moving?.grant ?? null;
	const isTrial = grant?.source === 'trial';
	const { data: cluster, isLoading: clusterLoading, isError: clusterFailed } = useClusterInfo(
		open && (grant?.clusterId ?? false),
	);
	const { data: plans, isLoading: plansLoading, isError: plansFailed } = useQuery({
		...getPlansQueryOptions(),
		enabled: open,
	});
	const { mutate: move, isPending } = useMovePlanMutation();
	const inFlight = useRef(false);

	const regions = cluster?.plans ?? [];
	// Keyed by row: a self-hosted cluster's rows carry no region id.
	const [targets, setTargets] = useState<Record<number, string>>({});
	const [endsAt, setEndsAt] = useState('');
	const [reason, setReason] = useState('');
	const [refusal, setRefusal] = useState<string | null>(null);
	const initialEndsAt = isTrial ? '' : toLocalInput(grant?.endsAt);

	useEffect(() => {
		if (open) {
			setTargets({});
			setEndsAt(initialEndsAt);
			setReason(moving?.reason ?? '');
			setRefusal(null);
		}
	}, [open, moving, initialEndsAt]);

	// central-manager refuses a lower plan level or another deployment type on a region it keeps.
	const choicesFor = useMemo(() => {
		const catalogue = plans ?? [];
		const planById = new Map(catalogue.map((plan) => [plan.id, plan]));
		return (currentPlanId: string) => {
			const current = planById.get(currentPlanId);
			if (!current) { return null; }
			return catalogue
				.filter((plan) =>
					(plan.status === 'ACTIVE' || plan.id === currentPlanId)
					&& plan.deploymentType === current.deploymentType && plan.planLevel >= current.planLevel
				)
				.sort((a, b) => a.planLevel - b.planLevel || a.id.localeCompare(b.id));
		};
	}, [plans]);
	const targetFor = (row: number, currentPlanId: string) => targets[row] ?? currentPlanId;
	const changesAPlan = regions.some((plan, row) => targetFor(row, plan.planId) !== plan.planId);
	const missingEnd = isTrial && !endsAt;
	const endChanged = endsAt !== initialEndsAt || isTrial;
	const endProblem = endChanged && endsAt && !(new Date(endsAt).getTime() > Date.now())
		? 'The comp has to end in the future.'
		: null;
	const reasonProblem = reason.trim().length > REASON_MAX ? `Keep the reason to ${REASON_MAX} characters.` : null;
	const canSubmit = !!grant?.clusterId && regions.length > 0 && changesAPlan && !missingEnd && !endProblem
		&& !!reason.trim() && !reasonProblem && !isPending;

	const onSubmit = () => {
		if (!grant?.clusterId || !canSubmit || inFlight.current) { return; }
		const shape = regions.map((plan, row) => ({
			planId: targetFor(row, plan.planId),
			regionId: plan.regionId || null,
			...((plan.quantity ?? 1) > 1 ? { quantity: plan.quantity } : {}),
		}));
		// An untouched end is left out, so a comp-to-comp move keeps the old comp's end and its policy.
		const end = endChanged ? { endsAt: endsAt ? new Date(endsAt).toISOString() : null } : {};
		const clusterQueryKey = getClusterInfoQueryOptions(grant.clusterId).queryKey;
		inFlight.current = true;
		setRefusal(null);
		move(
			{ clusterId: grant.clusterId, replaceGrantId: grant.id, shape, reason: reason.trim(), ...end },
			{
				onSuccess: (result) => {
					toast.success('Cluster moved to the new plan', { description: `New comp ${result.id}` });
					void queryClient.invalidateQueries({ queryKey: grantsQueryKey });
					void queryClient.invalidateQueries({ queryKey: clusterQueryKey });
					onOpenChange(false);
				},
				onError: (error) => {
					const status = (error as { response?: { status?: number } }).response?.status;
					if (status != null && status < 500 && status !== 408) {
						setRefusal(describeError(error).message);
						return;
					}
					// A timeout, 408 or 5xx may have moved it; the list shows whether it did.
					void queryClient.invalidateQueries({ queryKey: grantsQueryKey });
					void queryClient.invalidateQueries({ queryKey: clusterQueryKey });
					toast.error('Could not confirm the cluster moved', {
						description: 'Check the grants list before trying again.',
					});
					onOpenChange(false);
				},
				onSettled: () => {
					inFlight.current = false;
				},
			},
		);
	};

	return (
		<Dialog open={open} onOpenChange={(next) => (next || (!isPending && !inFlight.current)) && onOpenChange(next)}>
			<DialogContent className="pricing-dialog w-[calc(100%-2rem)] max-w-lg max-h-[calc(100%-2rem)] lg:max-w-lg">
				<DialogTitle className="pr-8">Move to a different plan</DialogTitle>
				<DialogDescription>
					{grant
						? `${grant.clusterId} moves to the plans below under a new comp, replacing ${grant.source} grant ${grant.id}. Nothing is charged, and the regions stay as they are.`
						: ''}
				</DialogDescription>

				<div className="flex flex-col gap-4">
					<div className="flex flex-col gap-2">
						<Label>Plan per region</Label>
						{(clusterLoading || plansLoading) && (
							<p className="text-xs text-muted-foreground">Loading the cluster's regions…</p>
						)}
						{(clusterFailed || plansFailed) && (
							<p className="text-xs text-destructive">Could not load the cluster's plans; close and try again.</p>
						)}
						{regions.map((plan, row) => {
							const regionId = plan.regionId ?? '';
							const choices = choicesFor(plan.planId);
							return (
								<div key={row} className="grid grid-cols-[1fr_1fr] items-center gap-2">
									<span className="text-sm">
										{plan.region ?? regionId}
										{(plan.quantity ?? 1) > 1 ? ` ×${plan.quantity}` : ''}
										<span className="block text-xs font-light opacity-60">now {plan.planId}</span>
										{plans && !choices && (
											<span className="block text-xs text-destructive">
												Not in the plan catalogue, so it can't be moved here.
											</span>
										)}
									</span>
									<Select
										value={targetFor(row, plan.planId)}
										onValueChange={(planId) => setTargets((prev) => ({ ...prev, [row]: planId }))}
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
						<Label htmlFor="move-plan-ends">Comp ends</Label>
						<Input
							id="move-plan-ends"
							type="datetime-local"
							value={endsAt}
							onChange={(event) => setEndsAt(event.target.value)}
						/>
						<p className="text-xs text-muted-foreground">
							{isTrial
								? "Required: the comp does not take over the trial's end."
								: 'Kept from the current comp unless you change it. Leave empty for a comp that never expires.'}
						</p>
						{endProblem && <p className="text-xs text-destructive">{endProblem}</p>}
					</div>

					<div className="flex flex-col gap-2">
						<Label htmlFor="move-plan-reason">Reason</Label>
						<Input
							id="move-plan-reason"
							placeholder="Why this cluster moves plan under a comp"
							value={reason}
							onChange={(event) => setReason(event.target.value)}
						/>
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
						{isPending ? 'Moving…' : 'Move plan'}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
