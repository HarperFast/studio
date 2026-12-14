import { ContactUs } from '@/components/ContactUs';
import { TextLoadingSkeleton } from '@/components/TextLoadingSkeleton';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { isDeletedCluster } from '@/config/clusterStatuses';
import { getOrganizationRegionsQueryOptions } from '@/features/admin/organizationRegions/queries/getOrganizationRegions';
import { ClusterContentWithSubNavMenu } from '@/features/cluster/components/ClusterContentWithSubNavMenu';
import { getClusterInfoQueryOptions } from '@/features/cluster/queries/getClusterInfoQuery';
import { getPlanTypesOptions } from '@/features/cluster/queries/getPlanTypesQuery';
import { getRegionLocationsOptions } from '@/features/clusters/queries/getRegionLocationsQuery';
import { buildRegionLookup, RegionLookup } from '@/features/clusters/upsert/lib/regionLookup';
import { useOrganizationClusterPermissions } from '@/hooks/usePermissions';
import { SchemaPlan } from '@/integrations/api/api.gen';
import { Cluster, Organization } from '@/integrations/api/api.patch';
import { ScaleScheduleRead } from '@/integrations/api/cluster/scaleSchedule';
import { clusterIsSelfManaged } from '@/integrations/api/clusterIsSelfManaged';
import { onContractedTerms } from '@/integrations/api/orgType';
import { errorStatus } from '@/lib/errorStatus';
import { deviceTimeZone, formatZonedDateTime } from '@/lib/zonedTime';
import { describeError } from '@/react-query/queryClient';
import { useQuery } from '@tanstack/react-query';
import { Navigate, useParams, useRouteContext } from '@tanstack/react-router';
import { TriangleAlertIcon } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useScaleSchedulePage } from './queries';
import { formatRate, monthlyRate } from './rates';
import { buildRegionRows, currentRegionPlans, RegionRow, unplacedPlans } from './regionCapacity';
import { ScheduleFormMode } from './scheduleDraft';
import { ScheduleForm } from './ScheduleForm';
import { EMPTY_STATE_TEXT, statusHeader } from './scheduleText';
import { ScheduleView } from './ScheduleView';
import { ZoneLine } from './TimingFields';

/**
 * The cluster's Scheduled scaling page. Only for a live, managed cluster the user can view, matching its menu entry;
 * no schedule read starts before that is known.
 */
export function ScheduledScalingPage() {
	const { organizationId, clusterId } = useParams({ strict: false }) as {
		organizationId: string;
		clusterId: string;
	};
	const { view, update } = useOrganizationClusterPermissions(organizationId, clusterId);
	const { data: cluster, isLoading, error } = useQuery(getClusterInfoQueryOptions(clusterId));

	if (cluster && (!view || isDeletedCluster(cluster) || clusterIsSelfManaged(cluster))) {
		return <Navigate to={`/${organizationId}/${clusterId}`} replace />;
	}
	return (
		<ClusterContentWithSubNavMenu className="grid max-w-5xl gap-6 pb-20">
			<h1 className="text-2xl font-light text-foreground">Scheduled scaling</h1>
			{isLoading
				? <TextLoadingSkeleton />
				: !cluster
				? (
					<Alert variant="destructive">
						<TriangleAlertIcon />
						<AlertTitle>The cluster couldn't be loaded</AlertTitle>
						<AlertDescription>{error ? describeError(error).message : 'Please try again.'}</AlertDescription>
					</Alert>
				)
				: (
					// Keyed: moving between clusters reuses this route component, and no draft belongs to another cluster.
					<ScheduledScaling key={cluster.id} cluster={cluster} organizationId={organizationId} canUpdate={update} />
				)}
		</ClusterContentWithSubNavMenu>
	);
}

interface RegionSources {
	lookup: RegionLookup | undefined;
	planTypes: SchemaPlan[] | undefined;
	failed: boolean;
}

