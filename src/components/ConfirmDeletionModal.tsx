import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { ArrowLeft, OctagonAlert, Trash } from 'lucide-react';
import { ReactNode, useId, useState } from 'react';

type ConfirmDeletionModalProps = {
	typeOfThingBeingDeleted: string;
	nameOfThingBeingDeleted?: string;
	isModalOpen: boolean;
	hideDataLossWarning?: boolean;
	requireTypedName?: boolean;
	setIsModalOpen: (isOpen: boolean) => void;
	deletionConfirmed: () => void;
	deletionPending: boolean;
	trigger?: ReactNode;
	presentParticiple?: 'Deleting' | 'Terminating' | string;
	transitiveVerb?: 'Delete' | 'Terminate' | string;
	/** Shown in place of the warning and the name prompt; while it is set, the deletion can't be confirmed. */
	confirmBlockedBy?: ReactNode;
};

export function ConfirmDeletionModal(
	{ isModalOpen, setIsModalOpen, trigger, ...contentProps }: ConfirmDeletionModalProps,
) {
	return (
		<Dialog open={isModalOpen} onOpenChange={setIsModalOpen}>
			{trigger && (
				<DialogTrigger asChild>
					{trigger}
				</DialogTrigger>
			)}
			<DialogContent className="sm:max-w-[750px]">
				<ConfirmDeletionContent setIsModalOpen={setIsModalOpen} {...contentProps} />
			</DialogContent>
		</Dialog>
	);
}

// A text field can't hold a line break, and a tab can't be typed into one, so whitespace never decides the match.
function collapseWhitespace(name: string) {
	return name.replace(/\s+/g, ' ').trim();
}

// Callers keep the modal mounted and toggle it, so the typed name lives here, inside the dialog content that
// unmounts on close: reopening always starts from an empty field.
function ConfirmDeletionContent({
	typeOfThingBeingDeleted,
	nameOfThingBeingDeleted,
	hideDataLossWarning,
	requireTypedName,
	setIsModalOpen,
	deletionConfirmed,
	deletionPending,
	presentParticiple = 'Deleting',
	transitiveVerb = 'Delete',
	confirmBlockedBy,
}: Omit<ConfirmDeletionModalProps, 'isModalOpen' | 'trigger'>) {
	const promptId = useId();
	const [typedName, setTypedName] = useState('');
	const expectedName = collapseWhitespace(nameOfThingBeingDeleted ?? '');
	const typedNameMatches = !!nameOfThingBeingDeleted && typedName !== ''
		&& collapseWhitespace(typedName) === expectedName;
	const blocked = !!confirmBlockedBy;
	const canConfirm = !blocked && !deletionPending && (!requireTypedName || typedNameMatches);

	return (
		<>
			<DialogHeader>
				<DialogTitle>
					Are you sure you want to {transitiveVerb.toLowerCase()} this {typeOfThingBeingDeleted}?
				</DialogTitle>
				<DialogDescription>This action cannot be undone.</DialogDescription>
			</DialogHeader>
			{blocked && <div className="my-5">{confirmBlockedBy}</div>}
			{!blocked && !hideDataLossWarning && (
				<div className="p-3 my-5 rounded-md border border-destructive bg-destructive/10 text-foreground">
					<p className="flex space-x-1 font-semibold align-baseline">
						<OctagonAlert className="inline-block size-5 text-destructive" /> <span>Warning</span>
					</p>
					<p className="pt-2 text-base">
						By {presentParticiple.toLowerCase()} {typeOfThingBeingDeleted}{' '}
						<span className="font-semibold">{nameOfThingBeingDeleted}</span>{' '}
						you will lose the data stored in it permanently.
					</p>
				</div>
			)}
			{!blocked && requireTypedName && (
				<div className="flex flex-col gap-2">
					{/* Not a Label: Radix's Label cancels double-click selection, and the name should be copyable. */}
					<p id={promptId} className="text-sm font-medium">
						To confirm, type{' '}
						<span className="font-mono font-semibold whitespace-pre-wrap">
							{expectedName || nameOfThingBeingDeleted}
						</span>{' '}
						below.
					</p>
					<Input
						aria-labelledby={promptId}
						value={typedName}
						onChange={(event) => setTypedName(event.target.value)}
						autoComplete="off"
						autoCapitalize="none"
						autoCorrect="off"
						spellCheck={false}
					/>
				</div>
			)}
			<DialogFooter>
				<div className="flex justify-center space-x-5">
					<Button type="button" onClick={() => setIsModalOpen(false)}>
						<ArrowLeft /> Cancel
					</Button>
					<Button
						type="button"
						variant="destructive"
						onClick={deletionConfirmed}
						disabled={!canConfirm}
					>
						<Trash /> {transitiveVerb}
					</Button>
				</div>
			</DialogFooter>
		</>
	);
}
