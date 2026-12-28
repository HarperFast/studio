import { ServerRefusal } from '@/components/ServerRefusal';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { UnresolvedReference } from '@/components/UnresolvedReference';
import { UtcTime } from '@/components/UtcTime';
import { setConservativeHold } from '@/features/upgrades/mutations';
import { organizationMemberNamesQueryOptions, upgradeScheduleQueryOptions } from '@/features/upgrades/queries';
import type { NextCycle, UpgradeHold } from '@/features/upgrades/types';
import { useCloudAuth } from '@/hooks/useAuth';
import { useOrganizationRolePermissions } from '@/hooks/usePermissions';
import { errorStatus } from '@/lib/errorStatus';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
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
	// The build a cycle takes is chosen when it starts; one already chosen keeps the hold it chose with.
	const appliesFrom = cycle?.pins ? 'the upgrade after this one' : 'the next upgrade';

	return (
		<>
			<div className="flex items-center gap-3">
				<Switch
					id={id}
					checked={change.isPending ? change.variables : on}
					disabled={!canManage || change.isPending}
					onCheckedChange={(next) => change.mutate(next)}
				/>
				<Label htmlFor={id}>Stay on your current minor version</Label>
				<span role="status" className="text-xs text-muted-foreground">
					{change.isPending ? 'Saving…' : change.isSuccess ? `Saved. It applies from ${appliesFrom}.` : ''}
				</span>
			</div>
			<p className="text-muted-foreground">
				While this is on, your clusters stay on the Harper minor version they run and take its patches, never more than
				one minor version behind the newest recommended build. With it off, each upgrade takes the newest recommended
				build. A change applies from {appliesFrom}.
			</p>
			{cycle?.pins && (
				<p>
					This month's upgrade already chose its build, with this {cycle.hold?.on ? 'on' : 'off'}
					{keptMinors.length > 0 && ` (kept to ${keptMinors.join(', ')})`}.
				</p>
			)}
			{hold?.by && (
				<p className="text-xs text-muted-foreground">
					Turned {on ? 'on' : 'off'} by <HoldActor organizationId={organizationId} userId={hold.by} />
					{hold.at && (
						<>
							, <UtcTime value={hold.at} />
						</>
					)}
					.
				</p>
			)}
			{change.isError && <ServerRefusal title="The setting wasn't changed" error={change.error} />}
		</>
	);
}

/**
 * Who changed the hold. Central manager records the user's ID; only an admin of the organization or Harper staff can
 * change it, so that is what a reader who cannot see the organization's members reads.
 */
function HoldActor({ organizationId, userId }: { organizationId: string; userId: string }) {
	const { user } = useCloudAuth();
	const { view: canViewMembers } = useOrganizationRolePermissions(organizationId);
	const self = user?.id === userId;
	const { data: names } = useQuery(organizationMemberNamesQueryOptions(organizationId, canViewMembers && !self));
	if (self) { return <>you</>; }
	const name = names?.get(userId);
	if (name) { return <>{name}</>; }
	return (
		<UnresolvedReference
			label={names ? 'Harper staff or a former member' : 'an organization admin or Harper staff'}
			kind="user"
			reference={userId}
		/>
	);
}
