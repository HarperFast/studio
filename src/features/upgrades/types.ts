// The nested parts of central manager's customer upgrade routes, which its OpenAPI document leaves as bare objects.
// Written from the route doc blocks at central-manager 4b0ee8b1 (src/resources/upgrades/, src/lib/upgrades/customer.js),
// with the two schedule fields 108f30951 added.

type UpgradeTrack = 'standard' | 'conservative' | 'free';

export type CycleStatus =
	| 'planned'
	| 'notified'
	| 'stage'
	| 'validating'
	| 'production'
	| 'done'
	| 'skipped'
	| 'missed';

type ClusterUpgradeStatus = 'planned' | 'due' | 'running' | 'done' | 'failed' | 'skipped' | 'missed';

export interface UpgradeSlot {
	/** 1 to 4: which occurrence of `weekday` in the month. */
	week: number;
	/** 1 (Monday) to 4 (Thursday). */
	weekday: number;
	startHourUtc: number;
	/** May upgrade outside the 15:00 to 23:00 UTC window. */
	offHours: boolean;
}

export interface UpgradeHold {
	on: boolean;
	by?: string | null;
	at?: string | null;
	/** On a cycle: the minor it kept to per Harper major, such as `{ "5": "5.5" }`. */
	minors?: Record<string, string> | null;
}

interface MovedDate {
	from: string;
	to: string;
}

interface CycleMoves {
	stageAt?: MovedDate;
	productionAt?: MovedDate;
	noticeAt?: MovedDate;
	by?: string;
	at?: string;
}

export interface NextCycle {
	id: string;
	status: CycleStatus;
	noticeAt: string | null;
	stageAt: string | null;
	productionAt: string | null;
	/** The build per Harper major, once chosen, such as `{ "5": "5.6.2" }`. */
	pins: Record<string, string> | null;
	hold: UpgradeHold | null;
	moved: CycleMoves | null;
}

interface UpcomingMonth {
	/** `YYYY-MM`. */
	month: string;
	noticeAt?: string | null;
	stageAt?: string | null;
	productionAt?: string | null;
	skipReason?: string | null;
}

interface UpgradeBlackout {
	startsAt: string;
	endsAt: string;
}

/** `GET /UpgradeSchedule/?organizationId=`. */
export interface UpgradeSchedule {
	organizationId: string;
	track: UpgradeTrack;
	/** The standing conservative hold; `null` off the conservative track. */
	hold: UpgradeHold | null;
	/** `null` for an organization with only free clusters, which upgrades in rounds. */
	slot: UpgradeSlot | null;
	/**
	 * Business days (Monday to Friday) before a slot's stage date that its notice goes out. Central manager sends it
	 * from 108f30951 (central-manager#1280); an older one leaves it out.
	 */
	noticeLeadBusinessDays?: number;
	/** Working days (Monday to Thursday) from a slot's stage date to its production date; as optional. */
	productionGapDays?: number;
	nextCycle: NextCycle | null;
	upcoming: UpcomingMonth[];
	blackouts: UpgradeBlackout[];
}

/** One cluster's upgrade, as `GET /Cluster/:id/upgrades` and a cycle's `clusters` give it. */
export interface ClusterUpgrade {
	id: string;
	clusterId: string;
	/** In CM's customer view of each row; the doc block does not list it. */
	organizationId?: string;
	cycleId: string | null;
	role: 'stage' | 'production' | 'free' | null;
	source: string;
	fromVersion: string | null;
	toVersion: string | null;
	status: ClusterUpgradeStatus;
	scheduledAt: string | null;
	startedAt: string | null;
	finishedAt: string | null;
	reason: string | null;
}

/** `GET /UpgradeCycle/:id`. */
export interface UpgradeCycle extends NextCycle {
	organizationId: string | null;
	month: string;
	kind: 'catch-up' | 'emergency' | 'rollback' | null;
	pinnedAt: string | null;
	skipReason: string | null;
	clusters: ClusterUpgrade[];
}

export interface LinkedCluster {
	id: string;
	name: string;
	organizationId: string;
	organizationName: string | null;
}

/** `GET /Cluster/:id/linkedClusters`. */
export interface ClusterLinks {
	/** The production cluster this cluster upgrades before. */
	production: LinkedCluster | null;
	/** The stage cluster that upgrades before this one. */
	stage: LinkedCluster | null;
}
