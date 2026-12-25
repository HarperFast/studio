import {
	SchemaCluster,
	SchemaClusterUpsert,
	SchemaClusterUpsertRegionPlan,
	SchemaHdbInstance,
	SchemaOrganization,
	SchemaRegionPlan,
	SchemaRole,
	SchemaUser,
} from './api.gen';
import { ENTERPRISE, SELF_SERVICE, UNRESTRICTED } from './orgType';

/*
 * Over time, it should be our goal to empty out this file. The types here should be described by our OpenAPI docs
 * instead of needing to be maintained on the client side. The types here are either described inaccurately or we have
 * not updated the client side yet to reflect the reality of the API.
 */

export interface OAuthConfig {
	id?: string; // oac-… — omit on create, required on update
	provider: 'okta' | string; // required on every call (even updates — send existing value)
	domain?: string; // <tenant>.okta.com — optional on read (API may omit), required by the add/edit forms
	clientId: string; // masked to '****' on read; omit/blank on update = keep existing
	clientSecret?: string; // masked to '****' on read; omit/blank on update = keep existing
	scope?: string; // e.g. "openid email profile"
	enabled?: boolean; // defaults true on create
	required?: boolean; // defaults false on create; true = force SSO for the org
	configuredAt?: string;
	configuredByUserId?: string;
}

export interface OAuthLockedRole {
	organizationName?: string;
	// Present when the org requires OAuth and the current session isn't authenticated via it.
	// The frontend uses this to render sign-in buttons instead of org content.
	oauthProviders?: Array<{ name: string; oauthConfigId: string }>;
}

/**
 * The staff permissions the UI gates on, matching the values `/User/current` returns in
 * `staffPermissions`. A subset — the API defines more, but only these drive UI decisions.
 */
export type StaffPermission =
	| 'org:read'
	| 'org:update'
	| 'org:delete'
	| 'role:read'
	| 'role:create'
	| 'role:update'
	| 'role:delete'
	| 'cluster:read'
	| 'cluster:create'
	| 'cluster:update'
	| 'cluster:delete'
	| 'cluster:connectReadOnly'
	| 'instance:read'
	| 'instance:update'
	| 'billing:read'
	| 'billing:write'
	| 'config:read'
	| 'config:write'
	| 'host:read'
	| 'region:read'
	| 'region:write'
	| 'grant:read'
	| 'grant:write'
	| 'plan:read'
	| 'plan:write'
	| 'monitoringPolicy:write'
	| 'user:read'
	| 'user:status'
	| 'systemStatus:write'
	| 'apiToken:create'
	| 'apiToken:self'
	| 'workflow:read'
	| 'workflow:manage'
	| 'chat:read'
	| 'chat:write'
	| 'agent:read'
	| 'agent:run';

export interface User extends Omit<SchemaUser, 'roles'> {
	roles: Record<SchemaOrganization['id'], SchemaRole & OAuthLockedRole>;
	fabricRole:
		| 'fabric_admin'
		| 'fabric_support'
		| 'fabric_readonly'
		| 'fabric_staff'
		| 'super_user'
		| 'least_privileged';
	/**
	 * What this account may do across organizations. Empty for customers; absent when the API
	 * predates the field (hasStaffPermission then falls back to role names).
	 */
	staffPermissions?: string[];
	/** The oac-… config ID used to authenticate this session, or null if password/global OAuth. */
	oauthConfigId: string | null;
}

export interface ServiceAccount {
	id: string;
	organizationId: string;
	name: string;
	roleId: string;
	/** null when the role no longer exists. */
	roleName: string | null;
	status: 'ACTIVE' | 'DISABLED';
	createdAt: string;
	createdByUserId: string | null;
	activeTokens: number;
}

/** A service account's API token as GET /ApiToken/ lists it — metadata only, never the secret. */
export interface OrganizationApiToken {
	id: string;
	name: string;
	serviceAccountId: string;
	organizationId: string;
	createdAt: string;
	expiresAt: string;
	lastUsedAt: string | null;
	createdByUserId: string | null;
	/** Listed by GET /ApiToken/ only; null when the creator has no user record. */
	createdByEmail?: string | null;
}

/** Response of POST /ApiToken/ — the only time the token itself is returned. */
export interface CreatedOrganizationApiToken extends OrganizationApiToken {
	token: string;
}

