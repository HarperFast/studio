import { ServerRefusal } from '@/components/ServerRefusal';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { formatUtc, fromUtcInputValue, toUtcInputValue } from '@/features/upgrades/format';
import { moveCycleDate } from '@/features/upgrades/mutations';
import { upgradeCyclesQueryOptions, upgradeScheduleQueryOptions } from '@/features/upgrades/queries';
import type { NextCycle } from '@/features/upgrades/types';
import { errorStatus } from '@/lib/errorStatus';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useId, useState } from 'react';

/**
 * Moves this cycle's stage or production date earlier. Central manager holds every rule (never later than the slot,
 * until the day before, inside the window, clear of blackouts, a working day apart) and words each refusal, so the
 * form sends what was entered and shows the answer.
 */
export function MoveDateForm({ organizationId, cycle, field, offHours }: {
	organizationId: string;
	cycle: NextCycle;
	field: 'stageAt' | 'productionAt';
	offHours: boolean;
}) {
	const label = field === 'stageAt' ? 'stage' : 'production';
	const inputId = useId();
	const queryClient = useQueryClient();
	const [open, setOpen] = useState(false);
	const [value, setValue] = useState(() => toUtcInputValue(cycle[field]));
	const [problem, setProblem] = useState<string | null>(null);
	const move = useMutation({
		mutationFn: (to: string) => moveCycleDate(cycle.id, field, to),
		meta: { skipGlobalErrorToast: true },
		onError: (error) => {
			if ((errorStatus(error) ?? 500) >= 500) { console.error(error); }
		},
		onSuccess: async () => {
			setOpen(false);
			await Promise.all([
				queryClient.invalidateQueries({ queryKey: upgradeScheduleQueryOptions(organizationId).queryKey }),
				queryClient.invalidateQueries({ queryKey: upgradeCyclesQueryOptions(organizationId).queryKey }),
			]);
		},
	});

	if (!open) {
		return (
			<Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
				Move the {label} date earlier
			</Button>
		);
	}

	const onSubmit = (event: FormEvent) => {
		event.preventDefault();
		const to = fromUtcInputValue(value);
		if (!to) {
			setProblem('Enter a date and time.');
			return;
		}
		setProblem(null);
		move.mutate(to);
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
					value={value}
					onChange={(event) => setValue(event.target.value)}
				/>
				<Button type="submit" variant="positive" size="sm" disabled={move.isPending}>
					{move.isPending ? 'Moving…' : 'Move'}
				</Button>
				<Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>Cancel</Button>
			</div>
			<p className="text-xs text-muted-foreground">
				This month only, and earlier only: no later than {formatUtc(slotDate)}.
				{offHours ? ' Monday to Thursday,' : ' Monday to Thursday, 15:00 to 23:00 UTC,'} until the day before.
			</p>
			{problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
			{move.isError && <ServerRefusal title={`The ${label} date wasn't moved`} error={move.error} />}
		</form>
	);
}
