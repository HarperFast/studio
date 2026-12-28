import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Skeleton } from '@/components/ui/skeleton';
import { AdminLoadError } from '@/features/admin/components/AdminLoadError';
import {
	NotServedNotice,
	RefreshFailedNotice,
	refusedOutright,
} from '@/features/admin/upgrades/components/ReportSection';
import { exceptionsQueryOptions } from '@/features/admin/upgrades/exceptions/exceptionsApi';
import { ModeCard } from '@/features/admin/upgrades/overview/ModeCard';
import { PlanSection } from '@/features/admin/upgrades/overview/PlanSection';
import { SettingsCard } from '@/features/admin/upgrades/overview/SettingsCard';
import { StatusSection } from '@/features/admin/upgrades/overview/StatusSection';
import { currentUtcMonth, upgradeSettingsQueryOptions } from '@/features/admin/upgrades/upgradesAdminApi';
import { useNow } from '@/features/admin/upgrades/useNow';
import { useStaffPermission } from '@/hooks/useAuth';
import { errorStatus } from '@/lib/errorStatus';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useCallback, useState } from 'react';

/** Exceptions past their review date, counted here and listed on Exceptions, so the list lives in one place. */
function OverdueExceptions() {
	const { data: exceptions, isError, error } = useQuery(exceptionsQueryOptions());
	const now = useNow();
	const overdue = exceptions?.filter((exception) => !exception.endedAt && Date.parse(exception.reviewDueAt) <= now)
		?? [];
	const refused = refusedOutright(error) || errorStatus(error) === 401;
	if (isError && (!exceptions || refused || !overdue.length)) {
		return (
			<p className="text-sm text-destructive">
				Couldn't check for exceptions past their review date. See{' '}
				<Link to="/admin/upgrades/exceptions" className="text-primary underline dark:text-white">Exceptions</Link>.
			</p>
		);
	}
	if (!overdue.length) { return null; }
	return (
		<Alert variant="warning">
			<AlertTitle>
				{overdue.length === 1 ? '1 exception is' : `${overdue.length} exceptions are`} past their review date
			</AlertTitle>
			<AlertDescription>
				<span>
					Confirm or end each on{' '}
					<Link
						to="/admin/upgrades/exceptions"
						search={{ show: 'overdue' }}
						className="text-primary underline dark:text-white"
					>
						Exceptions
					</Link>
					. Staff are reminded until someone does.
					{isError && ' This count is from the last read; refreshing it failed.'}
				</span>
			</AlertDescription>
		</Alert>
	);
}

export function UpgradesOverview() {
	const query = useQuery(upgradeSettingsQueryOptions());
	const { data: view, isLoading, isError, error } = query;
	const canManage = useStaffPermission('upgradePolicy:manage');
	const [month, setMonth] = useState(currentUtcMonth);
	const [focusSkipped, setFocusSkipped] = useState<string | null>(null);
	const showSkipped = useCallback((skippedMonth: string) => {
		setMonth(skippedMonth);
		setFocusSkipped(skippedMonth);
	}, []);
	const focused = useCallback(() => setFocusSkipped(null), []);
	const pickMonth = (picked: string) => {
		setMonth(picked);
		setFocusSkipped(null);
	};

	return (
		<div className="max-w-6xl space-y-8">
			<div>
				<h1 className="text-2xl font-light">Automatic upgrades</h1>
				<p className="mt-2 text-sm text-muted-foreground">
					The mode and settings, a month's plan, and what needs staff now. Every time is UTC.
				</p>
			</div>
			{isLoading
				? <Skeleton className="h-40 w-full" />
				: isError && (!view || refusedOutright(error))
				? <AdminLoadError what="the upgrade settings" error={error} permissions={['upgrade:read']} query={query} />
				: view === null
				? <NotServedNotice what="automatic upgrades" />
				: view && (
					<>
						{isError && <RefreshFailedNotice what="the upgrade settings" query={query} />}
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
						<OverdueExceptions />
						<PlanSection month={month} onMonth={pickMonth} focusSkipped={focusSkipped} onFocused={focused} />
						<StatusSection onShowSkipped={showSkipped} />
					</>
				)}
		</div>
	);
}