/** The staff roles a staff API token can carry (POST /Admin/ApiToken `role`). */
export type StaffApiTokenRole = 'fabric_readonly' | 'fabric_support' | 'fabric_staff' | 'fabric_admin';

/**
 * Whether a staff API token still authenticates. `idle` is a token that outlived its 5-day idle
 * window before its expiry; `expired` one that reached its expiry.
 */
export type StaffApiTokenStatus = 'active' | 'idle' | 'expired' | 'revoked';

/** A staff API token as listed by GET /Admin/ApiToken — never its secret. */
export interface StaffApiToken {
	id: string;
	name: string;
	role: StaffApiTokenRole;
	ownerUserId: string;
	createdByUserId: string;
	createdAt: string;
	expiresAt: string;
	lastUsedAt: string | null;
	revokedAt: string | null;
	status: StaffApiTokenStatus;
}

/** Response of POST /Admin/ApiToken — the token's one and only appearance of its secret. */
export interface MintedStaffApiToken extends StaffApiToken {
	operationToken: string;
}

/**
 * A Fabric-managed region as returned by GET /Admin/Region. `organizationIds` is the customer
 * scope: when set, only those organizations can see/select the region; null/empty means it is
 * global (available to everyone). The `*PreferredLocations` values must match `location` values
 * in the Location table (see AdminLocation).
 */
export interface AdminRegion {
	id: string;
	region: string;
	instanceCount: number;
	purchasedBlockMultiplier: number;
	latencyDescription: string;
	linodePreferredLocations?: string[];
	gcpPreferredLocations?: string[];
	forceLocations?: boolean;
	/** false = retired: hidden from GET /Region (new provisioning). Absent/true = active. */
	active?: boolean;
	organizationIds?: string[] | null;
	createdByUserId?: string;
	updatedByUserId?: string;
	createdAt?: string;
	updatedAt?: string;
}

/** Payload for POST /Admin/Region (create) and PATCH /Admin/Region/:id (edit, all optional). */
export interface AdminRegionPayload {
	id: string;
	region: string;
	instanceCount: number;
	purchasedBlockMultiplier: number;
	latencyDescription: string;
	linodePreferredLocations?: string[];
	gcpPreferredLocations?: string[];
	forceLocations?: boolean;
	active?: boolean;
	organizationIds?: string[] | null;
}

/**
 * A row of GET /Admin/Configuration/. `superUserOnly` is computed by central-manager, not stored: true
 * when only the core super user may change the key (staff hold config:write only for the rest).
 */
export interface AdminConfigurationEntry {
	name: string;
	description?: string | null;
	value: unknown;
	superUserOnly: boolean;
}

/**
 * An organization-owned custom region (central-manager `OrganizationRegion`, ids `oreg-…`): the
 * datacenters one unit occupies per provider and an optional fallback pool; its blocks per unit
 * derive from the shape. Clusters deploy it with `RegionPlan.quantity` units. Internal-only: staff
 * with `region:write` create and edit rows; organization members may read them.
 */
export interface OrganizationRegion {
	id: string;
	organizationId: string;
	name: string;
	placement: { linode?: string[]; gcp?: string[] };
	/** A Location region tag to fall back to; null = forced placement (never spills elsewhere). */
	fallbackGroup?: string | null;
	active?: boolean;
	createdByUserId?: string;
	updatedByUserId?: string;
	createdAt?: string;
	updatedAt?: string;
	/** GET /OrganizationRegion/:id only: live clusters whose plans deploy this region. */
	clusters?: Array<{ id: string; name: string; status?: string; quantity: number }>;
}

export interface OrganizationRegionPayload {
	organizationId: string;
	name: string;
	placement: { linode?: string[]; gcp?: string[] };
	fallbackGroup?: string | null;
	active?: boolean;
}

/** Only `active` may change while a live cluster references the row. */
export type OrganizationRegionPatch = Partial<Omit<OrganizationRegionPayload, 'organizationId'>>;

/** A cluster's region plan entry; `quantity` (default 1) is only meaningful for an `oreg-` region. */
export interface RegionPlan extends SchemaRegionPlan {
	quantity?: number;
}

