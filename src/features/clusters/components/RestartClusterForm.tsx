import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radioGroup';
import { drainedRestartEstimate, drainedRestartRefusal, maxDrainedBatchSize } from '@/features/cluster/drainedRestart';
import { getClusterInfoQueryOptions } from '@/features/cluster/queries/getClusterInfoQuery';
import { InstancesAtATime } from '@/features/clusters/components/InstancesAtATime';
import type { ContainerStrategy, RestartChoice } from '@/integrations/api/cluster/containerOperation';
import { cn } from '@/lib/cn';
import { useQuery } from '@tanstack/react-query';
import { type FormEvent, type ReactNode, useId, useState } from 'react';

const CLUSTER_POLL_MS = 10_000;

/** Mounted with the open dialog, so every opening starts from the recommended choice. */
export function RestartClusterForm({ clusterId, isPending, onCancel, onConfirm }: {
	clusterId: string;
	isPending: boolean;
	onCancel: () => void;
	onConfirm: (choice: RestartChoice) => void;
}) {
	const [strategy, setStrategy] = useState<ContainerStrategy>('rolling');
	const [chosenSize, setChosenSize] = useState(1);
	// The clusters list's record has no instances, and they can change while the dialog is open.
	const { data: cluster, isError } = useQuery(getClusterInfoQueryOptions(clusterId, CLUSTER_POLL_MS));
	const max = cluster ? maxDrainedBatchSize(cluster) : 1;
	const batchSize = Math.min(chosenSize, max);
	const refusal = cluster
		? drainedRestartRefusal(cluster)
		: isError
		? 'Studio couldn’t check whether this cluster can do this. Close this and try again.'
		: 'Checking this cluster’s instances…';
	const drained = strategy === 'drained';

	const submit = (event: FormEvent) => {
		event.preventDefault();
		// React passes a portaled form's submit on to the form around it, if any.
		event.stopPropagation();
		if (drained && refusal) { return; }
		onConfirm(strategy === 'drained' ? { strategy, batchSize } : { strategy });
	};

	return (
		<form onSubmit={submit} className="grid gap-4">
			<RadioGroup
				aria-label="How to restart"
				value={strategy}
				onValueChange={(value) => setStrategy(value as ContainerStrategy)}
			>
				<Choice
					value="rolling"
					label={
						<>
							Rolling <span className="text-xs font-normal text-muted-foreground">(recommended)</span>
						</>
					}
				>
					One instance at a time, waiting for each to rejoin before moving on. Requests to an instance can fail while it
					restarts.
				</Choice>
				<Choice
					value="drained"
					label="Move traffic away first"
					disabled={!!refusal}
					note={refusal ?? (cluster && drainedRestartEstimate(cluster, batchSize))}
					extra={drained && !refusal && (
						<InstancesAtATime className="mt-3" value={batchSize} max={max} onChange={setChosenSize} />
					)}
				>
					Takes instances out of the load balancer, waits for traffic to move to the others, restarts them, then puts
					them back. Fewest failed requests, though long-lived connections such as WebSockets can still drop. Once
					started it can’t be canceled, and other changes to the cluster wait until it finishes.
				</Choice>
				<Choice value="parallel" label="Parallel">
					All instances at once. Faster, but the whole cluster is briefly offline.
				</Choice>
			</RadioGroup>
			<DialogFooter>
				<Button type="button" variant="defaultOutline" onClick={onCancel}>Cancel</Button>
				<Button type="submit" variant="submit" disabled={isPending || (drained && !!refusal)}>Restart cluster</Button>
			</DialogFooter>
		</form>
	);
}

function Choice({ value, label, disabled, note, extra, children }: {
	value: ContainerStrategy;
	label: ReactNode;
	disabled?: boolean;
	/** The estimate, or why the choice is disabled: never faded with it. */
	note?: ReactNode;
	extra?: ReactNode;
	children: ReactNode;
}) {
	const id = useId();
	return (
		<div className="rounded-lg border border-border p-4 transition-colors has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-accent/50">
			<div className="flex items-start gap-3">
				<RadioGroupItem
					id={id}
					value={value}
					disabled={disabled}
					aria-describedby={`${id}-detail${note ? ` ${id}-note` : ''}`}
					className="mt-0.5"
				/>
				<div className="min-w-0 flex-1 text-sm">
					<Label
						htmlFor={id}
						className={cn('block text-base font-medium leading-snug', disabled && 'cursor-not-allowed opacity-50')}
					>
						{label}
					</Label>
					<p id={`${id}-detail`} className="mt-1 text-muted-foreground">{children}</p>
					{note && <p id={`${id}-note`} className="mt-2">{note}</p>}
					{extra}
				</div>
			</div>
		</div>
	);
}
