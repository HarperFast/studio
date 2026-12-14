import { ServerRefusal } from '@/components/ServerRefusal';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { type NoticeOrganization, useNoticeOrganizations } from '@/features/notifications/hooks';
import {
	notificationPreferenceQueryKey,
	notificationPreferenceQueryOptions,
	saveNotificationPreference,
} from '@/features/notifications/settings/notificationSettings';
import { upgradeScheduleQueryOptions, upgradesOnAt } from '@/features/upgrades/queries';
import { useNow } from '@/hooks/useNow';
import { errorStatus } from '@/lib/errorStatus';
import { useMutation, useQueries, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';

const scheduleAnswers = (results: UseQueryResult<Parameters<typeof upgradesOnAt>[0]>[]) =>
	results.map((result) => ({ schedule: result.data, updatedAt: result.dataUpdatedAt }));

/**
 * Each member's own choice of whether an organization's notices reach them by email, one switch per organization
 * whose automatic upgrades are on. It sits on the notifications page because that is where the notice email links.
 */
export function EmailPreferences() {
	const { userId, organizations } = useNoticeOrganizations('all');
	const schedules = useQueries({
		queries: organizations.map(({ id }) => upgradeScheduleQueryOptions(id)),
		combine: scheduleAnswers,
	});
	const now = useNow();
	const shown = organizations.filter((_organization, index) =>
		upgradesOnAt(schedules[index].schedule, schedules[index].updatedAt, now)
	);
	if (shown.length === 0) { return null; }

	return (
		<section
			aria-labelledby="email-preferences"
			className="mt-6 rounded-md border border-border bg-card p-4 dark:bg-black-dark"
		>
			<h2 id="email-preferences" className="text-sm font-medium">Email</h2>
			<p className="mt-1 text-sm text-muted-foreground">
				Organization admins get each organization's notices by email unless they turn it off; other members only if they
				turn it on.
			</p>
			<ul className="mt-3 space-y-3">
				{shown.map((organization) => (
					<EmailPreference key={`${userId}:${organization.id}`} userId={userId ?? ''} organization={organization} />
				))}
			</ul>
		</section>
	);
}

function EmailPreference({ userId, organization }: { userId: string; organization: NoticeOrganization }) {
	const queryClient = useQueryClient();
	const { data: preference, error } = useQuery(notificationPreferenceQueryOptions(userId, organization.id, true));
	const save = useMutation({
		mutationFn: (email: boolean) => saveNotificationPreference(organization.id, email),
		meta: { skipGlobalErrorToast: true },
		onError: (error) => {
			if ((errorStatus(error) ?? 500) >= 500) { console.error(error); }
		},
		// Read the choice back rather than trust this answer's arrival order: a read or an earlier save can land after it.
		onMutate: () => queryClient.cancelQueries({ queryKey: notificationPreferenceQueryKey(userId, organization.id) }),
		onSettled: () =>
			queryClient.invalidateQueries({ queryKey: notificationPreferenceQueryKey(userId, organization.id) }),
	});
	if (error && !preference) {
		return (
			<li>
				<ServerRefusal title={`Your email choice for ${organization.name} couldn't be loaded`} error={error} />
			</li>
		);
	}
	// A session the route refuses (an API token) has no preference to show.
	if (!preference) { return null; }
	const id = `email-${organization.id}`;
	return (
		<li>
			<div className="flex items-center gap-3">
				<Switch
					id={id}
					checked={save.isPending ? save.variables : preference.emailEnabled}
					disabled={save.isPending}
					onCheckedChange={(checked) => save.mutate(checked)}
				/>
				<Label htmlFor={id}>Email me {organization.name}'s notices</Label>
			</div>
			{error && !save.isPending && (
				<p className="mt-1 text-xs text-muted-foreground">
					Your choice couldn't be read back just now; this is the last one read.
				</p>
			)}
			{save.isError && (
				<div className="mt-2">
					<ServerRefusal title="Your choice wasn't saved" error={save.error} />
				</div>
			)}
		</li>
	);
}
