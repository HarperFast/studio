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
import {
	RefreshFailedNotice,
	refusedOutright,
	ReportSection,
} from '@/features/admin/upgrades/components/ReportSection';
import { sessionChangedSince, withSession } from '@/features/admin/upgrades/staffWrite';
import { formatUtc } from '@/features/admin/upgrades/upgradeFormat';
import { describeError } from '@/react-query/queryClient';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useEffect, useId, useState } from 'react';
import { toast } from 'sonner';

export function LinksCard({ organizationId, canLink }: { organizationId: string; canLink: boolean }) {
	const { data: links, isLoading, isError, error } = useQuery(organizationLinksQueryOptions(organizationId));
	const [linking, setLinking] = useState(false);
	const [unlinking, setUnlinking] = useState<OrganizationLink | null>(null);
	const refused = isError && refusedOutright(error);
	// A refused account's dialog is closed for good, not hidden until the refusal clears.
	useEffect(() => {
		if (refused || !canLink) {
			setLinking(false);
			setUnlinking(null);
		}
	}, [refused, canLink]);

	return (
		<Card>
			<CardHeader className="flex flex-row items-start justify-between gap-3">
				<div className="space-y-1.5">
					<CardTitle>Linked organizations</CardTitle>
					<CardDescription>
						A cluster in a linked organization can be the stage of one of this organization's clusters, or the other way
						round. Only staff link organizations.
					</CardDescription>
				</div>
				{canLink && !refused && (
					<Button variant="outline" onClick={() => setLinking(true)}>
						Link an organization
					</Button>
				)}
			</CardHeader>
			<CardContent>
				{isLoading
					? <Skeleton className="h-16 w-full" />
					: isError && (!links || refusedOutright(error))
					? <AdminLoadError what="the organization's links" error={error} permissions={['org:read']} />
					: links && (
						<>
							{isError && <RefreshFailedNotice what="the links" />}
							<ReportSection
								title="Links"
								rows={links}
								rowKey={(link) => link.id}
								empty="Not linked to any organization."
								columns={[
									{
										header: 'Organization',
										cell: (link) => (
											<Link
												to="/admin/organizations/$organizationId"
												params={{ organizationId: link.organizationId }}
												className="text-primary hover:underline dark:text-white"
											>
												{link.organizationName ?? `${link.organizationId} (deleted)`}
											</Link>
										),
									},
									{ header: 'Linked', cell: (link) => formatUtc(link.createdAt) },
									{
										header: '',
										cell: (link) =>
											canLink && (
												<Button variant="destructiveGhost" size="sm" onClick={() => setUnlinking(link)}>Unlink</Button>
											),
									},
								]}
							/>
						</>
					)}
			</CardContent>
			{canLink && !refused && (
				<>
					{linking && <LinkDialog organizationId={organizationId} onClose={() => setLinking(false)} />}
					{unlinking && <UnlinkDialog link={unlinking} onClose={() => setUnlinking(null)} />}
				</>
			)}
		</Card>
	);
}

function LinkDialog({ organizationId, onClose }: { organizationId: string; onClose: () => void }) {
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
					<OrganizationPicker id={id} value={otherId} onChange={setOtherId} />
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

function UnlinkDialog({ link, onClose }: { link: OrganizationLink; onClose: () => void }) {
	const mutation = useUnlinkOrganizationMutation();
	const name = link.organizationName ?? link.organizationId;
	return (
		<AlertDialog open onOpenChange={(open) => !open && !mutation.isPending && onClose()}>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Unlink {name}?</AlertDialogTitle>
					<AlertDialogDescription>
						Every stage link between a cluster of one organization and a cluster of the other is cleared with it.
					</AlertDialogDescription>
				</AlertDialogHeader>
				{mutation.isError && (
					<p role="alert" className="text-sm text-destructive">{describeError(mutation.error).message}</p>
				)}
				<AlertDialogFooter>
					<AlertDialogCancel disabled={mutation.isPending}>Cancel</AlertDialogCancel>
					<AlertDialogAction
						disabled={mutation.isPending}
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
