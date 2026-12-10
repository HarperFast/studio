import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { AdminLoadError } from '@/features/admin/components/AdminLoadError';
import { PricingTable } from '@/features/admin/components/PricingTable';
import { formatOrgLabel, getOrganizationsQueryOptions } from '@/features/admin/regions/queries/getOrganizations';
import { useStaffPermission } from '@/hooks/useAuth';
import { useDebounce } from '@/hooks/useDebounce';
import { AdminClusterGrant, ClusterGrant } from '@/integrations/api/api.patch';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowUpIcon, PencilIcon, PlusIcon } from 'lucide-react';
import { ReactNode, useMemo, useState } from 'react';
import { CreateGrantModal, GrantReplacement } from './components/CreateGrantModal';
import { ExpiryPolicyPanel } from './components/ExpiryPolicyPanel';
import { GrantCreatedModal } from './components/GrantCreatedModal';
import { GrantFormModal } from './components/GrantFormModal';
import { getGrantsQueryOptions, GrantOrder } from './queries/getGrants';

const dateFmt = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
const fmtDate = (iso: string | null | undefined) => {
	if (!iso) { return '—'; }
	const at = new Date(iso);
	return Number.isNaN(at.getTime()) ? '—' : dateFmt.format(at);
};

/**
 * The one state marker a row carries, shown inline on the grant id the way the regions table marks
 * an inactive region. "Lapsed" is the server-computed case a stored status can't show: an ACTIVE
 * row past its endsAt that the runner hasn't stamped yet.
 */
type BadgeVariant = 'success' | 'warning' | 'destructive' | 'secondary';

function stateBadge(grant: AdminClusterGrant): { label: string; variant: BadgeVariant } {
	// Lapsed is the one that wants attention: the server says the grant is no longer live, but the
	// runner has not stamped it, so nothing has acted on the cluster yet.
	if (grant.isActive === false && grant.status === 'ACTIVE') {
		// Not live yet is not the same as no longer live: a future startsAt is the only other way an
		// ACTIVE row reads as inactive, and it wants no attention at all.
		if (grant.startsAt && new Date(grant.startsAt).getTime() > Date.now()) {
			return { label: 'Scheduled', variant: 'secondary' };
		}
		return { label: 'Lapsed', variant: 'warning' };
	}
	// Revoked and Expired both end a grant, but not the same way — one ran its course, the other was
	// taken away by an admin. Sharing a colour lost the only distinction worth scanning for.
	if (grant.status === 'REVOKED') { return { label: 'Revoked', variant: 'destructive' }; }
	if (grant.status === 'EXPIRED') { return { label: 'Expired', variant: 'secondary' }; }
	return { label: 'Active', variant: 'success' };
}

/**
 * Stage and date of the next thing the expiry runner will do, off the server-computed timeline.
 * Studio deliberately holds no expiry offsets (see grantExpiry.ts), so with no timeline the cell
 * shows a dash rather than a guess.
 */
function nextDue(grant: AdminClusterGrant): string {
	// The runner skips revoked grants and never visits an unbound voucher, so a timeline the server
	// still computes for them names actions that will not happen.
	if (grant.status === 'REVOKED' || !grant.clusterId) { return '—'; }
	const next = grant.timeline?.find((entry) => !entry.applied);
	if (!next) { return '—'; }
	return `${next.stage} · ${fmtDate(next.dueAt)}`;
}

/** 'any' is the unfiltered state. */
/**
 * A column that is also the sort control. central-manager offers exactly two orderings and they
 * correspond to these two columns, so a separate dropdown was an indirection — the arrow marks
 * which column the server ordered by. Both orderings are ascending (soonest first), so there is no
 * direction to toggle.
 */
function SortableHead(
	{ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode },
) {
	return (
		<TableHead aria-sort={active ? 'ascending' : undefined} className={active ? 'text-foreground' : undefined}>
			<button
				type="button"
				onClick={onClick}
				aria-pressed={active}
				title={active ? 'Sorted by this column' : 'Sort by this column'}
				className="group inline-flex min-h-8 cursor-pointer items-center gap-1 rounded-sm hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
			>
				{children}
				{
					/* Both arrows are always drawn, the inactive one dimmed. Revealing it only on hover made the
				    column look unsortable until you happened to point at it, and made clicking read as an arrow
				    appearing rather than a sort being applied. */
				}
				<ArrowUpIcon
					className={`size-3.5 transition-opacity ${active ? 'opacity-100' : 'opacity-30 group-hover:opacity-60'}`}
					aria-hidden
				/>
			</button>
		</TableHead>
	);
}

