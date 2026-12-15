import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { columnClass, ReadableTable, WrappedText } from '@/components/ui/readableTable';
import { Skeleton } from '@/components/ui/skeleton';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { AdminLoadError } from '@/features/admin/components/AdminLoadError';
import { StaffRef } from '@/features/admin/upgrades/components/EntityRefs';
import { LIST_PAGE_SIZE, Pager, usePaged } from '@/features/admin/upgrades/components/Pager';
import {
	ACTIONS_HEADER,
	NotServedNotice,
	RefreshFailedNotice,
	refusedOutright,
} from '@/features/admin/upgrades/components/ReportSection';
import { ViewFilter } from '@/features/admin/upgrades/components/ViewFilter';
import {
	AddReleaseDialog,
	EditReleaseDialog,
	PauseReleaseDialog,
	RollbackSafetyDialog,
	UnpauseReleaseDialog,
} from '@/features/admin/upgrades/releases/ReleaseDialogs';
import { HarperRelease, releasesQueryOptions } from '@/features/admin/upgrades/releases/releasesApi';
import { ReleaseView } from '@/features/admin/upgrades/searchParams';
import { formatUtc } from '@/features/admin/upgrades/upgradeFormat';
import { useStaffPermission } from '@/hooks/useAuth';
import { useQuery } from '@tanstack/react-query';
import { useSearch } from '@tanstack/react-router';
import { PlusIcon } from 'lucide-react';
import { useEffect, useId, useState } from 'react';

type Editing =
	| { kind: 'add' }
	| { kind: 'edit' | 'rollback' | 'pause' | 'unpause'; release: HarperRelease }
	| null;

const safety = (value?: boolean | null) => (value === true ? 'safe' : value === false ? 'unsafe' : 'unknown');

/** Whether cycles deliver it, which is the recommendation flag, read with the pause that overrides it. */
function Recommendation({ release }: { release: HarperRelease }) {
	if (!release.recommended) { return <span className="text-muted-foreground">Not recommended</span>; }
	return release.pausedAt
		? <Badge variant="outline" title="Recommended, but no cycle pins it while it is paused">Recommended, paused</Badge>
		: <Badge variant="success">Recommended</Badge>;
}

const matches = (release: HarperRelease, term: string) =>
	!term || release.id.includes(term) || (release.names ?? []).some((name) => name.toLowerCase().includes(term));

