import { PaymentMethodsDisplay } from '@/features/organization/billing/paymentMethod/PaymentMethodsDisplay';
import { RemovePaymentMethodDialog } from '@/features/organization/billing/paymentMethod/RemovePaymentMethodDialog';
import { getOrganizationQueryOptions } from '@/features/organization/queries/getOrganizationQuery';
import { useCanRemovePaymentMethod } from '@/hooks/usePermissions';
import { isUnrestrictedOrgType } from '@/integrations/api/orgType';
import { useQuery } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { useState } from 'react';

export function PaymentMethodPage() {
	const { organizationId } = useParams({ strict: false });
	return <OrganizationPaymentMethod key={organizationId} organizationId={organizationId} />;
}

function OrganizationPaymentMethod({ organizationId }: { readonly organizationId: string }) {
	const { data: organization } = useQuery(getOrganizationQueryOptions(organizationId));
	const canRemove = useCanRemovePaymentMethod(organizationId);
	// Kept here, not under the card: the organization is polled, and loses its card while the removal is still running.
	const [removing, setRemoving] = useState<{ card: string; stripeId: string | undefined }>();
	const [removed, setRemoved] = useState<{ stripeId: string | undefined; pending: boolean }>();
	if (removed && organization?.stripeId && organization.stripeId !== removed.stripeId) {
		setRemoved(undefined);
	}

	return (
		<>
			<PaymentMethodsDisplay
				removed={removed}
				onRemoveClicked={canRemove ? (card) => setRemoving({ card, stripeId: organization?.stripeId }) : undefined}
			/>
			{removing && (
				<RemovePaymentMethodDialog
					card={removing.card}
					contracted={isUnrestrictedOrgType(organization?.type)}
					isDetached={!!organization && organization.stripeId !== removing.stripeId}
					organizationId={organizationId}
					onClose={() => setRemoving(undefined)}
					onRemoved={({ removalPending }) => {
						setRemoved({ stripeId: removing.stripeId, pending: removalPending });
						setRemoving(undefined);
					}}
				/>
			)}
		</>
	);
}
