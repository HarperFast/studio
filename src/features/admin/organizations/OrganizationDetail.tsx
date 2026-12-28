import { Skeleton } from '@/components/ui/skeleton';
import { AdminLoadError } from '@/features/admin/components/AdminLoadError';
import { LinksCard } from '@/features/admin/organizations/components/LinksCard';
import { SlotCard } from '@/features/admin/organizations/components/SlotCard';
import { slotHours } from '@/features/admin/organizations/components/SlotFields';
import { TrackCard } from '@/features/admin/organizations/components/TrackCard';
import {
	adminOrganizationQueryOptions,
	upgradeSlotQueryOptions,
} from '@/features/admin/organizations/organizationsAdminApi';
import {
	NotServedNotice,
	RefreshFailedNotice,
	refusedOutright,
} from '@/features/admin/upgrades/components/ReportSection';
import { formatHourUtc } from '@/features/admin/upgrades/upgradeFormat';
import { upgradeSettingsQueryOptions } from '@/features/admin/upgrades/upgradesAdminApi';
import { useStaffPermission } from '@/hooks/useAuth';
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { ChevronLeftIcon } from 'lucide-react';

export function OrganizationDetailPage() {
	const { organizationId } = useParams({ strict: false }) as { organizationId: string };
	const canManage = useStaffPermission('upgradePolicy:manage');
	const canLink = useStaffPermission('org:update');
	const settings = useQuery(upgradeSettingsQueryOptions());
	const organization = useQuery(adminOrganizationQueryOptions(organizationId));
	const slotQuery = useQuery({ ...upgradeSlotQueryOptions(organizationId), enabled: settings.data != null });
	const slot = slotQuery.data;
	const slotRefused = slotQuery.isError && refusedOutright(slotQuery.error);
	const staffedWindow = {
		start: settings.data?.settings.windowStartHourUtc,
		end: settings.data?.settings.windowEndHourUtc,
	};
	const hours = (current?: number) => slotHours(staffedWindow, current);
	const windowText = typeof staffedWindow.start === 'number' && typeof staffedWindow.end === 'number'
		? `${formatHourUtc(staffedWindow.start)} to ${formatHourUtc(staffedWindow.end)}`
		: null;
	const organizationName = organization.data?.name || null;
	const served = settings.data != null && !(settings.isError && refusedOutright(settings.error));
	const organizationRefused = organization.isError && refusedOutright(organization.error);

	return (
		<div className="max-w-5xl space-y-6">
			<Link
				to="/admin/organizations"
				className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
			>
				<ChevronLeftIcon className="size-4" /> Organizations
			</Link>
			{organization.isLoading
				? <Skeleton className="h-10 w-1/2" />
				: organization.isError && (!organization.data || refusedOutright(organization.error))
				? (
					<AdminLoadError
						what="the organization"
						error={organization.error}
						permissions={['org:read']}
						query={organization}
					/>
				)
				: organization.data && (
					<div>
						{organization.isError && <RefreshFailedNotice what="the organization" query={organization} />}
						<h1 className="text-2xl font-light">{organization.data.name || organization.data.id}</h1>
						<p className="mt-1 text-xs text-muted-foreground">
							<span className="font-mono">{organization.data.id}</span>
							{organization.data.type ? ` · ${organization.data.type}` : ''}
						</p>
					</div>
				)}
			{settings.isLoading
				? <Skeleton className="h-40 w-full" />
				: settings.isError && (!settings.data || refusedOutright(settings.error))
				? (
					<AdminLoadError
						what="the upgrade settings"
						error={settings.error}
						permissions={['upgrade:read']}
						query={settings}
					/>
				)
				: settings.data === null
				? <NotServedNotice what="automatic upgrades" />
				: (
					<>
						{settings.isError && <RefreshFailedNotice what="the upgrade settings" query={settings} />}
						{organization.data && (
							<TrackCard
								organizationId={organizationId}
								track={organization.data.upgradeTrack || 'standard'}
								slot={slot}
								canManage={canManage && served && !organizationRefused && !slotRefused}
								hours={hours}
							/>
						)}
						<SlotCard
							organizationId={organizationId}
							organizationName={organizationName}
							track={organization.data ? organization.data.upgradeTrack || 'standard' : undefined}
							canManage={canManage && served && !organizationRefused}
							hours={hours}
							staffedWindow={windowText}
						/>
					</>
				)}
			{served && <LinksCard organizationId={organizationId} organizationName={organizationName} canLink={canLink} />}
		</div>
	);
}
