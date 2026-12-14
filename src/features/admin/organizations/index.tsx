import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { AdminLoadError } from '@/features/admin/components/AdminLoadError';
import { NotServedNotice, refusedOutright } from '@/features/admin/upgrades/components/ReportSection';
import { upgradeSettingsQueryOptions } from '@/features/admin/upgrades/upgradesAdminApi';
import { getAllOrganizationsQueryOptions } from '@/features/organizations/queries/getAllOrganizations';
import { useDebounce } from '@/hooks/useDebounce';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';

const trackOf = (organization: object) =>
	('upgradeTrack' in organization && typeof organization.upgradeTrack === 'string' && organization.upgradeTrack)
	|| 'standard';

export function OrganizationsAdminIndex() {
	const [term, setTerm] = useState('');
	const search = useDebounce(term.trim(), 300);
	const [page, setPage] = useState({ search: '', index: 0 });
	const pageIndex = page.search === search ? page.index : 0;
	const settings = useQuery(upgradeSettingsQueryOptions());
	const { data, isLoading, isError, error, isPlaceholderData } = useQuery({
		...getAllOrganizationsQueryOptions(pageIndex, search),
		enabled: settings.data != null,
	});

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
				<h1 className="text-2xl font-light">Organizations</h1>
				<p className="mt-2 text-sm text-muted-foreground">
					Each organization's upgrade track, slot and off-hours option, and the organizations it is linked to.
				</p>
			</div>
			<Input
				aria-label="Search organizations"
				placeholder="Search by name or subdomain, or paste an organization or cluster id"
				value={term}
				onChange={(event) => setTerm(event.target.value)}
				className="max-w-md"
			/>
			{isLoading || settings.isLoading
				? <Skeleton className="h-40 w-full" />
				: settings.isError && (!settings.data || refusedOutright(settings.error))
				? <AdminLoadError what="the upgrade settings" error={settings.error} permissions={['upgrade:read']} />
				: isError && !data
				? <AdminLoadError what="organizations" error={error} permissions={['org:read']} />
				: data && (
					<>
						{data.organizations.length === 0
							? <p className="text-sm text-muted-foreground">No organization matches.</p>
							: (
								<div className={isPlaceholderData ? 'opacity-60' : undefined}>
									<Table>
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
													<TableCell>
														<Link
															to="/admin/organizations/$organizationId"
															params={{ organizationId: organization.id }}
															className="text-primary hover:underline dark:text-white"
														>
															{organization.name || organization.id}
														</Link>
														<span className="block font-mono text-xs text-muted-foreground">{organization.id}</span>
													</TableCell>
													<TableCell>{organization.type ?? '—'}</TableCell>
													<TableCell>{trackOf(organization)}</TableCell>
												</TableRow>
											))}
										</TableBody>
									</Table>
								</div>
							)}
						<div className="flex items-center gap-2">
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