function useRegionSources(organizationId: string, organization: Organization | undefined): RegionSources {
	const { data: planTypes } = useQuery(getPlanTypesOptions(organizationId));
	// The whole catalog, not just regions with room now: room is checked by the control plane when it saves.
	const { data: catalog, isError: catalogFailed } = useQuery(getRegionLocationsOptions({ organizationId }));
	const { data: organizationRegions, isError: organizationRegionsFailed } = useQuery(
		getOrganizationRegionsQueryOptions(organizationId),
	);
	const cloudProvider = organization?.channel === 'Akamai' ? 'linode' : undefined;
	const lookup = useMemo(
		() =>
			catalog && organizationRegions !== undefined
				? buildRegionLookup(catalog, organizationRegions ?? [], cloudProvider)
				: undefined,
		[catalog, cloudProvider, organizationRegions],
	);
	return { lookup, planTypes, failed: catalogFailed || organizationRegionsFailed };
}

/** Says a new status once, politely; a poll that brings nothing new, and the ticking relative times, say nothing. */
function useStatusAnnouncement(status: string | undefined): string {
	const seen = useRef<string | undefined>(undefined);
	const [announcement, setAnnouncement] = useState('');
	useEffect(() => {
		if (status === undefined) { return; }
		if (seen.current !== undefined && seen.current !== status) {
			setAnnouncement(status === '' ? EMPTY_STATE_TEXT : `Scheduled scaling: ${statusHeader(status)}`);
		}
		seen.current = status;
	}, [status]);
	return announcement;
}