/** A submitted region plan entry; `quantity` is accepted only for an `oreg-` region. */
export interface ClusterUpsertRegionPlan extends SchemaClusterUpsertRegionPlan {
	quantity?: number;
}

/**
 * A deployment location as returned by GET /Location. `location` is the value stored in a region's
 * preferred-location arrays; `locationName` is the display label; `cloudProvider` splits the Linode
 * and GCP pickers.
 */
export interface AdminLocation {
	id: string;
	location: string;
	locationName: string;
	/** Only these two providers exist today (see central-manager's loadLocations). */
	cloudProvider: 'linode' | 'gcp';
	regions: string[];
}

/** Host lifecycle statuses (central-manager's HOST_STATUS). */
export type HostStatus = 'PROVISIONING' | 'RUNNING' | 'DEGRADED' | 'REMOVING' | 'REMOVED' | 'TERMINATED';

/**
 * A row of GET /Admin/Host/ — a fixed summary of a host, not the raw Host record. Location fields are
 * null (and `regions` empty) when the host's Location no longer exists.
 */
export interface AdminHost {
	id: string;
	name: string;
	status: HostStatus | null;
	fqdn: string | null;
	ipAddress: string | null;
	cloudInstanceType: string | null;
	cloudInstanceId: string | null;
	locationId: string | null;
	location: string | null;
	locationName: string | null;
	cloudProvider: string | null;
	regions: string[];
	/** Dedicated scope: the organizations this host is reserved for. Null or empty = a shared host. */
	organizationIds: string[] | null;
	dynamicallyAssignable: boolean | null;
	underMaintenance: boolean | null;
	gpu: boolean | null;
	gpuType: string | null;
	gpuCount: number | null;
	embedHub: boolean | null;
	canaryHost: boolean | null;
	maxCPUCores: number | null;
	maxMemoryMb: number | null;
	maxStorageGb: number | null;
	usedCPUCores: number | null;
	usedMemoryMb: number | null;
	usedStorageGb: number | null;
	/** Non-terminal instances on the host (STOPPED and ERROR still count). */
	instanceCount: number;
	/** Organizations with instances on the host, most instances first. */
	organizations: Array<{ id: string; instanceCount: number }>;
	createdAt: string | null;
	updated: number | null;
	terminatedAt: string | null;
}

/**
 * A row of the central-manager `SystemStatus` table — the backing store for the
 * notification center (issue #1259). Not in the generated OpenAPI types yet, so
 * declared here (see the note at the top of this file).
 */
export interface SystemStatusNotification {
	id: string;
	/** Freeform category, e.g. 'error' | 'warning' | 'maintenance' | 'info'. Treated as serious by default. */
	type: string;
	message: string;
	/** Optional deep link: an absolute URL (external, new tab) or a relative path (internal route). */
	url?: string | null;
	/** Start of the active window (UTC). Null/absent = active from the beginning of time. Harper `Date` → ISO string or epoch ms. */
	startAt?: string | number | null;
	/** End of the active window (UTC). Null/absent = never expires. Harper `Date` → ISO string or epoch ms. */
	endAt?: string | number | null;
}

// central-manager#867. Returned on GET /Organization/:id only to staff holding org:read; written through
// PATCH /Admin/Organization/:id. expiresAt null: no expiry.
export interface OrganizationHarperVersion {
	name: string;
	version: string;
	expiresAt: string | null;
}

export interface Organization extends SchemaOrganization {
	type: UNRESTRICTED | ENTERPRISE | SELF_SERVICE | string | undefined;
	/**
	 * Grants minted against this organization that no cluster has claimed yet — what the add-cluster
	 * page offers as vouchers. Customer projection, claimable only (active and unbound), soonest
	 * ending first. Absent on a central-manager that predates the field.
	 */
	unboundGrants?: ClusterGrant[];
	harperVersions?: OrganizationHarperVersion[] | null;
	// From central-manager#888: only the clusters with an instance still copying; absent when central manager can't say.
	clusterSyncSummaries?: Record<string, ClusterSyncSummary>;
	settings?: {
		oauthConfigs?: OAuthConfig[];
		apiTokensEnabled?: boolean;
	};
}

export interface SchemaOrganizationDomain {
	id: string;
	organizationId: string;
	clusterId: string;
	domain: string;
	status: string;
	challengeToken: string;
	challengeTxtRecord: string;
}

