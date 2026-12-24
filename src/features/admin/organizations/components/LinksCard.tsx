import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from '@/components/ui/alertDialog';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/buttonVariants';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { AdminLoadError } from '@/features/admin/components/AdminLoadError';
import { OrganizationPicker } from '@/features/admin/grants/components/OrganizationPicker';
import {
	OrganizationLink,
	organizationLinksQueryOptions,
	useLinkOrganizationMutation,
	useUnlinkOrganizationMutation,
} from '@/features/admin/organizations/organizationsAdminApi';
import { ClusterRef, IdLine, useFreshOrganizationNames } from '@/features/admin/upgrades/components/EntityRefs';
import { LIST_PAGE_SIZE, Pager, usePaged } from '@/features/admin/upgrades/components/Pager';
import {
	ACTIONS_HEADER,
	RefreshFailedNotice,
	refusedOutright,
	ReportColumn,
	ReportTable,
} from '@/features/admin/upgrades/components/ReportSection';
import { NamedCluster, NamedOrganization } from '@/features/admin/upgrades/entityNames';
import { sessionChangedSince, withSession } from '@/features/admin/upgrades/staffWrite';
import { formatUtc } from '@/features/admin/upgrades/upgradeFormat';
import { describeError } from '@/react-query/queryClient';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useEffect, useId, useState } from 'react';
import { toast } from 'sonner';

export function LinksCard({ organizationId, organizationName, canLink }: {
	organizationId: string;
	organizationName: string | null;
	canLink: boolean;
}) {
	const query = useQuery(organizationLinksQueryOptions(organizationId));
	const { data: links, isLoading, isError, error } = query;
	const [linking, setLinking] = useState(false);
	const [unlinking, setUnlinking] = useState<OrganizationLink | null>(null);
	const headingId = useId();
	const refused = isError && refusedOutright(error);
	// A refused account's dialog is closed for good, not hidden until the refusal clears.
	useEffect(() => {
		if (refused || !canLink) {
			setLinking(false);
			setUnlinking(null);
		}
	}, [refused, canLink]);
	const sorted = [...(links ?? [])].sort((a, b) =>
		(a.organizationName ?? '\uffff').localeCompare(b.organizationName ?? '\uffff') || a.id.localeCompare(b.id)
	);
	const paged = usePaged(sorted, LIST_PAGE_SIZE);
	const columns: ReportColumn<OrganizationLink>[] = [
		{
			header: 'Organization',
			cell: (link) =>
				link.organizationName == null
					? (
						<span className="block">
							<span className="block text-muted-foreground italic">Deleted organization</span>
							<IdLine id={link.organizationId} />
						</span>
					)
					: (
						<span className="block">
							<Link
								to="/admin/organizations/$organizationId"
								params={{ organizationId: link.organizationId }}
								className="text-primary hover:underline dark:text-white"
							>
								{link.organizationName}
							</Link>
							<IdLine id={link.organizationId} />
						</span>
					),
		},
		{ header: 'Linked', cell: (link) => formatUtc(link.createdAt) },
		...(canLink
			? [{
				header: ACTIONS_HEADER,
				align: 'end' as const,
				cell: (link: OrganizationLink) => (
					<Button
						variant="destructiveGhost"
						size="sm"
						aria-label={`Unlink ${link.organizationName ?? link.organizationId}`}
						onClick={() => setUnlinking(link)}
					>
						Unlink
					</Button>
				),
			}]
			: []),
	];

	return (
		<Card>
			<CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
				<div className="space-y-1.5">
					<CardTitle id={headingId}>Linked organizations</CardTitle>
					<CardDescription>
						A cluster in a linked organization can be the stage of one of this organization's clusters, or the other way
						round. Only staff link organizations. Sorted by name.
					</CardDescription>
				</div>
				{canLink && !refused && (
					<Button
						variant="outline"
						className="shrink-0 self-start"
						onClick={() => setLinking(true)}
					>
						Link an organization
					</Button>
				)}
			</CardHeader>
			<CardContent className="space-y-2">
				{isLoading
					? <Skeleton className="h-16 w-full" />
					: isError && (!links || refusedOutright(error))
					? <AdminLoadError what="the organization's links" error={error} permissions={['org:read']} query={query} />
					: links && (
						<>
							{isError && <RefreshFailedNotice what="the links" query={query} />}
							{links.length === 0
								? <p className="text-sm text-muted-foreground">Not linked to any organization.</p>
								: (
									<>
										<ReportTable
											labelledBy={headingId}
											rows={paged.visible}
											columns={columns}
											rowKey={(link) => link.id}
										/>
										<Pager label="Linked organizations" paged={paged} />
									</>
								)}
						</>
					)}
			</CardContent>
			{canLink && !refused && (
				<>
					{linking && (
						<LinkDialog
							organizationId={organizationId}
							linked={(links ?? []).map((link) => link.organizationId)}
							onClose={() => setLinking(false)}
						/>
					)}
					{unlinking && (
						<UnlinkDialog
							organizationId={organizationId}
							organizationName={organizationName}
							link={unlinking}
							onClose={() => setUnlinking(null)}
						/>
					)}
				</>
			)}
		</Card>
	);
}

