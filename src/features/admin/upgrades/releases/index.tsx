import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { AdminLoadError } from '@/features/admin/components/AdminLoadError';
import {
	NotServedNotice,
	RefreshFailedNotice,
	refusedOutright,
} from '@/features/admin/upgrades/components/ReportSection';
import {
	AddReleaseDialog,
	EditReleaseDialog,
	PauseReleaseDialog,
	RollbackSafetyDialog,
	UnpauseReleaseDialog,
} from '@/features/admin/upgrades/releases/ReleaseDialogs';
import { HarperRelease, releasesQueryOptions } from '@/features/admin/upgrades/releases/releasesApi';
import { formatUtc } from '@/features/admin/upgrades/upgradeFormat';
import { useStaffPermission } from '@/hooks/useAuth';
import { useQuery } from '@tanstack/react-query';
import { PlusIcon } from 'lucide-react';
import { useEffect, useState } from 'react';

type Editing =
	| { kind: 'add' }
	| { kind: 'edit' | 'rollback' | 'pause' | 'unpause'; release: HarperRelease }
	| null;

const safety = (value?: boolean | null) => (value === true ? 'safe' : value === false ? 'unsafe' : 'unknown');

export function ReleasesAdminPage() {
	const { data: releases, isLoading, isError, error } = useQuery(releasesQueryOptions());
	const canManage = useStaffPermission('upgradePolicy:manage');
	const canRun = useStaffPermission('upgrade:run');
	const [editing, setEditing] = useState<Editing>(null);
	const refused = isError && refusedOutright(error);
	const editable = canManage && !refused && releases != null;
	useEffect(() => {
		if (!editable) { setEditing(null); }
	}, [editable]);
	const close = () => setEditing(null);

	return (
		<div className="max-w-6xl space-y-6">
			<div className="flex items-start justify-between gap-4">
				<div>
					<h1 className="text-2xl font-light">Releases</h1>
					<p className="mt-2 text-sm text-muted-foreground">
						The Harper builds Central Manager knows: what upgrade cycles deliver, the default for new clusters, the
						labels customers see, and which are paused.
					</p>
				</div>
				{editable && (
					<Button variant="submit" className="shrink-0" onClick={() => setEditing({ kind: 'add' })}>
						<PlusIcon />
						Add release
					</Button>
				)}
			</div>
			{isLoading
				? <Skeleton className="h-40 w-full" />
				: isError && (!releases || refused)
				? <AdminLoadError what="the releases" error={error} permissions={['upgrade:read']} />
				: releases === null
				? <NotServedNotice what="the release table" />
				: releases && (
					<>
						{isError && <RefreshFailedNotice what="the releases" />}
						{releases.length === 0
							? <p className="text-sm text-muted-foreground">No release is recorded.</p>
							: (
								<div className="rounded-md bg-card dark:bg-black-dark">
									<Table>
										<TableHeader>
											<TableRow>
												<TableHead>Version</TableHead>
												<TableHead>Labels</TableHead>
												<TableHead>Delivered by cycles</TableHead>
												<TableHead>Released</TableHead>
												<TableHead>Rollback</TableHead>
												<TableHead>Status</TableHead>
												{editable && <TableHead />}
											</TableRow>
										</TableHeader>
										<TableBody>
											{releases.map((release) => (
												<TableRow key={release.id} aria-label={release.id}>
													<TableCell className="align-top font-mono">{release.id}</TableCell>
													<TableCell className="align-top">
														<span className="flex flex-wrap gap-1">
															{(release.names ?? []).map((name) => (
																<Badge key={name} variant={name === 'stable' ? 'success' : 'outline'}>{name}</Badge>
															))}
															{release.latest && <Badge variant="secondary">latest</Badge>}
															{release.minimum && <Badge variant="secondary">minimum</Badge>}
														</span>
													</TableCell>
													<TableCell className="align-top">{release.recommended ? 'Yes' : 'No'}</TableCell>
													<TableCell className="align-top">{formatUtc(release.releasedAt)}</TableCell>
													<TableCell className="align-top text-sm">
														<span className="block">Within minor: {safety(release.rollback?.withinMinor)}</span>
														<span className="block">
															To previous minor: {safety(release.rollback?.toPreviousMinor)}
														</span>
														{release.rollback?.notes && (
															<span className="block text-muted-foreground">{release.rollback.notes}</span>
														)}
													</TableCell>
													<TableCell className="align-top">
														{release.pausedAt
															? (
																<span className="text-sm">
																	<Badge variant="destructive">paused</Badge>
																	<span className="block">{release.pauseReason}</span>
																	<span className="block text-muted-foreground">
																		{formatUtc(release.pausedAt)}
																		{release.pausedBy ? ` by ${release.pausedBy}` : ''}
																	</span>
																</span>
															)
															: 'Active'}
													</TableCell>
													{editable && (
														<TableCell className="align-top">
															<div className="flex flex-col items-end gap-1">
																<Button
																	variant="ghost"
																	size="sm"
																	onClick={() => setEditing({ kind: 'edit', release })}
																>
																	Labels and flags
																</Button>
																<Button
																	variant="ghost"
																	size="sm"
																	onClick={() => setEditing({ kind: 'rollback', release })}
																>
																	Rollback safety
																</Button>
																{release.pausedAt
																	? (
																		<Button
																			variant="ghost"
																			size="sm"
																			onClick={() => setEditing({ kind: 'unpause', release })}
																		>
																			Unpause
																		</Button>
																	)
																	: (
																		<Button
																			variant="destructiveGhost"
																			size="sm"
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
									</Table>
								</div>
							)}
					</>
				)}
			{editable && editing?.kind === 'add' && <AddReleaseDialog onClose={close} />}
			{editable && editing?.kind === 'edit' && <EditReleaseDialog release={editing.release} onClose={close} />}
			{editable && editing?.kind === 'rollback' && <RollbackSafetyDialog release={editing.release} onClose={close} />}
			{editable && editing?.kind === 'pause' && (
				<PauseReleaseDialog release={editing.release} canRollBackStages={canRun} onClose={close} />
			)}
			{editable && editing?.kind === 'unpause' && <UnpauseReleaseDialog release={editing.release} onClose={close} />}
		</div>
	);
}
