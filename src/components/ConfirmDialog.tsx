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
import { buttonVariants } from '@/components/ui/buttonVariants';
import type { ReactNode } from 'react';

/** Asks before a change whose effect the reader should see first: `children` says what it does. */
export function ConfirmDialog(
	{ open, onOpenChange, title, children, confirmLabel, destructive = false, onConfirm }: {
		open: boolean;
		onOpenChange: (open: boolean) => void;
		title: string;
		children: ReactNode;
		confirmLabel: string;
		destructive?: boolean;
		onConfirm: () => void;
	},
) {
	return (
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>{title}</AlertDialogTitle>
					<AlertDialogDescription asChild>
						<div className="space-y-2 break-words">{children}</div>
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel>Cancel</AlertDialogCancel>
					<AlertDialogAction
						className={destructive ? buttonVariants({ variant: 'destructive' }) : undefined}
						onClick={onConfirm}
					>
						{confirmLabel}
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
