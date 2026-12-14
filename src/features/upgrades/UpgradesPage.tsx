import { ServerRefusal } from '@/components/ServerRefusal';
import { SubNavMenu } from '@/components/SubNavMenu';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { OrgPageLayout } from '@/features/organization/components/OrgPageLayout';
import { getOrganizationQueryOptions } from '@/features/organization/queries/getOrganizationQuery';
import { ConservativeHold } from '@/features/upgrades/components/ConservativeHold';
import { MoveDateForm } from '@/features/upgrades/components/MoveDateForm';
import {
	CYCLE_STATUS_LABELS,
	describeRole,
	describeSlot,
	describeVersions,
	formatMonth,
	formatUtc,
	UPGRADE_STATUS_LABELS,
} from '@/features/upgrades/format';
import { canManageUpgrades, useUpgradesAvailable } from '@/features/upgrades/hooks';
import {
	organizationLinksQueryOptions,
	upgradeCyclesQueryOptions,
	upgradeScheduleQueryOptions,
} from '@/features/upgrades/queries';
import type { NextCycle, UpgradeSchedule } from '@/features/upgrades/types';
import { useCloudAuth } from '@/hooks/useAuth';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { type ReactNode, useEffect } from 'react';

/** A stage date can move while the cycle has not chosen its build; a production date until production starts. */
const STAGE_MOVABLE = new Set(['planned', 'notified']);
const PRODUCTION_MOVABLE = new Set(['planned', 'notified', 'stage']);

/**
 * An organization's automatic upgrades: its slot, the next cycle and each cluster's part in it, the months ahead, and
 * its linked organizations. Every member reads it; admins (and staff who manage the upgrade policy) move a date
 * earlier and set the conservative hold. Shown only while central manager answers the schedule
 * (docs/automatic-upgrades.md).
 */
export function UpgradesPage() {
	const { organizationId } = useParams({ strict: false }) as { organizationId: string };
	const { user } = useCloudAuth();
	const { data: schedule, isPending, isFetching, error } = useQuery(upgradeScheduleQueryOptions(organizationId));
	const available = useUpgradesAvailable(organizationId);
	const canManage = canManageUpgrades(user, organizationId);

	let content: ReactNode;
	// An aged-out yes being read again is not yet a no.
	if (isPending || (!available && schedule && isFetching)) {
		content = <Skeleton className="h-64 w-full" />;
	} else if (!available && error) {
		content = <ServerRefusal title="The upgrade schedule couldn't be loaded" error={error} />;
	} else if (!available || !schedule) {
		content = <p className="text-sm text-muted-foreground">Automatic upgrades aren't on for this organization yet.</p>;
	} else {
		content = <UpgradesOverview organizationId={organizationId} schedule={schedule} canManage={canManage} />;
	}

	return (
		<>
			<SubNavMenu />
			<OrgPageLayout>
				<div className="max-w-5xl space-y-6 pb-12 text-foreground">
					<div>
						<h2 className="text-2xl font-light">Upgrades</h2>
						<p className="text-sm text-muted-foreground">
							Harper upgrades your organization's Fabric clusters to new Harper builds automatically, one instance at a
							time.
						</p>
					</div>
					{content}
				</div>
			</OrgPageLayout>
		</>
	);
}

function UpgradesOverview(
	{ organizationId, schedule, canManage }: { organizationId: string; schedule: UpgradeSchedule; canManage: boolean },
) {
	return (
		<>
			{!canManage && (
				<p className="text-sm text-muted-foreground">
					Only organization admins can move a date or change the hold. You can see everything here.
				</p>
			)}
			<Section title="Schedule">
				<ScheduleSummary schedule={schedule} />
			</Section>
			<Section title="Next upgrade">
				{schedule.nextCycle
					? (
						<NextCycleDetails
							organizationId={organizationId}
							cycle={schedule.nextCycle}
							canMove={canManage && schedule.track !== 'free'}
							offHours={schedule.slot?.offHours === true}
						/>
					)
					: <p className="text-sm text-muted-foreground">No upgrade is planned yet.</p>}
			</Section>
			{schedule.track === 'conservative' && (
				<Section title="Conservative hold">
					<ConservativeHold
						organizationId={organizationId}
						hold={schedule.hold}
						cycle={schedule.nextCycle}
						canManage={canManage}
					/>
				</Section>
			)}
			{schedule.upcoming.length > 0 && (
				<Section title="The next twelve months">
					<UpcomingMonths schedule={schedule} />
				</Section>
			)}
			<Section title="Linked organizations">
				<LinkedOrganizations organizationId={organizationId} />
			</Section>
		</>
	);
}