export function ReleasesAdminPage() {
	const query = useQuery(releasesQueryOptions());
	const { data: releases, isLoading, isError, error } = query;
	const { state } = useSearch({ strict: false }) as { state?: ReleaseView };
	const canManage = useStaffPermission('upgradePolicy:manage');
	const canRun = useStaffPermission('upgrade:run');
	const [editing, setEditing] = useState<Editing>(null);
	const [view, setView] = useState<ReleaseView>(state ?? 'all');
	const [linked, setLinked] = useState(state);
	if (linked !== state) {
		setLinked(state);
		setView(state ?? 'all');
	}
	const [term, setTerm] = useState('');
	const headingId = useId();
	const refused = isError && refusedOutright(error);
	const editable = canManage && !refused && releases != null;
	useEffect(() => {
		if (!editable) { setEditing(null); }
	}, [editable]);
	const close = () => setEditing(null);
	const search = term.trim().toLowerCase();
	const shown = (releases ?? []).filter((release) =>
		(view === 'all' || (view === 'paused' ? !!release.pausedAt : release.recommended && !release.pausedAt))
		&& matches(release, search)
	);
	const paged = usePaged(shown, LIST_PAGE_SIZE, `${view}:${search}`);

	return (
		<div className="max-w-6xl space-y-6">
			<div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
				<div>
					<h1 id={headingId} className="text-2xl font-light">Releases</h1>
					<p className="mt-2 text-sm text-muted-foreground">
						The Harper builds Central Manager knows, newest first. Automatic upgrade cycles deliver only a recommended
						build that is not paused.
					</p>
				</div>
				{editable && (
					<Button
						variant="submit"
						className="shrink-0 self-start"
						onClick={() => setEditing({ kind: 'add' })}
					>
						<PlusIcon />
						Add release
					</Button>
				)}
			</div>
			{isLoading
				? <Skeleton className="h-40 w-full" />
				: isError && (!releases || refused)
				? <AdminLoadError what="the releases" error={error} permissions={['upgrade:read']} query={query} />
				: releases === null
				? <NotServedNotice what="the release table" />
				: releases && (
					<>
						{isError && <RefreshFailedNotice what="the releases" query={query} />}
						<dl className="grid gap-x-6 gap-y-1 text-sm text-muted-foreground md:grid-cols-2">
							<div>
								<dt className="inline font-medium text-foreground">Latest:</dt>{' '}
								<dd className="inline">the newest stable build of its major.</dd>
							</div>
							<div>
								<dt className="inline font-medium text-foreground">Minimum:</dt>{' '}
								<dd className="inline">the oldest build of its major a cluster may be created with or updated to.</dd>
							</div>
							<div>
								<dt className="inline font-medium text-foreground">stable label:</dt>{' '}
								<dd className="inline">the default for new clusters.</dd>
							</div>
							<div>
								<dt className="inline font-medium text-foreground">Other labels:</dt>{' '}
								<dd className="inline">the names customers see a build under; each names one build.</dd>
							</div>
						</dl>
						<div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
							<ViewFilter<ReleaseView>
								label="Releases to show"
								value={view}
								onChange={setView}
								options={[['all', 'All'], ['recommended', 'Recommended'], ['paused', 'Paused']]}
							/>
							<Input
								aria-label="Find a release by version or label"
								placeholder="Version or label"
								className="sm:max-w-56"
								value={term}
								onChange={(event) => setTerm(event.target.value)}
							/>
						</div>
						{shown.length === 0
							? (
								<p className="text-sm text-muted-foreground">
									{releases.length === 0
										? 'No release is recorded.'
										: view === 'paused' && !search
										? 'No build is paused.'
										: 'No release matches.'}
								</p>
							)
							: (
								<>
									<ReadableTable aria-labelledby={headingId}>
										<TableHeader>
											<TableRow>
												<TableHead>Version</TableHead>
												<TableHead className="max-w-36 whitespace-normal">Recommended for automatic upgrades</TableHead>
												<TableHead>Labels</TableHead>
												<TableHead>Released</TableHead>
												<TableHead>Rollback</TableHead>
												<TableHead>Status</TableHead>
												{editable && (
													<TableHead>
														<span className="sr-only">{ACTIONS_HEADER}</span>
													</TableHead>
												)}
											</TableRow>
										</TableHeader>
										<TableBody>
											{paged.visible.map((release) => (
												<TableRow key={release.id} aria-label={release.id}>
													<TableCell className={columnClass({})}>
														<span className="font-mono">{release.id}</span>
													</TableCell>
													<TableCell className={columnClass({})}>
														<Recommendation release={release} />
													</TableCell>
													<TableCell className={columnClass({})}>
														<span className="flex max-w-64 flex-wrap gap-1">
															{(release.names ?? []).map((name) => (
																<Badge
																	key={name}
																	variant={name === 'stable' ? 'success' : 'outline'}
																	title={name === 'stable' ? 'The default for new clusters' : undefined}
																>
																	{name}
																</Badge>
															))}
															{release.latest && <Badge variant="secondary">latest</Badge>}
															{release.minimum && <Badge variant="secondary">minimum</Badge>}
														</span>
													</TableCell>
													<TableCell className={columnClass({})}>{formatUtc(release.releasedAt)}</TableCell>
													<TableCell className={columnClass({ wrap: 'words' })}>
														<WrappedText>
															<span className="block">Within its minor: {safety(release.rollback?.withinMinor)}</span>
															<span className="block">
																To the previous minor: {safety(release.rollback?.toPreviousMinor)}
															</span>
															{release.rollback?.notes && (
																<span className="block text-muted-foreground">{release.rollback.notes}</span>
															)}
														</WrappedText>
													</TableCell>
													<TableCell className={columnClass({ wrap: 'words' })}>
														{release.pausedAt
															? (
																<WrappedText>
																	<Badge variant="destructive">Paused</Badge>
																	<span className="block">{release.pauseReason}</span>
																	<span className="block text-muted-foreground">
																		<span className="whitespace-nowrap">{formatUtc(release.pausedAt)}</span>
																		{release.pausedBy && (
																			<>
																				{' by '}
																				<StaffRef userId={release.pausedBy} />
																			</>
																		)}
																	</span>
																</WrappedText>
															)
															: 'Active'}
													</TableCell>
													{editable && (
														<TableCell className={columnClass({ align: 'end' })}>
															<div className="flex flex-col items-end gap-1">
																<Button
																	variant="ghost"
																	size="sm"
																	aria-label={`Labels and flags of ${release.id}`}
																	onClick={() => setEditing({ kind: 'edit', release })}
																>
																	Labels and flags
																</Button>
																<Button
																	variant="ghost"
																	size="sm"
																	aria-label={`Rollback safety of ${release.id}`}
																	onClick={() => setEditing({ kind: 'rollback', release })}
																>
																	Rollback safety
																</Button>
																{release.pausedAt
																	? (
																		<Button
																			variant="ghost"
																			size="sm"
																			aria-label={`Unpause ${release.id}`}
																			onClick={() => setEditing({ kind: 'unpause', release })}
																		>
																			Unpause
																		</Button>
																	)
																	: (
																		<Button
																			variant="destructiveGhost"
																			size="sm"
																			aria-label={`Pause ${release.id}`}
																			onClick={() => setEditing({ kind: 'pause', release })}
																		>
																			Pause
																		</Button>
																	)}
															</div>
														</TableCell>
													)}
												</TableRow>
											))}
										</TableBody>
									</ReadableTable>
									<Pager label="Releases" paged={paged} />
								</>
							)}
					</>
				)}
			{editable && editing?.kind === 'add' && <AddReleaseDialog releases={releases ?? []} onClose={close} />}
			{editable && editing?.kind === 'edit' && (
				<EditReleaseDialog release={editing.release} releases={releases ?? []} onClose={close} />
			)}
			{editable && editing?.kind === 'rollback' && <RollbackSafetyDialog release={editing.release} onClose={close} />}
			{editable && editing?.kind === 'pause' && (
				<PauseReleaseDialog release={editing.release} canRollBackStages={canRun} onClose={close} />
			)}
			{editable && editing?.kind === 'unpause' && <UnpauseReleaseDialog release={editing.release} onClose={close} />}
		</div>
	);
}
