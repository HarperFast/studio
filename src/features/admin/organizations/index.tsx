import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { columnClass, ReadableTable } from '@/components/ui/readableTable';
import { Skeleton } from '@/components/ui/skeleton';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { AdminLoadError } from '@/features/admin/components/AdminLoadError';
import {
	NotServedNotice,
	RefreshFailedNotice,
	refusedOutright,
} from '@/features/admin/upgrades/components/ReportSection';
import { upgradeSettingsQueryOptions } from '@/features/admin/upgrades/upgradesAdminApi';
import { getAllOrganizationsQueryOptions } from '@/features/organizations/queries/getAllOrganizations';
import { useDebounce } from '@/hooks/useDebounce';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useId, useState } from 'react';

const trackOf = (organization: object) =>
	('upgradeTrack' in organization && typeof organization.upgradeTrack === 'string' && organization.upgradeTrack)
	|| 'standard';

export function OrganizationsAdminIndex() {
	const [term, setTerm] = useState('');
	const search = useDebounce(term.trim(), 300);
	const [page, setPage] = useState({ search: '', index: 0 });
	const pageIndex = page.search === search ? page.index : 0;
	const settings = useQuery(upgradeSettingsQueryOptions());
	const query = useQuery({
		...getAllOrganizationsQueryOptions(pageIndex, search),
		enabled: settings.data != null,
	});
	const { data, isLoading, isError, error, isPlaceholderData } = query;
	const headingId = useId();

	if (settings.data === null) {
		return (
			<div className="max-w-5xl space-y-6">
				<h1 className="text-2xl font-light">Organizations</h1>
				<NotServedNotice what="automatic upgrades" />
			</div>
		);
	}

	return (
		<div className="max-w-5xl space-y-6">
			<div>
				<h1 id={headingId} className="text-2xl font-light">Organizations</h1>
				<p className="mt-2 text-sm text-muted-foreground">
					Automatic-upgrade policy per organization: open one for its track, slot, off-hours option and linked
					organizations. 12 per page, in name order, or best match first while searching.
				</p>
			</div>
			<div className="flex max-w-md flex-col gap-1">
				<Input
					aria-label="Search organizations"
					aria-describedby={`${headingId}-search-help`}
					placeholder="Name, subdomain or id"
					value={term}
					onChange={(event) => setTerm(event.target.value)}
				/>
				<p id={`${headingId}-search-help`} className="text-xs text-muted-foreground">
					Search by name or subdomain, or paste an organization or cluster id.
				</p>
			</div>
			{isLoading || settings.isLoading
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
				: isError && !data
				? <AdminLoadError what="organizations" error={error} permissions={['org:read']} query={query} />
				: data && (
					<>
						{isError && <RefreshFailedNotice what="organizations" query={query} />}
						{data.organizations.length === 0
							? <p className="text-sm text-muted-foreground">No organization matches.</p>
							: (
								<div className={isPlaceholderData ? 'opacity-60' : undefined} aria-busy={isPlaceholderData}>
									{isPlaceholderData && (
										<p role="status" className="mb-2 text-sm text-muted-foreground">Loading the next page…</p>
									)}
									<ReadableTable aria-labelledby={headingId}>
										<TableHeader>
											<TableRow>
												<TableHead>Organization</TableHead>
												<TableHead>Type</TableHead>
												<TableHead>Upgrade track</TableHead>
											</TableRow>
										</TableHeader>
										<TableBody>
											{data.organizations.map((organization) => (
												<TableRow key={organization.id}>
													<TableCell className={columnClass({})}>
														<Link
															to="/admin/organizations/$organizationId"
															params={{ organizationId: organization.id }}
															className="text-primary hover:underline dark:text-white"
														>
															{organization.name || organization.id}
														</Link>
														<span className="block font-mono text-xs text-muted-foreground">{organization.id}</span>
													</TableCell>
													<TableCell className={columnClass({})}>{organization.type ?? '—'}</TableCell>
													<TableCell className={columnClass({})}>{trackOf(organization)}</TableCell>
												</TableRow>
											))}
										</TableBody>
									</ReadableTable>
								</div>
							)}
						<div className="flex items-center gap-2">
							<span className="text-sm text-muted-foreground">Page {pageIndex + 1}</span>
							<Button
								variant="outline"
								size="sm"
								disabled={pageIndex === 0}
								onClick={() => setPage({ search, index: pageIndex - 1 })}
							>
								Previous
							</Button>
							<Button
								variant="outline"
								size="sm"
								disabled={!data.hasNextPage || isPlaceholderData}
								onClick={() => setPage({ search, index: pageIndex + 1 })}
							>
								Next
							</Button>
						</div>
					</>
				)}
		</div>
	);
}