function Section({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section aria-label={title} className="rounded-lg border bg-card">
			<h3 className="border-b px-4 py-3 text-lg font-medium">{title}</h3>
			<div className="space-y-3 p-4 text-sm">{children}</div>
		</section>
	);
}

function ScheduleSummary({ schedule }: { schedule: UpgradeSchedule }) {
	if (!schedule.slot) {
		return (
			<p>
				Your organization has only free clusters, which upgrade in rounds: one starts within two working days (Monday to
				Thursday) of a new Harper build being recommended.
			</p>
		);
	}
	return (
		<>
			<p>
				Stage clusters upgrade on{' '}
				{describeSlot(schedule.slot)}, and production clusters two working days later. A notice goes out five business
				days before.
				{schedule.slot.offHours && ' Your clusters may also upgrade outside 15:00 to 23:00 UTC.'}
			</p>
			<p className="text-muted-foreground">
				Track: <span className="capitalize text-foreground">{schedule.track}</span>
			</p>
		</>
	);
}

function NextCycleDetails(
	{ organizationId, cycle, canMove, offHours }: {
		organizationId: string;
		cycle: NextCycle;
		canMove: boolean;
		offHours: boolean;
	},
) {
	const chosen = cycle.pins ? Object.entries(cycle.pins) : [];
	return (
		<>
			<div className="flex flex-wrap items-center gap-2">
				<Badge variant="outline">{CYCLE_STATUS_LABELS[cycle.status] ?? cycle.status}</Badge>
				<span className="text-muted-foreground">
					{chosen.length > 0
						? `Upgrading to Harper ${chosen.map(([, version]) => version).join(', ')}`
						: 'The build is chosen at the stage upgrade.'}
				</span>
			</div>
			<dl className="grid gap-x-6 gap-y-2 sm:grid-cols-[max-content_1fr]">
				<dt className="text-muted-foreground">Notice</dt>
				<dd>{formatUtc(cycle.noticeAt)}</dd>
				<dt className="text-muted-foreground">Stage clusters</dt>
				<dd>
					<MovedDate cycle={cycle} field="stageAt" />
				</dd>
				<dt className="text-muted-foreground">Production clusters</dt>
				<dd>
					<MovedDate cycle={cycle} field="productionAt" />
				</dd>
			</dl>
			{canMove && (
				<div className="space-y-3">
					{cycle.stageAt && STAGE_MOVABLE.has(cycle.status) && !cycle.pins && (
						<MoveDateForm
							key={`${cycle.id}:stageAt`}
							organizationId={organizationId}
							cycle={cycle}
							field="stageAt"
							offHours={offHours}
						/>
					)}
					{cycle.productionAt && PRODUCTION_MOVABLE.has(cycle.status) && (
						<MoveDateForm
							key={`${cycle.id}:productionAt`}
							organizationId={organizationId}
							cycle={cycle}
							field="productionAt"
							offHours={offHours}
						/>
					)}
				</div>
			)}
			<CycleClusters organizationId={organizationId} cycleId={cycle.id} />
		</>
	);
}

function MovedDate({ cycle, field }: { cycle: NextCycle; field: 'stageAt' | 'productionAt' }) {
	const moved = cycle.moved?.[field];
	return (
		<>
			{formatUtc(cycle[field])}
			{moved && <span className="text-muted-foreground">{` (moved from ${formatUtc(moved.from)})`}</span>}
		</>
	);
}