export interface LocalUser {
	active: boolean;
	username: string;
	role: LocalRole;
	__updatedtime__: number;
	__createdtime__: number;
}

export interface LocalRole {
	permission: LocalRolePermission;
	role: string;
	id: string;
	__updatedtime__: number;
	__createdtime__: number;
}

export interface LocalRolePermission {
	super_user?: boolean;
	cluster_user?: boolean;
	// `true` grants DDL everywhere; an array of database names scopes it to those databases, and
	// the role still relies on its explicit table permissions elsewhere.
	structure_user?: boolean | string[];
	// Optional operation allowlist (Harper 5.0+): operation/group names; when present, unlisted
	// operations are denied and listed super_user-only operations are granted to the role.
	operations?: string[];

	[databaseName: string]: LocalRoleSchemaRecord | boolean | string[] | undefined;
}

export interface LocalRoleSchemaRecord {
	tables: Record<string, LocalRolePermissionTable | LocalLegacyRolePermissionTable>;
}

export interface LocalRolePermissionTable {
	read: boolean;
	insert: boolean;
	update: boolean;
	delete: boolean;
	attribute_permissions: LocalRoleAttributePermissionTable[] | null;
}

export type LocalRolePermissionAction = keyof Omit<LocalRolePermissionTable, 'attribute_permissions'>;

export interface LocalRoleAttributePermissionTable {
	attribute_name: string;
	read: boolean;
	insert: boolean;
	update: boolean;
}

export interface LocalLegacyRolePermissionTable {
	read: boolean;
	insert: boolean;
	update: boolean;
	delete: boolean;
	attribute_restrictions: LocalLegacyRoleAttributePermissionTable[];
}

export interface LocalLegacyRoleAttributePermissionTable {
	attribute_name: string;
	read: boolean;
	insert: boolean;
	update: boolean;
	delete: boolean;
}

export type LocalRoleAttributePermissionAction = keyof Omit<LocalRoleAttributePermissionTable, 'attribute_name'>;

export interface Instance extends Omit<SchemaHdbInstance, 'cluster' | 'instanceFqdn' | 'recordLocks'> {
	cluster: Cluster;
	/** Reported disk usage on a managed instance. */
	usedStorageGb?: number;
	// Central manager writes null, not false, when it turns record locks off on a member.
	recordLocks?: boolean | null;
	// The generated schema marks this required, but central manager can list an instance without one.
	instanceFqdn?: string;
	status?: BadgeStatus;
	// Returned by the CM but not yet in the generated OpenAPI schema. True when the instance was
	// (re)started in safe mode — Harper core is up but user apps/components are not loaded.
	safeMode?: boolean;
	// Returned by the CM but not yet in the generated OpenAPI schema. `applying`, `applied` or `releasing` while the
	// instance is out of service for maintenance, whatever its status says; else null.
	drainPhase?: string | null;
	// Returned by the CM but not yet in the generated OpenAPI schema. The Harper version host manager last saw running;
	// null from the start of an upgrade until the new version reports in.
	reportedVersion?: string | null;
	// Returned by the CM on a Fabric-managed cluster (the host manager’s last `InstanceMonitoring` report) but not in the
	// generated OpenAPI schema. Absent until the first report.
	usedStorageGb?: number | null;
	// Returned by the CM but not in the generated OpenAPI schema. Set once the host manager confirms a TERMINATED
	// instance is torn down; until then it can still answer its peers.
	terminationConfirmedAt?: string | null;
	// The `models` entries central manager set up for the instance, with each token masked. Returned by
	// the CM but not yet in the generated OpenAPI schema.
	modelsConfig?: unknown;
	// The instance's shard ID on a sharded cluster; never changes. Returned by the CM but not yet in the generated schema.
	shard?: number;
}

/** One row of a comp's shape. `regionId` is null for a self-hosted plan. */
export interface GrantShapeEntry {
	planId: string;
	regionId: string | null;
	/** An org region's units; absent means 1. */
	quantity?: number;
}

/** What a promo code gives: money off the org's bills, or a free cluster of a fixed shape. */
export type PromoKind = 'credit' | 'voucher';