const ANY = 'any';

// The API's own enum values, not derived from fetched rows: with server-side narrowing the fetched
// rows only contain the value already picked, which would leave nothing to switch to.
const SOURCES: ClusterGrant['source'][] = ['trial', 'purchased', 'contracted', 'comped', 'free'];
const STATUSES: ClusterGrant['status'][] = ['ACTIVE', 'EXPIRED', 'REVOKED'];

export function GrantsAdminIndex() {
	const [search, setSearch] = useState('');
	const [source, setSource] = useState(ANY);
	// Settled grants are permanent history — nothing deletes them — so they grow without bound and
	// would eventually be all a reader sees. Live grants are bounded by the cluster count, and are
	// the ones anyone acts on, so the page opens on them.
	const [status, setStatus] = useState<string>('ACTIVE');
	// ends-at reads as history ("when did this end"); next-due answers the pipeline question
	// ("what fires next"). They genuinely disagree, so it is a choice rather than a default.
	const [order, setOrder] = useState<GrantOrder>('ends-at');
	const [editing, setEditing] = useState<AdminClusterGrant | null>(null);
	const [creating, setCreating] = useState(false);
	const [created, setCreated] = useState<AdminClusterGrant[] | null>(null);
	const [replacing, setReplacing] = useState<GrantReplacement | null>(null);
	// The page needs grant:read; changing terms posts to the grant:write-gated endpoint.
	const canWriteGrants = useStaffPermission('grant:write');
	// Switching a cluster to paid charges the customer's card, so it also needs billing:write.
	const canBill = useStaffPermission('billing:write');
	const searchText = search.trim().toLowerCase();
	const requestedSearch = useDebounce(searchText, 300);
	// Every filter narrows on the server, before its row limit: a grant past the limit is still found.
	const { data: report, isLoading, isError, error, isPlaceholderData } = useQuery({
		...getGrantsQueryOptions({
			source: source === ANY ? undefined : source,
			status: status === ANY ? undefined : status,
			order,
			search: requestedSearch || undefined,
		}),
		// Without this the rows give way to the loading line on every search.
		placeholderData: keepPreviousData,
	});
	const { data: orgResult } = useQuery(getOrganizationsQueryOptions());
	const grants = report?.grants;

	const orgNameById = useMemo(
		() => new Map((orgResult?.organizations ?? []).map((o) => [o.id, o.name])),
		[orgResult],
	);

	// An older central-manager ignores `search` and sends no echo of it.
	const serverSearches = report?.search !== undefined;
	// The rows on screen are still the previous answer: typed text not yet sent, or a request in flight.
	const pending = isPlaceholderData || requestedSearch !== searchText;
	const searchedOnServer = serverSearches && !pending;
	const searching = serverSearches && pending;
	const noGrantsAtAll = !isError && !isLoading && !pending && (!grants || grants.length === 0) && source === ANY
		&& status === ANY && !searchText;

	const filtered = useMemo(() => {
		if (searchedOnServer) { return grants ?? []; }
		const q = searchText;
		return (grants ?? [])
			.filter((g) =>
				!q
				|| g.id.toLowerCase().includes(q)
				|| (g.clusterId ?? 'unbound').toLowerCase().includes(q)
				|| g.organizationId.toLowerCase().includes(q)
				|| (orgNameById.get(g.organizationId) ?? '').toLowerCase().includes(q)
				|| g.source.toLowerCase().includes(q)
				|| g.status.toLowerCase().includes(q)
				|| (g.currentStage ?? '').toLowerCase().includes(q)
				|| (g.reason ?? '').toLowerCase().includes(q)
			);
		// No client sort: the server orders the whole filtered set before capping, and re-sorting
		// here by endsAt would silently undo the next-due ordering it does not know about.
	}, [grants, searchText, searchedOnServer, orgNameById]);

	return (
		<div className="max-w-6xl">
			<div className="flex flex-col items-start gap-4 sm:flex-row sm:justify-between">
				<div>
					<h1 className="text-2xl font-light">Grants</h1>
					<p className="mt-2 max-w-prose text-sm leading-relaxed text-muted-foreground">
						Manage cluster coverage and expiry. Grants without a cluster are vouchers that an organization can claim
						when it creates a cluster.
					</p>
				</div>
				{canWriteGrants && (
					<Button variant="submit" onClick={() => setCreating(true)} className="shrink-0">
						<PlusIcon />
						Create grant
					</Button>
				)}
			</div>

			<div className="mt-6">
				{/* Outside the result below, so a failed search leaves the filters there to change. */}
				{!noGrantsAtAll && (
					<div className="mb-3 flex flex-wrap items-center gap-2">
						<Input
							value={search}
							onChange={(e) => setSearch(e.target.value)}
							placeholder="Filter by grant, cluster, organization, or reason…"
							aria-label="Filter grants"
							className="w-full sm:min-w-56 sm:max-w-md sm:flex-1"
						/>
						<Select value={source} onValueChange={setSource}>
							<SelectTrigger className="w-36" aria-label="Filter by source">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectGroup>
									<SelectItem value={ANY}>Any source</SelectItem>
									{SOURCES.map((value) => <SelectItem key={value} value={value}>{value}</SelectItem>)}
								</SelectGroup>
							</SelectContent>
						</Select>
						<Select value={status} onValueChange={setStatus}>
							<SelectTrigger className="w-36" aria-label="Filter by status">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectGroup>
									<SelectItem value={ANY}>Any status</SelectItem>
									{STATUSES.map((value) => <SelectItem key={value} value={value}>{value}</SelectItem>)}
								</SelectGroup>
							</SelectContent>
						</Select>
					</div>
				)}
				{isLoading
					? <p className="text-sm text-muted-foreground">Loading grants…</p>
					: isError
					? <AdminLoadError what="grants" error={error} permissions={['grant:read']} />
					: noGrantsAtAll
					? (
						<p className="rounded-xl border border-dashed border-border px-4 py-6 text-sm text-muted-foreground">
							No grants yet.
						</p>
					)
					: (
						<>
							<p className="mb-4 text-sm text-muted-foreground" aria-live="polite">
								{searching
									? 'Searching…'
									: filtered.length === (report?.returned ?? 0)
									? `${filtered.length} ${filtered.length === 1 ? 'grant' : 'grants'}`
									: `${filtered.length} of ${report?.returned} ${report?.returned === 1 ? 'grant' : 'grants'}`}
							</p>

							{
								/* Deliberately not "the first N": the server caps the walk before ordering, so a
							    truncated result is a sample rather than a prefix. Wording that stays true either
							    way, since sorting-before-capping is an open ask on the central-manager side. */
							}
							{report?.truncated && (
								<p
									className="mb-4 rounded-md border border-amber-500/50 bg-amber-50/50 px-3 py-2 text-sm text-amber-600 dark:bg-amber-950/20 dark:text-amber-400"
									role="alert"
								>
									<span className="font-medium">This list is incomplete.</span> {report.matched != null
										? `Showing ${report.returned} of ${report.matched} matching grants.`
										: `The server returned ${report.returned} grants and stopped there.`} {serverSearches
										? 'Search, or narrow the source or status filters, to find the rest.'
										: 'The filter box only searches the ones that loaded, so a grant that exists can look missing. Narrow the source or status filters to see the rest.'}
								</p>
							)}
							{filtered.length === 0
								? !searching && (
									<p className="text-sm text-muted-foreground">
										No grants match the current filters.
										{report?.truncated && !searchedOnServer
											&& " A matching grant may exist past the server's limit — narrow the source or status filters and try again."}
									</p>
								)
								: (
									<PricingTable aria-label="Grants">
										<TableHeader>
											<TableRow>
												{/* First, not last: at the far right it sat past the scroll edge on most screens. */}
												<TableHead className="w-0" />
												<TableHead>Grant</TableHead>
												<TableHead>Status</TableHead>
												<TableHead>Reason</TableHead>
												<TableHead>Organization</TableHead>
												<TableHead>Cluster</TableHead>
												<TableHead>Source</TableHead>
												<SortableHead active={order === 'next-due'} onClick={() => setOrder('next-due')}>
													Next due
												</SortableHead>
												<TableHead
													className="whitespace-nowrap"
													// A renewal, not a bill: comp and gift grants renew too, they are simply never
													// invoiced — so the column can't be called "Next bill".
													title="When the cluster's earliest live usage block renews. Comp and gift grants renew like any other; they are just never invoiced."
												>
													Renews
												</TableHead>
												<SortableHead active={order === 'ends-at'} onClick={() => setOrder('ends-at')}>
													Ends
												</SortableHead>
											</TableRow>
										</TableHeader>
										<TableBody>
											{filtered.map((grant) => {
												// No row dimming here, unlike the regions table: most grants are settled, so
												// fading them faded the whole table and washed out the status colours. The
												// badge carries the state instead.
												const badge = stateBadge(grant);
												return (
													<TableRow key={grant.id}>
														<TableCell className="w-0">
															{
																/* The button's own height sets the row's, so the space is reserved whether or
															    not this row has one — otherwise a settled grant's row is 14px shorter than
															    an editable one, and a mixed list comes out ragged.
															    Only an ACTIVE grant is editable: central-manager answers 409 for a settled
															    one, since its terms are history rather than knobs. */
															}
															<div className="flex h-9 items-center">
																{canWriteGrants && grant.status === 'ACTIVE' && (
																	<Button
																		variant="ghost"
																		size="icon"
																		aria-label={`Edit ${grant.id}`}
																		onClick={() => setEditing(grant)}
																	>
																		<PencilIcon />
																	</Button>
																)}
															</div>
														</TableCell>
														<TableCell className="font-mono font-medium">{grant.id}</TableCell>
														<TableCell>
															{
																/* Fixed width so the column reads as one edge: the variants' labels differ in
															    length, and w-fit badges left it ragged. */
															}
															<Badge variant={badge.variant}>{badge.label}</Badge>
														</TableCell>
														<TableCell className="max-w-44 text-muted-foreground">
															{grant.reason
																? (
																	<Tooltip>
																		{
																			/* The cell truncates, so the tooltip is the only way to read a long
																		    reason — the native title attribute was too slow to discover. */
																		}
																		<TooltipTrigger asChild>
																			<span className="block truncate">{grant.reason}</span>
																		</TooltipTrigger>
																		<TooltipContent className="max-w-96">{grant.reason}</TooltipContent>
																	</Tooltip>
																)
																: '—'}
														</TableCell>
														<TableCell className="max-w-48 truncate">
															<Link
																className="underline underline-offset-2 hover:no-underline"
																to={`/${grant.organizationId}`}
																title={formatOrgLabel(grant.organizationId, orgNameById.get(grant.organizationId))}
															>
																{orgNameById.get(grant.organizationId) ?? grant.organizationId}
															</Link>
														</TableCell>
														<TableCell>
															{grant.clusterId
																? (
																	<Link
																		className="font-mono underline underline-offset-2 hover:no-underline"
																		to={`/${grant.organizationId}/${grant.clusterId}`}
																	>
																		{grant.clusterId}
																	</Link>
																)
																: <Badge variant="secondary" className="text-[10px]">Unbound</Badge>}
														</TableCell>
														<TableCell>
															{grant.source}
															{grant.cadence === 'calendar' && (
																<span
																	className="text-xs text-muted-foreground"
																	title="Bills on the 1st of the month from its next renewal; until then Renews shows the anniversary"
																>
																	{' '}· calendar
																</span>
															)}
														</TableCell>
														<TableCell className="whitespace-nowrap">{nextDue(grant)}</TableCell>
														<TableCell className="whitespace-nowrap">{fmtDate(grant.nextCycleAt)}</TableCell>
														<TableCell className="whitespace-nowrap">{fmtDate(grant.endsAt)}</TableCell>
													</TableRow>
												);
											})}
										</TableBody>
									</PricingTable>
								)}
						</>
					)}
			</div>

			<div className="mt-8">
				<ExpiryPolicyPanel />
			</div>

			<GrantFormModal
				open={!!editing}
				onOpenChange={(next) => !next && setEditing(null)}
				grant={editing}
				canBill={canBill}
				onReplaceWithComp={(grant, reason) => {
					setEditing(null);
					setReplacing({ grant, reason });
				}}
			/>
			<CreateGrantModal open={creating} onOpenChange={setCreating} onCreated={setCreated} />
			<CreateGrantModal
				open={!!replacing}
				onOpenChange={(next) => !next && setReplacing(null)}
				onCreated={setCreated}
				replacing={replacing}
			/>
			<GrantCreatedModal grants={created} onOpenChange={(next) => !next && setCreated(null)} />
		</div>
	);
}