function CycleClusters({ organizationId, cycleId }: { organizationId: string; cycleId: string }) {
	const queryClient = useQueryClient();
	const { data: cycles, isPending, error } = useQuery(upgradeCyclesQueryOptions(organizationId, cycleId));
	// The list answering 404 means the mode went off after the schedule said yes: read the schedule again, so the
	// page and its controls follow.
	useEffect(() => {
		if (cycles === null) {
			void queryClient.invalidateQueries({ queryKey: upgradeScheduleQueryOptions(organizationId).queryKey });
		}
	}, [cycles, organizationId, queryClient]);
	const cycle = cycles?.find(({ id }) => id === cycleId);
	const { data: organization } = useQuery(getOrganizationQueryOptions(organizationId));
	if (isPending) { return <Skeleton className="h-16 w-full" />; }
	if (error && !cycles) {
		return (
			<ServerRefusal
				title="The clusters in this upgrade couldn't be loaded"
				error={error}
			/>
		);
	}
	if (cycles === null) {
		return <p className="text-muted-foreground">Automatic upgrades aren't on for this organization.</p>;
	}
	// Central manager already lists only this organization's rows; the check keeps any other out of the table regardless.
	const rows = (cycle?.clusters ?? []).filter((upgrade) =>
		upgrade.organizationId === undefined || upgrade.organizationId === organizationId
	);
	if (rows.length === 0) {
		return <p className="text-muted-foreground">No cluster is in this upgrade yet.</p>;
	}
	const nameOf = new Map((organization?.clusters ?? []).map((cluster) => [cluster.id, cluster.name]));
	return (
		<Table aria-label="Clusters in this upgrade">
			<TableHeader>
				<TableRow>
					<TableHead>Cluster</TableHead>
					<TableHead>Role</TableHead>
					<TableHead>Harper</TableHead>
					<TableHead>Status</TableHead>
					<TableHead>When</TableHead>
				</TableRow>
			</TableHeader>
			<TableBody>
				{rows.map((upgrade) => (
					<TableRow key={upgrade.id}>
						<TableCell>{nameOf.get(upgrade.clusterId) ?? upgrade.clusterId}</TableCell>
						<TableCell>{describeRole(upgrade.role)}</TableCell>
						<TableCell>{describeVersions(upgrade)}</TableCell>
						<TableCell>
							{UPGRADE_STATUS_LABELS[upgrade.status] ?? upgrade.status}
							{upgrade.reason && <p className="text-xs whitespace-normal text-muted-foreground">{upgrade.reason}</p>}
						</TableCell>
						<TableCell>{formatUtc(upgrade.finishedAt ?? upgrade.startedAt ?? upgrade.scheduledAt)}</TableCell>
					</TableRow>
				))}
			</TableBody>
		</Table>
	);
}

function UpcomingMonths({ schedule }: { schedule: UpgradeSchedule }) {
	return (
		<>
			<Table aria-label="Upcoming upgrades">
				<TableHeader>
					<TableRow>
						<TableHead>Month</TableHead>
						<TableHead>Notice</TableHead>
						<TableHead>Stage clusters</TableHead>
						<TableHead>Production clusters</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{schedule.upcoming.map((month) => (
						<TableRow key={month.month}>
							<TableCell>{formatMonth(month.month)}</TableCell>
							{month.skipReason
								? (
									<TableCell colSpan={3} className="whitespace-normal text-muted-foreground">
										{month.skipReason}
									</TableCell>
								)
								: (
									<>
										<TableCell>{formatUtc(month.noticeAt)}</TableCell>
										<TableCell>{formatUtc(month.stageAt)}</TableCell>
										<TableCell>{formatUtc(month.productionAt)}</TableCell>
									</>
								)}
						</TableRow>
					))}
				</TableBody>
			</Table>
			{schedule.blackouts.length > 0 && (
				<div>
					<p className="font-medium">No automatic upgrades during</p>
					<ul className="mt-1 list-disc pl-5">
						{schedule.blackouts.map((blackout) => (
							<li key={blackout.startsAt}>
								{formatUtc(blackout.startsAt)} to {formatUtc(blackout.endsAt)}
							</li>
						))}
					</ul>
				</div>
			)}
		</>
	);
}

function LinkedOrganizations({ organizationId }: { organizationId: string }) {
	const { data: links, isPending, error } = useQuery(organizationLinksQueryOptions(organizationId, true));
	if (isPending) { return <Skeleton className="h-8 w-full" />; }
	return (
		<>
			<p className="text-muted-foreground">
				A cluster in a linked organization can upgrade before one of yours as its stage cluster, and the other way
				round. Harper staff link organizations; contact support to add a link.
			</p>
			{error && !links
				? <ServerRefusal title="The linked organizations couldn't be loaded" error={error} />
				: !links || links.length === 0
				? <p>This organization isn't linked to any other.</p>
				: (
					<ul aria-label="Linked organizations" className="list-disc pl-5">
						{links.map((link) => <li key={link.id}>{link.organizationName ?? link.organizationId}</li>)}
					</ul>
				)}
		</>
	);
}
