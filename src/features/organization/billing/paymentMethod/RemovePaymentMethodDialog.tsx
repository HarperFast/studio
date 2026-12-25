import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import {
	AlertDialog,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from '@/components/ui/alertDialog';
import { Button } from '@/components/ui/button';
import { isUnknownWriteOutcome, OUTCOME_UNKNOWN_TITLE } from '@/integrations/api/unansweredWrite';
import { useRemoveStripeFromOrganization } from '@/integrations/stripe/removeStripeFromOrganization';
import { describeError } from '@/react-query/queryClient';
import { Link } from '@tanstack/react-router';
import { TriangleAlertIcon } from 'lucide-react';
import { useEffect, useRef } from 'react';

interface RemovePaymentMethodDialogProps {
	readonly card: string;
	/** A contract bills the organization's clusters, so the card only matters for one moved onto paid terms. */
	readonly contracted: boolean;
	/** The card is gone or replaced: someone else did it, or a removal that got no answer worked. */
	readonly isCardChanged: boolean;
	readonly onCardChanged: () => void;
	readonly onClose: () => void;
	readonly onRemoved: (removal: { removalPending: boolean }) => void;
	readonly organizationId: string;
}

export function RemovePaymentMethodDialog({
	card,
	contracted,
	isCardChanged,
	onCardChanged,
	onClose,
	onRemoved,
	organizationId,
}: RemovePaymentMethodDialogProps) {
	const { mutate: remove, isPending, error } = useRemoveStripeFromOrganization(organizationId);
	// isPending lags a second click by a render, and a second DELETE would detach the first's callbacks.
	const isSent = useRef(false);

	const onConfirm = () => {
		if (isSent.current) { return; }
		isSent.current = true;
		remove(undefined, {
			onError: () => {
				isSent.current = false;
			},
			onSuccess: onRemoved,
		});
	};

	// Confirming now would remove a card this dialog doesn't name.
	const isOutdated = isCardChanged && !isPending;
	useEffect(() => {
		if (isOutdated) { onCardChanged(); }
	}, [isOutdated, onCardChanged]);

	return (
		<AlertDialog open onOpenChange={(open) => !open && !isSent.current && onClose()}>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Remove this payment method?</AlertDialogTitle>
					<AlertDialogDescription>
						{card} will be deleted from this organization. To use it again, you'll need to enter it again.
					</AlertDialogDescription>
				</AlertDialogHeader>
				<ul className="list-disc space-y-1.5 pl-5 text-sm">
					<li>
						{contracted
							? "Your account team can't move a cluster onto paid terms until you add another card."
							: "You'll need to add another card before you can pay for a cluster."}
					</li>
					<li>
						This organization's past invoices will stop showing in Studio, even after you add another card. Copy what
						you need from {/* Leaving the page now would lose the answer. */}
						{isPending
							? 'Invoices'
							: (
								<Link to="/$organizationId/billing/invoices" params={{ organizationId }} className="underline">
									Invoices
								</Link>
							)} first.
					</li>
					<li>If something is still being billed, the card stays, and you'll see what to finish first.</li>
				</ul>
				{error && (
					<Alert variant="destructive">
						<TriangleAlertIcon />
						<AlertTitle className="line-clamp-none">
							{isUnknownWriteOutcome(error) ? OUTCOME_UNKNOWN_TITLE : "The payment method wasn't removed"}
						</AlertTitle>
						<AlertDescription>{describeError(error).message}</AlertDescription>
					</Alert>
				)}
				<AlertDialogFooter>
					<AlertDialogCancel disabled={isPending}>Cancel</AlertDialogCancel>
					<Button type="button" variant="destructive" disabled={isPending} onClick={onConfirm}>
						{isPending ? 'Removing…' : 'Remove payment method'}
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