function LinkDialog({ organizationId, linked, onClose }: {
	organizationId: string;
	linked: string[];
	onClose: () => void;
}) {
	const id = useId();
	const [otherId, setOtherId] = useState('');
	const mutation = useLinkOrganizationMutation();
	return (
		<Dialog open onOpenChange={(open) => !open && !mutation.isPending && onClose()}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Link an organization</DialogTitle>
					<DialogDescription>
						For a customer whose clusters are split across organizations: once linked, an admin of either can make one
						of its clusters the stage of a cluster in the other.
					</DialogDescription>
				</DialogHeader>
				<div className="flex flex-col gap-2">
					<Label htmlFor={id}>Organization</Label>
					<OrganizationPicker
						id={id}
						value={otherId}
						onChange={setOtherId}
						exclude={[organizationId, ...linked]}
					/>
				</div>
				{mutation.isError && (
					<p role="alert" className="text-sm text-destructive">{describeError(mutation.error).message}</p>
				)}
				<DialogFooter>
					<Button variant="ghostOutline" onClick={onClose} disabled={mutation.isPending}>Cancel</Button>
					<Button
						variant="submit"
						disabled={mutation.isPending || !otherId}
						onClick={() => mutation.mutate(withSession({ organizationId, otherId }), { onSuccess: onClose })}
					>
						{mutation.isPending ? 'Linking…' : 'Link'}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

interface StageLink {
	stage: { organizationId: string; cluster: NamedCluster };
	production: { organizationId: string; cluster: NamedCluster };
}

/** A stage link counts only while both clusters record it. */
function stageLinksBetween(a: NamedOrganization, b: NamedOrganization): StageLink[] | null {
	if (!a.clusters || !b.clusters) { return null; }
	const links: StageLink[] = [];
	for (const [stages, productions] of [[a, b], [b, a]] as const) {
		for (const cluster of stages.clusters?.values() ?? []) {
			const production = cluster.upgradeBeforeClusterId
				? productions.clusters?.get(cluster.upgradeBeforeClusterId)
				: undefined;
			if (production?.upgradeAfterClusterId === cluster.id) {
				links.push({
					stage: { organizationId: stages.id, cluster },
					production: { organizationId: productions.id, cluster: production },
				});
			}
		}
	}
	return links;
}

function UnlinkDialog({ organizationId, organizationName, link, onClose }: {
	organizationId: string;
	organizationName: string | null;
	link: OrganizationLink;
	onClose: () => void;
}) {
	const mutation = useUnlinkOrganizationMutation();
	const name = link.organizationName ?? link.organizationId;
	const thisName = organizationName ?? organizationId;
	const own = useFreshOrganizationNames(organizationId);
	const other = useFreshOrganizationNames(link.organizationId);
	const stageLinks = own.organization && other.organization
		? stageLinksBetween(own.organization, other.organization)
		: null;
	const reading = own.isFetching || other.isFetching;
	const failed = own.isError || other.isError;
	const gone = !reading && !failed && (own.organization === null || other.organization === null);
	const unread = !reading && !gone && (stageLinks === null || failed);
	return (
		<AlertDialog open onOpenChange={(open) => !open && !mutation.isPending && onClose()}>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Unlink {name} from {thisName}?</AlertDialogTitle>
					<AlertDialogDescription asChild>
						<div className="max-h-[50vh] space-y-2 overflow-y-auto">
							<p>
								Neither organization can then make one of its clusters the stage of a cluster in the other. Every stage
								link between their clusters is cleared with it.
							</p>
							{reading
								? <p>Reading the stage links between them…</p>
								: gone
								? (
									<p>
										One of them no longer exists, so its stage links cannot be read; Central Manager clears every one.
									</p>
								)
								: unread && <p>Couldn't read the stage links between them; Central Manager clears every one.</p>}
							{stageLinks === null
								? null
								: stageLinks.length === 0
								? <p>No stage link joined their clusters as last read.</p>
								: (
									<>
										<p>
											Stage links between them as last read ({stageLinks.length}); Central Manager clears every one,
											including any added since:
										</p>
										<ul className="space-y-2 text-foreground" aria-label="Stage links cleared">
											{stageLinks.map(({ stage, production }) => (
												<li key={`${stage.cluster.id}>${production.cluster.id}`} className="flex flex-wrap gap-x-2">
													<ClusterRef organizationId={stage.organizationId} clusterId={stage.cluster.id} />
													<span aria-hidden>→</span>
													<span className="sr-only">is the stage of</span>
													<ClusterRef organizationId={production.organizationId} clusterId={production.cluster.id} />
												</li>
											))}
										</ul>
									</>
								)}
						</div>
					</AlertDialogDescription>
				</AlertDialogHeader>
				{mutation.isError && (
					<p role="alert" className="text-sm text-destructive">{describeError(mutation.error).message}</p>
				)}
				<AlertDialogFooter>
					<AlertDialogCancel disabled={mutation.isPending}>Cancel</AlertDialogCancel>
					<AlertDialogAction
						className={buttonVariants({ variant: 'destructive' })}
						// Confirmed only once the preview says what it clears, or that it could not be read.
						disabled={mutation.isPending || reading}
						onClick={(event) => {
							event.preventDefault();
							mutation.mutate(withSession({ id: link.id }), {
								onSuccess: ({ stageLinksCleared }, { session }) => {
									if (sessionChangedSince(session)) { return; }
									toast.success(`Unlinked ${name}`, {
										description: `${stageLinksCleared} stage link${stageLinksCleared === 1 ? '' : 's'} cleared.`,
									});
									onClose();
								},
							});
						}}
					>
						{mutation.isPending ? 'Unlinking…' : 'Unlink'}
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
