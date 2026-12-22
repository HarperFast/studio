import { ConfirmDeletionModal } from '@/components/ConfirmDeletionModal';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import {
	getOrganizationQueryOptions,
	isValidOrganizationId,
} from '@/features/organization/queries/getOrganizationQuery';
import {
	clustersBlockingDelete,
	TERMINATE_CLUSTERS_FIRST,
	UNTIL_CLUSTERS_TERMINATED,
} from '@/features/organizations/lib/organizationDeleteBlockers';
import { capitalizeWords } from '@/lib/string/capitalizeWords';
import { buildAbsoluteLinkToPage } from '@/lib/urls/buildAbsoluteLinkToPage';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Loader2, TriangleAlert } from 'lucide-react';
import { useState } from 'react';

/**
 * Confirms an organization delete, refusing it while the organization has clusters central manager would refuse it
 * over. Render it only while open: the clusters it checks must be read after it opened, not served from the cache.
 */
export function DeleteOrganizationModal({ organizationId, organizationName, onClose, onConfirm, pending }: {
	organizationId: string;
	organizationName?: string;
	onClose: () => void;
	onConfirm: () => void;
	pending: boolean;
}) {
	const [openedAt] = useState(Date.now);
	// Paused while the delete runs: a poll landing after it would read a deleted organization.
	const { data, dataUpdatedAt, errorUpdatedAt } = useQuery({
		...getOrganizationQueryOptions(organizationId),
		enabled: !pending && isValidOrganizationId(organizationId),
	});
	const checked = !!data && dataUpdatedAt >= openedAt;
	// A failed read doesn't hold the delete: central manager still refuses it, and its refusal says why.
	const readFailed = !checked && errorUpdatedAt >= openedAt;
	const blockers = checked ? clustersBlockingDelete(data.clusters) : [];

	const confirmBlockedBy = !checked && !readFailed
		? (
			<p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
				<Loader2 className="size-4 motion-safe:animate-spin" aria-hidden="true" />
				Checking this organization's clusters…
			</p>
		)
		: blockers.length > 0
		? (
			<Alert variant="warning" role="status">
				<TriangleAlert aria-hidden="true" />
				<AlertTitle>{TERMINATE_CLUSTERS_FIRST}</AlertTitle>
				<AlertDescription>
					<p>{UNTIL_CLUSTERS_TERMINATED} These haven't:</p>
					<ul className="max-h-48 w-full list-disc overflow-y-auto pl-5">
						{blockers.map((cluster) => (
							<li key={cluster.id}>
								<span className="font-medium">{cluster.name || cluster.id}</span>
								{' · '}
								{cluster.status ? capitalizeWords(cluster.status) : 'Status unknown'}
							</li>
						))}
					</ul>
					<Link to={buildAbsoluteLinkToPage({ organizationId })} className="font-medium underline">
						Go to this organization's clusters
					</Link>
				</AlertDescription>
			</Alert>
		)
		: undefined;

	return (
		<ConfirmDeletionModal
			typeOfThingBeingDeleted="organization"
			nameOfThingBeingDeleted={organizationName}
			isModalOpen
			setIsModalOpen={(open) => {
				if (!open) { onClose(); }
			}}
			deletionConfirmed={onConfirm}
			deletionPending={pending}
			confirmBlockedBy={confirmBlockedBy}
		/>
	);
}