/** One code an organization redeemed, from `GET /PromoRedemption/?organizationId=` (central-manager#913). */
export interface PromoRedemptionView {
	code: string;
	kind: PromoKind;
	/**
	 * CLAIMED while a redemption is still landing; FAILED when it never did (redeeming the code again resumes
	 * it); EXPIRED is a credit whose use-by date passed.
	 */
	status: 'CLAIMED' | 'APPLIED' | 'EXPIRED' | 'FAILED';
	redeemedAt: string;
	creditCents?: number;
	creditExpiresAt?: string;
	/** Credit no invoice has spent yet. Null when central manager could not read it. */
	remainingCents?: number | null;
	expiredAt?: string | null;
	grantId?: string | null;
	shape?: GrantShapeEntry[] | null;
	voucherEndsAt?: string | null;
	voucherClaimed?: boolean;
}

/** A promo code as staff see it on `GET /Admin/PromoCode`, with its redemption totals. */
export interface AdminPromoCode {
	id: string;
	kind: PromoKind;
	redeemBy: string;
	/** A soft cap: redemptions made at the same moment can go past it, which `overCap` reports. */
	maxRedemptions: number | null;
	disabledAt: string | null;
	creditCents: number | null;
	creditValidDays: number | null;
	shape: GrantShapeEntry[] | null;
	voucherDays: number | null;
	campaign: string | null;
	createdByUserId: string | null;
	createdAt: string | null;
	redemptions: number;
	issuedCents: number;
	expiredCents: number;
	/** Credit not yet expired that no invoice has taken yet. */
	liveCreditCents: number;
	overCap: boolean;
}

/** One organization's redemption of a code, as `GET /Admin/PromoCode/:code` lists them in `redemptionList`. */
export interface AdminPromoRedemption {
	id: string;
	organizationId: string;
	organizationName: string | null;
	redeemedByUserId: string | null;
	redeemedByEmail: string | null;
	redeemedAt: string;
	status: PromoRedemptionView['status'];
	creditCents?: number | null;
	creditExpiresAt?: string | null;
	/** Credit removed at its use-by date, plus any released afterwards; set once the redemption is EXPIRED. */
	expiredCents?: number | null;
	/** Credit no invoice has taken yet; 0 once EXPIRED. */
	remainingCents?: number | null;
	grantId?: string | null;
	voucherEndsAt?: string | null;
	/** The cluster that claimed the voucher; null while it is unclaimed. */
	clusterId?: string | null;
}

export interface AdminPromoCodeDetail extends AdminPromoCode {
	redemptionList: AdminPromoRedemption[];
}

/**
 * A cluster's commercial terms, as projected for customers by central-manager. Returned on
 * `GET /Cluster/:id` and on each cluster in `GET /Organization/:id`. Not in the generated OpenAPI
 * types yet, so declared here (see the note at the top of this file).
 *
 * When no grant is live this carries the last finished one instead, so a suspended cluster can say
 * what ended and when. Staff-only fields (reason, actor ids, origin) are deliberately not projected.
 */
