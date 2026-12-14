import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { AdminLoadError } from '@/features/admin/components/AdminLoadError';
import {
	NotServedNotice,
	RefreshFailedNotice,
	refusedOutright,
} from '@/features/admin/upgrades/components/ReportSection';
import { ModeCard } from '@/features/admin/upgrades/overview/ModeCard';
import { PlanSection } from '@/features/admin/upgrades/overview/PlanSection';
import { SettingsCard } from '@/features/admin/upgrades/overview/SettingsCard';
import { StatusSection } from '@/features/admin/upgrades/overview/StatusSection';
import { upgradeSettingsQueryOptions } from '@/features/admin/upgrades/upgradesAdminApi';
import { useStaffPermission } from '@/hooks/useAuth';
import { useQuery } from '@tanstack/react-query';

export function UpgradesOverview() {
	const { data: view, isLoading, isError, error, refetch, isFetching } = useQuery(upgradeSettingsQueryOptions());
	const canManage = useStaffPermission('upgradePolicy:manage');

	return (
		<div className="max-w-6xl space-y-8">
			<div>
				<h1 className="text-2xl font-light">Automatic upgrades</h1>
				<p className="mt-2 text-sm text-muted-foreground">
					The mode and settings, this month's plan, and what is behind. Every time is UTC.
				</p>
			</div>
			{isLoading
				? <Skeleton className="h-40 w-full" />
				: isError && (!view || refusedOutright(error))
				? (
					<div className="space-y-2">
						<AdminLoadError what="the upgrade settings" error={error} permissions={['upgrade:read']} />
						<Button variant="outline" size="sm" disabled={isFetching} onClick={() => void refetch()}>Retry</Button>
					</div>
				)
				: view === null
				? <NotServedNotice what="automatic upgrades" />
				: view && (
					<>
						{isError && <RefreshFailedNotice what="the upgrade settings" />}
						{view.refusedMode && (
							<Alert variant="warning">
								<AlertTitle>Stored mode refused</AlertTitle>
								<AlertDescription>
									The stored mode “{view.refusedMode}” was not set through this page, so central manager acts as if the
									mode were off. Set a mode here to replace it.
								</AlertDescription>
							</Alert>
						)}
						{view.invalidSettings && (
							<Alert variant="warning">
								<AlertTitle>Stored settings set aside</AlertTitle>
								<AlertDescription>
									Central manager is using the defaults because the stored settings are not valid:{' '}
									{view.invalidSettings}
								</AlertDescription>
							</Alert>
						)}
						<div className="grid gap-4 lg:grid-cols-3">
							<ModeCard view={view} canManage={canManage} />
							<div className="lg:col-span-2">
								<SettingsCard view={view} canManage={canManage} />
							</div>
						</div>
						<PlanSection />
						<StatusSection />
					</>
				)}
		</div>
	);
}
