import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ServerRefusal } from '@/components/ServerRefusal';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { fromUtcInputValue, toUtcInputValue } from '@/features/upgrades/format';
import { moveCycleDate } from '@/features/upgrades/mutations';
import { upgradeScheduleQueryOptions } from '@/features/upgrades/queries';
import type { NextCycle } from '@/features/upgrades/types';
import { errorStatus } from '@/lib/errorStatus';
import { formatUtc } from '@/lib/utcTime';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useId, useRef, useState } from 'react';

/**
 * Moves this cycle's stage or production date earlier. Central manager holds every rule (never later than the slot,
 * until the day before, inside the upgrade hours, clear of blackouts, a working day apart) and words each refusal, so
 * the form asks the admin to confirm the current and proposed times, sends that, and shows the answer.
 */
export function MoveDateForm({ organizationId, cycle, field }: {
	organizationId: string;
	cycle: NextCycle;
	field: 'stageAt' | 'productionAt';
}) {
	const label = field === 'stageAt' ? 'stage' : 'production';
	const inputId = useId();
	const hintId = useId();
	const problemId = useId();
	const queryClient = useQueryClient();
	const opener = useRef<HTMLButtonElement>(null);
	const [open, setOpen] = useState(false);
	const [value, setValue] = useState(() => toUtcInputValue(cycle[field]));
	const [problem, setProblem] = useState<string | null>(null);
	const [proposed, setProposed] = useState<string | null>(null);
	const [moved, setMoved] = useState<string | null>(null);
	const move = useMutation({
		mutationFn: (to: string) => moveCycleDate(cycle.id, field, to),
		meta: { skipGlobalErrorToast: true },
		onError: (error) => {
			if ((errorStatus(error) ?? 500) >= 500) { console.error(error); }
		},
		onSuccess: async (_result, to) => {
			setOpen(false);
			setMoved(to);
			requestAnimationFrame(() => opener.current?.focus());
			await Promise.all([
				queryClient.invalidateQueries({ queryKey: upgradeScheduleQueryOptions(organizationId).queryKey }),
				queryClient.invalidateQueries({ queryKey: ['upgrade-cycles', organizationId] }),
			]);
		},
	});
	const close = () => {
		setOpen(false);
		setProblem(null);
		move.reset();
		// Back to the button that opened the form, which the form replaced.
		requestAnimationFrame(() => opener.current?.focus());
	};

	if (!open) {
		return (
			<div className="space-y-1">
				<Button
					ref={opener}
					type="button"
					variant="outline"
					size="sm"
					onClick={() => {
						setValue(toUtcInputValue(cycle[field]));
						setMoved(null);
						setOpen(true);
					}}
				>
					Move the {label} date earlier
				</Button>
				{moved && (
					<p role="status" className="text-sm text-muted-foreground">
						The {label} date moved to {formatUtc(moved)}.
					</p>
				)}
			</div>
		);
	}

	const current = toUtcInputValue(cycle[field]);
	const unchanged = value === current;
	const onSubmit = (event: FormEvent) => {
		event.preventDefault();
		const to = fromUtcInputValue(value);
		if (!to) {
			setProblem('Enter a date and time.');
			return;
		}
		setProblem(null);
		setProposed(to);
	};
	const slotDate = cycle.moved?.[field]?.from ?? cycle[field];

	return (
		<form noValidate onSubmit={onSubmit} className="space-y-2 rounded-md border p-3">
			<Label htmlFor={inputId}>New {label} date (UTC)</Label>
			<div className="flex flex-wrap items-center gap-2">
				<Input
					id={inputId}
					type="datetime-local"
					className="w-auto"
					aria-describedby={problem ? `${hintId} ${problemId}` : hintId}
					aria-invalid={problem ? true : undefined}
					value={value}
					disabled={move.isPending}
					onChange={(event) => {
						setValue(event.target.value);
						setProblem(null);
						move.reset();
					}}
				/>
				<Button type="submit" variant="positive" size="sm" disabled={move.isPending || unchanged || !value}>
					{move.isPending ? 'Moving…' : 'Move'}
				</Button>
				<Button type="button" variant="ghost" size="sm" disabled={move.isPending} onClick={close}>Cancel</Button>
			</div>
			<p id={hintId} className="text-xs text-muted-foreground">
				Earlier only, and this month only: no later than{' '}
				{formatUtc(slotDate)}. Harper checks the rest (its upgrade hours, working days, periods without upgrades) and
				says if a time can't be used.
			</p>
			{problem && <p id={problemId} role="alert" className="text-sm text-destructive">{problem}</p>}
			{move.isError && <ServerRefusal title={`The ${label} date wasn't moved`} error={move.error} />}
			<ConfirmDialog
				open={proposed !== null}
				onOpenChange={(next) => !next && setProposed(null)}
				title={`Move the ${label} upgrade earlier?`}
				confirmLabel={`Move the ${label} date`}
				onConfirm={() => {
					if (proposed) { move.mutate(proposed); }
					setProposed(null);
				}}
			>
				<p>
					From <strong>{formatUtc(cycle[field])}</strong>
					<br />
					to <strong>{proposed ? formatUtc(proposed) : '—'}</strong>
				</p>
				<p>
					Your {label} clusters upgrade at the new time, and the upgrade notice tells your organization's members.
				</p>
			</ConfirmDialog>
		</form>
	);
}