export interface ClusterGrant {
	id: string;
	/**
	 * purchased = self-serve, Stripe-invoiced; contracted = signed contract, billed offline (what an
	 * unrestricted org derives); trial = clock-bounded; comped = admin-minted for a cluster, scoped to
	 * plans and regions, never deleted at end; free = a $0 self-hosted plan, never invoiced.
	 */
	source: 'trial' | 'purchased' | 'contracted' | 'comped' | 'free' | string;
	status: 'ACTIVE' | 'EXPIRED' | 'REVOKED' | string;
	/**
	 * Server-computed. Use this rather than deriving from `status`: an ACTIVE row past its `endsAt`
	 * is not live until the expiry runner stamps it, so status alone reads as live when service
	 * has already been withdrawn.
	 */
	isActive: boolean;
	startsAt: string | null;
	endsAt: string | null;
	cycleAnchor: string | null;
	/**
	 * The rule that chose `cycleAnchor`: the day the grant started (anniversary), or the 1st of the
	 * month (calendar). Null reads as anniversary. Only a contracted grant may be on the calendar.
	 */
	cadence?: 'anniversary' | 'calendar' | null;
	/** `conversion-pending` is a bounded conversion window, not the customer's terms. */
	expiryPolicy: 'consumer-trial' | 'enterprise-grace' | 'comped' | 'conversion-pending' | 'none' | null;
	/** Last expiry-policy stage the runner applied; null before the first one. */
	currentStage: ExpiryStage | null;
	stageUpdatedAt: string | null;
	/**
	 * Trial only: when its first overage minted the one grace block. `endsAt` is then the sooner of
	 * the original end and the end of the grace period — the usage was extended, the date may have
	 * moved earlier.
	 */
	overageAt?: string | null;
	/**
	 * What an admin-issued grant covers, or null when unrestricted. Both are EXACT lists — an id not
	 * named is not covered, with no family or size inference. A picker should offer exactly these.
	 */
	allowedPlanIds: string[] | null;
	allowedRegionIds: string[] | null;
	/**
	 * A comp is for ONE exact cluster: these (plan, region) pairs, no more, no fewer. A claim must
	 * match them exactly and any later plan change converts the cluster to paid. Null on every
	 * other source, which scope through the allow-lists above.
	 */
	shape?: GrantShapeEntry[] | null;
	/**
	 * The whole expiry schedule with each stage's due date. Computed by central-manager on every
	 * read, never stored, so editing a policy moves these immediately — don't cache them.
	 *
	 * Null when the policy has no stage table (`none`) or the grant has no usable `endsAt`. Length
	 * varies by policy: `enterprise-grace` has five stages, `consumer-trial` four, `comped` three — read the array,
	 * never assume a shape, and never infer the policy from `source`.
	 */
	timeline: ExpiryStageDue[] | null;
	/**
	 * Comp only: the customer chose to keep this plan, paying from `endsAt`. Null while they haven't. The key is
	 * absent from a central manager that cannot schedule it (older, or the feature flag off), and only its presence
	 * makes "Keep this plan" an offer.
	 */
	continueAsPaid?: { requestedAt: string } | null;
}

/**
 * A raw ClusterGrant row as `GET /Admin/ClusterGrant/` returns it — the full table row, staff-only
 * fields included, unlike the customer projection on Cluster. `isActive` and `timeline` are
 * computed by central-manager on the customer projection and requested for the admin rows too;
 * optional here so the page renders honestly against a CM that doesn't compute them yet.
 */
export interface AdminClusterGrant {
	id: string;
	organizationId: string;
	/** Null = an unbound voucher the cluster-create flow later claims. */
	clusterId: string | null;
	source: ClusterGrant['source'];
	status: ClusterGrant['status'];
	origin?: 'derived' | 'admin' | null;
	cadence?: ClusterGrant['cadence'];
	startsAt: string | null;
	cycleAnchor?: string | null;
	endsAt: string | null;
	expiryPolicy: ClusterGrant['expiryPolicy'];
	currentStage: ExpiryStage | null;
	stageUpdatedAt?: string | null;
	allowedPlanIds?: string[] | null;
	allowedRegionIds?: string[] | null;
	/**
	 * A comp is for ONE exact cluster: these (plan, region) pairs, no more, no fewer. A claim must
	 * match them exactly and any later plan change converts the cluster to paid. Null on every
	 * other source, which scope through the allow-lists above.
	 */
	shape?: GrantShapeEntry[] | null;
	grantedByUserId?: string | null;
	updatedByUserId?: string | null;
	reason?: string | null;
	createdAt?: string;
	updatedAt?: string;
	isActive?: boolean;
	timeline?: ExpiryStageDue[] | null;
	/**
	 * When the cluster's earliest live usage block renews — a RENEWAL boundary, not a billing one:
	 * comp and gift grants renew like anything else, they are simply never invoiced. Read by
	 * central-manager off the live PurchasedBlocks, so a cluster whose region plans sit on different
	 * periods reports the soonest, already capped at the grant's own end.
	 *
	 * Null when there is nothing to renew: an unbound voucher, a cluster with no live blocks, or a
	 * trial — a trial's block expiry is the trial end, which its timeline already shows.
	 */
	nextCycleAt?: string | null;
}

/**
 * GET /Admin/ExpiryPolicy — the expiry policy tables as central-manager runs them. Reference data:
 * the tables are code (`editableAtRuntime: false`), served so admin surfaces can show a timeline's
 * meaning without studio encoding any of it. `destructive` marks stages whose actions stop or
 * delete the cluster; which actions those are stays server-side.
 */
