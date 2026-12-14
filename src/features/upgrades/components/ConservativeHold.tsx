import { ServerRefusal } from '@/components/ServerRefusal';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { formatUtc } from '@/features/upgrades/format';
import { setConservativeHold } from '@/features/upgrades/mutations';
import { upgradeScheduleQueryOptions } from '@/features/upgrades/queries';
import type { NextCycle, UpgradeHold } from '@/features/upgrades/types';
import { errorStatus } from '@/lib/errorStatus';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useId } from 'react';

/**
 * The conservative track's standing hold. Central manager never refuses a change once a cycle has started: each cycle
 * applies the hold as it stands when it chooses its build and keeps what it chose, so a chosen cycle is said plainly
 * here instead.
 */
export function ConservativeHold({
	organizationId,
	hold,
	cycle,
	canManage,
}: {
	organizationId: string;
	hold: UpgradeHold | null;
	cycle: NextCycle | null;
	canManage: boolean;
}) {
	const id = useId();
	const queryClient = useQueryClient();
	const change = useMutation({
		mutationFn: (on: boolean) => setConservativeHold(organizationId, on),
		meta: { skipGlobalErrorToast: true },
		onError: (error) => {
			if ((errorStatus(error) ?? 500) >= 500) { console.error(error); }
		},
		onSuccess: () => queryClient.invalidateQueries({ queryKey: upgradeScheduleQueryOptions(organizationId).queryKey }),
	});
	const on = hold?.on === true;
	const keptMinors = cycle?.hold?.minors ? Object.values(cycle.hold.minors) : [];

	return (
		<>
			<div className="flex items-center gap-3">
				<Switch
					id={id}
					checked={on}
					disabled={!canManage || change.isPending}
					onCheckedChange={(next) => change.mutate(next)}
				/>
				<Label htmlFor={id}>Hold on the current minor</Label>
			</div>
			<p className="text-muted-foreground">
				While the hold is on, your clusters stay on the Harper minor they run and take its patches, never more than one
				minor behind the newest recommended build. With it off, each upgrade takes the newest recommended build.
			</p>
			{cycle?.pins && (
				<p>
					This month's upgrade already chose its build, with the hold {cycle.hold?.on ? 'on' : 'off'}
					{keptMinors.length > 0 && ` (kept to ${keptMinors.join(', ')})`}. A change now applies from the next upgrade.
				</p>
			)}
			{hold?.by && (
				<p className="text-xs text-muted-foreground">
					Turned {on ? 'on' : 'off'} by {hold.by}, {formatUtc(hold.at)}.
				</p>
			)}
			{change.isError && <ServerRefusal title="The hold wasn't changed" error={change.error} />}
		</>
	);
}