function ScheduledScaling({ cluster, organizationId, canUpdate }: {
	cluster: Cluster;
	organizationId: string;
	canUpdate: boolean;
}) {
	const { organization } = useRouteContext({ strict: false }) as { organization?: Organization };
	// Fixed for the page, and so for every draft opened on it.
	const [timeZone] = useState(deviceTimeZone);
	const [showUtc, setShowUtc] = useState(false);
	const displayZone = showUtc ? 'UTC' : timeZone;
	const [draft, setDraft] = useState<{ mode: ScheduleFormMode; opened: ScaleScheduleRead; rows: RegionRow[] } | null>(
		null,
	);
	const [savedNote, setSavedNote] = useState('');
	const { data: read, error, isLoading, isRefetchError, dataUpdatedAt, refetch } = useScaleSchedulePage(cluster.id);
	const { lookup, planTypes, failed: sourcesFailed } = useRegionSources(organizationId, organization);
	const announcement = useStatusAnnouncement(read ? read.schedule?.status ?? '' : undefined);
	const regionRows = useMemo(
		() => (lookup && planTypes ? buildRegionRows(cluster.plans ?? [], lookup, planTypes) : undefined),
		[cluster.plans, lookup, planTypes],
	);
	const showRates = !onContractedTerms(organization, cluster.id);

	const zoneLine = <ZoneLine timeZone={timeZone} showUtc={showUtc} onShowUtcChange={setShowUtc} />;
	const canPlan = !!regionRows && regionRows.unresolvedRegionIds.length === 0;
	const [unplaced, setUnplaced] = useState<string[]>([]);
	const openForm = (mode: ScheduleFormMode) => {
		if (!read || !regionRows || !lookup || !canPlan) { return; }
		const missing = mode === 'create' || !read.schedule
			? []
			: unplacedPlans(regionRows.rows, read.schedule.regionPlans, lookup);
		setUnplaced(missing);
		if (missing.length) { return; }
		setSavedNote('');
		setDraft({ mode, opened: read, rows: regionRows.rows });
	};
	// A refusal now means this person may no longer see the schedule: what was read before is not theirs to act on.
	const refused = isRefetchError && [401, 403, 404].includes(errorStatus(error) ?? 0);

	let body;
	if (isLoading) {
		body = <TextLoadingSkeleton />;
	} else if (refused) {
		body = (
			<Alert variant="destructive">
				<TriangleAlertIcon />
				<AlertTitle className="line-clamp-none">This cluster's schedule can't be read any more.</AlertTitle>
				<AlertDescription>{describeError(error).message}</AlertDescription>
			</Alert>
		);
	} else if (!read) {
		body = (
			<Alert variant="destructive">
				<TriangleAlertIcon />
				<AlertTitle>The scaling schedule couldn't be loaded</AlertTitle>
				<AlertDescription>
					<p>{error ? describeError(error).message : 'Please try again.'}</p>
					<Button size="sm" variant="outline" className="mt-2" onClick={() => void refetch()}>Try again</Button>
				</AlertDescription>
			</Alert>
		);
	} else if (draft) {
		body = lookup && read
			? (
				<ScheduleForm
					mode={draft.mode}
					clusterId={cluster.id}
					opened={draft.opened}
					limits={read.limits}
					rows={draft.rows}
					lookup={lookup}
					planTypes={planTypes}
					showRates={showRates}
					timeZone={timeZone}
					displayZone={displayZone}
					zoneLine={zoneLine}
					onSaved={() => {
						setDraft(null);
						setSavedNote('Schedule saved.');
					}}
					onDiscard={() => setDraft(null)}
				/>
			)
			: <TextLoadingSkeleton />;
	} else if (read.schedule) {
		const base = read.schedule.basePlans.length
			? read.schedule.basePlans
			: regionRows
			? currentRegionPlans(regionRows.rows)
			: [];
		body = (
			<ScheduleView
				clusterId={cluster.id}
				organizationId={organizationId}
				read={{ ...read, schedule: read.schedule }}
				canUpdate={canUpdate}
				timeZone={timeZone}
				displayZone={displayZone}
				zoneLine={zoneLine}
				rates={showRates && lookup
					? {
						current: formatRate(monthlyRate(base, planTypes, lookup)),
						planned: formatRate(monthlyRate(read.schedule.regionPlans, planTypes, lookup)),
					}
					: null}
				canPlan={canPlan}
				onEdit={() => openForm('edit')}
				onReplan={() => openForm('replan')}
				onCreate={() => openForm('create')}
			/>
		);
	} else {
		body = (
			<div className="grid justify-items-start gap-4 rounded-xl border p-6">
				<p>{EMPTY_STATE_TEXT}</p>
				{canUpdate && <Button disabled={!canPlan} onClick={() => openForm('create')}>Schedule a scale-up</Button>}
			</div>
		);
	}

	const cannotPlan = canUpdate && regionRows && regionRows.unresolvedRegionIds.length > 0;
	return (
		<div className="grid gap-6">
			<div role="status" aria-live="polite" className="sr-only">{announcement}</div>
			{isRefetchError && read && !refused && (
				<p className="text-sm text-muted-foreground">
					Couldn't refresh. Showing details from {formatZonedDateTime(dataUpdatedAt, displayZone)}.
				</p>
			)}
			{savedNote && !draft && <p role="status" className="text-sm text-muted-foreground">{savedNote}</p>}
			{canUpdate && sourcesFailed && (
				<Alert variant="warning">
					<TriangleAlertIcon />
					<AlertTitle className="line-clamp-none">
						The cluster's regions couldn't be loaded, so its scaling can't be planned right now.
					</AlertTitle>
				</Alert>
			)}
			{unplaced.length > 0 && !refused && (
				<Alert variant="warning">
					<TriangleAlertIcon />
					<AlertTitle className="line-clamp-none">
						This schedule plans capacity in a region this page can't show ({unplaced.join(', ')}), so it can't be
						changed here.
					</AlertTitle>
					<AlertDescription>
						<p>
							<ContactUs /> to change it.
						</p>
					</AlertDescription>
				</Alert>
			)}
			{cannotPlan && (
				<Alert variant="warning">
					<TriangleAlertIcon />
					<AlertTitle className="line-clamp-none">
						This cluster runs in a region that is no longer offered ({regionRows.unresolvedRegionIds.join(', ')}), so
						its scaling can't be planned here.
					</AlertTitle>
					<AlertDescription>
						<p>
							<ContactUs /> to change it.
						</p>
					</AlertDescription>
				</Alert>
			)}
			{body}
		</div>
	);
}