export interface AdminExpiryPolicies {
	editableAtRuntime: false;
	policies: Record<string, AdminExpiryPolicyStage[]>;
}

export interface AdminExpiryPolicyStage {
	stage: ExpiryStage;
	/** Offset from the grant's endsAt; negative = before it. */
	daysFromEnd: number;
	/** Usage percentage that can trigger the stage early, when the policy sets one. */
	orUsagePct?: number | null;
	actions: string[];
	destructive: boolean;
}

export interface ExpiryStageDue {
	stage: ExpiryStage;
	dueAt: string | null;
	applied: boolean;
}

/** A comp offer as the organization sees it (central-manager `offerForCustomer`): no staff fields. */
export interface ClusterGrantOffer {
	id: string;
	shape: { planId: string; regionId: string | null; quantity?: number }[];
	endsAt: string | null;
}

export type ExpiryStage = 'AWAITING_PLAN' | 'WARNED' | 'FINAL_WARNING' | 'GRACE' | 'SHUTDOWN' | 'DELETED';

export interface Cluster extends Omit<SchemaCluster, 'instances' | 'plans'> {
	// TODO: Can we return enums from the server to make this easier?
	status?: string | 'PROVISIONING' | 'UPDATING' | 'RUNNING' | 'TERMINATING' | 'TERMINATED' | 'FAILED';
	// Use the patched Instance (adds status + safeMode) rather than the raw generated shape.
	instances?: Instance[];
	/** The governing grant, or null for a cluster that never had one (self-hosted, or pre-grant). */
	grant?: ClusterGrant | null;
	/**
	 * A comp Harper staff offered against the live grant: accepted by an edit that sends exactly its plans with
	 * `grantId` set to its id. Null when none is open or it can no longer be accepted; absent on an older central manager.
	 */
	grantOffer?: ClusterGrantOffer | null;
	/** `purchased` once staff move this cluster of an unrestricted organization onto paid terms (central-manager#890). */
	commercialSource?: string | null;
	/** PLAN_ENDED or PAYMENT_FAILED once service was deliberately withdrawn. Distinguishes that stop from a user stop. */
	suspendedReason?: string | null;
	/** Who last ran a container op: a user id, or a central-manager actor such as `unpaid-invoices`. */
	lastContainerActionBy?: string | null;
	/**
	 * A trial->paid conversion in flight: APPLYING while the server starts the cluster and lands the
	 * plan, FAILED if it did not land, null when none is in flight (a completed conversion looks the
	 * same as a cluster that never converted). Best-effort — FAILED is reliable, but a missing marker
	 * on a cluster whose grant is still `conversion-pending` means "probably still applying", never
	 * success.
	 */
	conversionState?: 'APPLYING' | 'FAILED' | null;
	/** From the cluster's plan, even one the catalogue no longer lists; null without a plan. Absent on an older central manager. */
	deploymentType?: 'colocated' | 'dedicated' | 'self-hosted' | null;
	plans?: RegionPlan[];
	// The job the cluster was created for (a Studio `CLUSTER_PRESETS` id); absent or null for a blank cluster.
	// Being added to central-manager; not yet in the generated OpenAPI schema.
	preset?: string | null;
	/** The durable workflow holding the cluster (an upgrade, say); set until it ends, and cluster mutations 409 meanwhile. */
	workflowId?: string | null;
	/** How the last restart ran (`drained`, say). Cleared when it leaves the cluster `RUNNING`, not by a later repair. */
	restartStrategy?: string | null;
	/** The load balancer's provider: `route53`, or GTM when absent. */
	glbProvider?: string | null;
	/** Present on a sharded cluster, fixed at create. Returned by the CM but not yet in the generated schema. */
	sharding?: { shards: number; minOwners: number; spares?: number } | null;
}

export interface ClusterSyncSummary {
	syncing: number;
	// The slowest syncing member's fraction copied (0..1); absent while any member's expected size is unknown.
	progress?: number;
}

// Every cluster renews; central manager ignores `autoRenew`, so it is never sent.
export interface ClusterUpsert extends Omit<SchemaClusterUpsert, 'regionPlans' | 'autoRenew'> {
	/**
	 * Cluster-wide record locks (Harper 5.3.0+, not self-hosted). On create, `true` opts in. An update
	 * sends it alone: central manager answers 400 when `name`, `regionPlans`, `version`, `domainIds`
	 * or `generateDomainCerts` come with it (`updateCluster.js`); `skipGtmWait` may.
	 */
	recordLocks?: boolean;
	regionPlans: ClusterUpsertRegionPlan[];
	skipGtmWait?: boolean;
	/**
	 * With `version` or `recordLocks`: how many instances update at a time, 1 (the default) to half the RUNNING
	 * instances, and 1 on a sharded cluster. Central manager answers 400 outside that.
	 */
	batchSize?: number;
	version?: string;
	/**
	 * Create: an unbound grant to claim for the new cluster, binding it in place of a payment method. Edit: the
	 * cluster's `grantOffer` id to accept, with `regionPlans` exactly its shape and nothing else. Absent from the
	 * generated spec.
	 */
	grantId?: string;
	preset?: string;
	/**
	 * Edit only: keep a comp's plan, paid from the comp's end. Central manager acts on it only when the request's
	 * regions, plans and units (and, self-hosted, instances) equal the cluster's, and answers 400 otherwise.
	 */
	continueAsPaid?: true;
}

export interface InstanceDatabaseMap {
	[databaseName: string]: InstanceDatabaseTableMap;
}

export interface InstanceDatabaseTableMap {
	[tableName: string]: InstanceTable;
}

export interface InstanceTable {
	schema: string;
	name: string;
	hash_attribute?: string;
	primary_key?: string;
	audit: boolean;
	schema_defined: boolean;
	db_size: number;
	sources: unknown[];
	/** Omitted when describe is requested with `skip_record_count` (the count scan is expensive). */
	record_count?: number;
	/** Present (alongside an estimated `record_count`) when the count exceeded the server's exact-count budget. */
	estimated_record_range?: [number, number];
	table_size: number;
	db_audit_size: number;
	last_updated_record?: number;
	attributes: InstanceAttribute[];
	/**
	 * The table's full-text indexes (Harper 5.3+), each with its readiness on the node that answered.
	 * An index's sources are filtered to those the caller can read, and an index with none is left out.
	 * A `FullText` field never appears in `attributes`.
	 */
	full_text_indexes?: FullTextIndexDescription[];
}

/** One entry of `describe_table`'s `full_text_indexes` (harper `dataLayer/schemaDescribe.ts`, v5.3). */
export interface FullTextIndexDescription {
	/** The `FullText` field's name, which is what a search condition names. */
	name: string;
	fields: Array<{ name: string; weight: number; media_type?: string; highlight?: true }>;
	analyzer: string;
	stop_words: boolean;
	positions: boolean;
	surface_terms: boolean;
	synonyms: Array<{ source: string; replacements: string[] }>;
	/** `false` when the index doesn't highlight; a search that asks for highlights is then refused. */
	highlighting: false | { maxFragments: number; fragmentLength: number };
	/** Which modes this index answers: `any`, `all` and `fuzzy` always; `phrase` with positions; `prefix` and `fuzzy-prefix` with surface terms. */
	query_modes: string[];
	readiness: {
		state: 'unknown' | 'ready' | 'rebuilding' | 'needs-rebuild' | 'unavailable' | string;
		reason?: string;
		owner_epoch: string;
		rebuild_attempts: number;
	};
}

export interface InstanceAttribute {
	attribute: string;
	/** Scalar type name, `'array'`, or — for relationship attributes — the related table's type name. */
	type?: 'ID' | 'String' | 'Int' | 'Long' | 'Float' | 'BigInt' | 'Boolean' | 'Any' | 'Date' | 'Bytes' | 'Blob' | string;
	/** Element type of an `array` attribute: a scalar name, or a table name for to-many relationships. */
	elements?: string;
	is_primary_key?: boolean;
	indexed?: boolean | unknown;
	nullable?: boolean;
	/** True for `@computed` attributes (server only returns them when asked with `include_computed`). */
	computed?: boolean;
	/** Set on an `@embed` field (Harper 5.1+): the field it is embedded from, and the model. */
	embed?: { source: string; model?: string };
	/** Sub-fields of an object-typed attribute (includes to-one relationship targets on Harper 4.x). */
	properties?: Array<{ name: string; type?: string }>;
}
