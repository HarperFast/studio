/**
 * Add/edit dialogs shared by every secrets surface: the cluster-level Secrets config page and the
 * application editor's `.env` panel. The surfaces differ in copy and in what they can show (a
 * plaintext `.env` can reveal the current value; encrypted/protected stores cannot), so both are
 * injected — the dialogs own the form shell, validation, toasts, and the deliberate
 * click-to-reveal affordance.
 */
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { Form } from '@/components/ui/form/Form';
import { FormControl } from '@/components/ui/form/FormControl';
import { FormDescription } from '@/components/ui/form/FormDescription';
import { FormField } from '@/components/ui/form/FormField';
import { FormItem } from '@/components/ui/form/FormItem';
import { FormLabel } from '@/components/ui/form/FormLabel';
import { FormMessage } from '@/components/ui/form/FormMessage';
import { revealFieldErrorOnEnter } from '@/components/ui/form/revealFieldErrorOnEnter';
import { Input } from '@/components/ui/input';
import { Separator } from '@/components/ui/separator';
import { Textarea } from '@/components/ui/textarea';
import { ENV_KEY_REGEX, ENV_VALUE_MASK } from '@/lib/env/envFile';
import { describeError, shouldToastOwnFailure } from '@/react-query/queryClient';
import { zodResolver } from '@hookform/resolvers/zod';
import { EyeIcon, Save, Trash2, TriangleAlertIcon } from 'lucide-react';
import { ReactNode, useCallback, useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { SecretTier } from './accessExample';
import { PendingGrantsInput } from './PendingGrantsInput';
import { SecretDeliveryPicker } from './SecretDeliveryPicker';

/** What the add/edit dialogs report back on submit, beyond the key/value pair. */
export interface SecretDeliveryOptions {
	/** true → global (`process.env`); false → scoped; undefined → preserve the stored tier. */
	processEnv?: boolean;
	/** Initial grants for a scoped secret (add flow only; edit manages grants live). */
	grants?: string[];
}

const secretKeySchema = z
	.string()
	.trim()
	.min(1, { error: 'Enter a key.' })
	.regex(ENV_KEY_REGEX, { error: 'Letters, numbers, underscore, dash and dot only.' });
const secretValueSchema = z.string().min(1, { error: 'Enter a value.' });

export function AddSecretModal({
	description,
	valueDescription,
	existingKeys,
	onSubmit,
	isModalOpen,
	setIsModalOpen,
	delivery = false,
	defaultTier = 'scoped',
	grantableComponents = [],
}: {
	description: ReactNode;
	valueDescription?: ReactNode;
	/** Keys that already exist — adding one of these is rejected (edit it instead). */
	existingKeys?: string[];
	/** Persist the new secret; reject to keep the dialog open and surface the error. */
	onSubmit: (data: { key: string; value: string } & SecretDeliveryOptions) => Promise<unknown>;
	isModalOpen: boolean;
	setIsModalOpen: (open: boolean) => void;
	/** Show the delivery-tier chooser (process.env vs scoped) + grants + a live access example. */
	delivery?: boolean;
	/** Tier pre-selected when the dialog opens (defaults to the safer scoped tier). */
	defaultTier?: SecretTier;
	/** Component names the cluster reports, offered as suggestions in the grants picker. */
	grantableComponents?: string[];
}) {
	const schema = useMemo(
		() =>
			z.object({
				key: secretKeySchema.refine((key) => !existingKeys?.includes(key), {
					error: 'This key already exists — edit it instead.',
				}),
				value: secretValueSchema,
			}),
		[existingKeys],
	);
	const form = useForm({
		resolver: zodResolver(schema),
		mode: 'onTouched',
		defaultValues: { key: '', value: '' },
	});
	// Destructured unconditionally so react-hook-form tracks all three (see EditSecretModal).
	const { isDirty, isValid, isSubmitting: isPending } = form.formState;

	// Delivery tier + initial grants live outside the value form (they aren't validated fields).
	const [tier, setTier] = useState<SecretTier>(defaultTier);
	const [grants, setGrants] = useState<string[]>([]);
	const liveName = form.watch('key');

	const resetDelivery = useCallback(() => {
		setTier(defaultTier);
		setGrants([]);
	}, [defaultTier]);

	const onSubmitClick = useCallback(
		async (formData: z.infer<typeof schema>) => {
			// Scoped is the default tier server-side; only send delivery fields when the chooser is on.
			const deliveryFields: SecretDeliveryOptions = delivery
				? { processEnv: tier === 'processEnv', grants: tier === 'scoped' ? grants : undefined }
				: {};
			try {
				await onSubmit({ ...formData, ...deliveryFields });
				form.reset();
				resetDelivery();
				toast.success(`Secret "${formData.key}" saved.`);
				setIsModalOpen(false);
			} catch (error) {
				if (shouldToastOwnFailure(error)) {
					toast.error(describeError(error).message);
				}
			}
		},
		[onSubmit, form, setIsModalOpen, delivery, tier, grants, resetDelivery],
	);

	const onClickCancel = useCallback(() => {
		form.reset();
		resetDelivery();
		setIsModalOpen(false);
	}, [form, setIsModalOpen, resetDelivery]);

	return (
		<Dialog onOpenChange={setIsModalOpen} open={isModalOpen}>
			<DialogContent aria-describedby={undefined}>
				<Form {...form}>
					<form
						id="add-secret-form"
						name="add-secret-form"
						onSubmit={form.handleSubmit(onSubmitClick)}
						onKeyDown={revealFieldErrorOnEnter(form)}
						className="grid gap-5"
					>
						<DialogHeader>
							<DialogTitle>Add Secret</DialogTitle>
							<DialogDescription>{description}</DialogDescription>
						</DialogHeader>

						<FormField
							control={form.control}
							name="key"
							render={({ field }) => (
								<FormItem>
									<FormLabel>Key</FormLabel>
									<FormControl>
										<Input
											type="text"
											autoComplete="off"
											autoCapitalize="off"
											spellCheck={false}
											autoFocus={true}
											placeholder="e.g. STRIPE_API_KEY"
											className="font-mono"
											{...field}
										/>
									</FormControl>
									<FormMessage />
								</FormItem>
							)}
						/>

						<FormField
							control={form.control}
							name="value"
							render={({ field }) => (
								<FormItem>
									<FormLabel>Value</FormLabel>
									<FormControl>
										<Textarea
											autoComplete="off"
											autoCapitalize="off"
											spellCheck={false}
											rows={3}
											className="font-mono text-sm"
											{...field}
										/>
									</FormControl>
									{valueDescription && <FormDescription className="text-xs">{valueDescription}</FormDescription>}
									<FormMessage />
								</FormItem>
							)}
						/>

						{delivery && <Separator />}

						{delivery && (
							<SecretDeliveryPicker
								name={liveName}
								tier={tier}
								onTierChange={setTier}
								disabled={isPending}
								grantsSlot={
									<PendingGrantsInput
										grants={grants}
										onChange={setGrants}
										components={grantableComponents}
										disabled={isPending}
									/>
								}
							/>
						)}

						<DialogFooter>
							<div className="flex justify-between w-full">
								<Button
									variant="destructiveOutline"
									type="button"
									onClick={onClickCancel}
									disabled={isPending}
								>
									Cancel
								</Button>
								<Button
									type="submit"
									variant="submit"
									disabled={isPending || !isDirty || !isValid}
								>
									<Save /> Add Secret
								</Button>
							</div>
						</DialogFooter>
					</form>
				</Form>
			</DialogContent>
		</Dialog>
	);
}

const EditSecretSchema = z.object({ value: secretValueSchema });

export function EditSecretModal({
	name,
	description,
	valueDescription,
	currentValue,
	onSave,
	onDelete,
	closeModal,
	children,
	delivery = false,
	currentTier = 'scoped',
}: {
	name: string;
	description: ReactNode;
	valueDescription?: ReactNode;
	/**
	 * The secret's current plaintext value, when the source can be read (older Harper `.env`
	 * files). Not pre-filled: the field starts masked and the value only appears after a
	 * deliberate click-to-reveal. Omit when the value can't be read back (encrypted/protected).
	 */
	currentValue?: string;
	/** Persist the replacement value; reject to keep the dialog open and surface the error. */
	onSave: (value: string, options?: SecretDeliveryOptions) => Promise<unknown>;
	/** Remove the secret entirely (second click confirms). Omit to hide the delete button. */
	onDelete?: () => Promise<unknown>;
	closeModal: () => void;
	/** Extra content rendered between the value field and the footer (e.g. a live grants editor). */
	children?: ReactNode;
	/** Show the delivery-tier chooser + access example; `children` becomes the scoped grants slot. */
	delivery?: boolean;
	/** The secret's stored tier, pre-selected in the chooser. */
	currentTier?: SecretTier;
}) {
	const form = useForm({ resolver: zodResolver(EditSecretSchema), mode: 'onTouched', defaultValues: { value: '' } });
	// Destructured unconditionally: react-hook-form only tracks formState fields that are actually
	// read during render, and the short-circuiting `disabled` expression below would otherwise
	// never read `isValid` while the form is pristine — leaving Save disabled after a single
	// change event (e.g. a pasted value).
	const { isDirty, isValid, isSubmitting } = form.formState;
	const [isDeleting, setIsDeleting] = useState(false);
	const busy = isSubmitting || isDeleting;

	// The stored tier can be changed here, but only by re-supplying the value: set_secret always
	// re-writes the envelope, and an encrypted value can't be read back to re-encrypt automatically.
	const [tier, setTier] = useState<SecretTier>(currentTier);
	const tierChanged = delivery && tier !== currentTier;

	// Revealing fills the field with the current value without marking the form dirty, so Save
	// stays disabled until the user actually changes something.
	const [revealed, setRevealed] = useState(false);
	const onRevealClick = useCallback(() => {
		form.setValue('value', currentValue ?? '', { shouldDirty: false });
		setRevealed(true);
	}, [form, currentValue]);

	const onSubmitClick = useCallback(
		async (formData: z.infer<typeof EditSecretSchema>) => {
			try {
				await onSave(formData.value, delivery ? { processEnv: tier === 'processEnv' } : undefined);
				toast.success(`Secret "${name}" updated.`);
				closeModal();
			} catch (error) {
				if (shouldToastOwnFailure(error)) {
					toast.error(describeError(error).message);
				}
			}
		},
		[onSave, name, closeModal, delivery, tier],
	);

	// Deleting a secret can break running applications, so require a second click to confirm.
	const [confirmingDelete, setConfirmingDelete] = useState(false);
	const onDeleteClick = useCallback(async () => {
		if (!confirmingDelete) {
			setConfirmingDelete(true);
			return;
		}
		setIsDeleting(true);
		try {
			await onDelete?.();
			toast.success(`Secret "${name}" deleted.`);
			closeModal();
		} catch (error) {
			if (shouldToastOwnFailure(error)) {
				toast.error(describeError(error).message);
			}
		} finally {
			setIsDeleting(false);
		}
	}, [confirmingDelete, onDelete, name, closeModal]);

	return (
		<Dialog onOpenChange={closeModal} open={true}>
			<DialogContent aria-describedby={undefined}>
				<Form {...form}>
					<form onSubmit={form.handleSubmit(onSubmitClick)} className="grid gap-5">
						<DialogHeader>
							<DialogTitle className="font-mono break-all">{name}</DialogTitle>
							<DialogDescription>{description}</DialogDescription>
						</DialogHeader>

						<FormField
							control={form.control}
							name="value"
							render={({ field }) => (
								<FormItem>
									<div className="flex min-h-7 items-center justify-between gap-2">
										<FormLabel>{currentValue !== undefined ? 'Value' : 'New value'}</FormLabel>
										{currentValue !== undefined && !revealed && (
											<Button
												type="button"
												variant="ghost"
												size="sm"
												className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
												onClick={onRevealClick}
											>
												<EyeIcon /> Reveal current value
											</Button>
										)}
									</div>
									<FormControl>
										<Textarea
											autoComplete="off"
											autoCapitalize="off"
											spellCheck={false}
											autoFocus={true}
											rows={3}
											className="font-mono text-sm"
											placeholder={currentValue !== undefined && !revealed ? ENV_VALUE_MASK : undefined}
											{...field}
										/>
									</FormControl>
									{valueDescription && <FormDescription className="text-xs">{valueDescription}</FormDescription>}
									<FormMessage />
								</FormItem>
							)}
						/>

						{delivery
							? (
								<>
									<Separator />
									<SecretDeliveryPicker
										name={name}
										tier={tier}
										onTierChange={setTier}
										disabled={busy}
										notice={tierChanged && !isDirty && (
											<Alert variant="warning">
												<TriangleAlertIcon />
												<AlertDescription>
													Re-enter the value above to save this change — a stored secret can’t be read back to
													re‑encrypt automatically.
												</AlertDescription>
											</Alert>
										)}
										// The live grants editor (grant_secret/revoke_secret) only applies to scoped
										// secrets — the picker shows it under the scoped option and hides it for env vars.
										// On an *unsaved* switch to scoped the secret is still processEnv server-side, so
										// grant_secret would be rejected: show a hint until the scoped save lands, rather than
										// a live editor that fires a doomed request.
										grantsSlot={tierChanged
											? (
												<p className="text-sm text-muted-foreground">
													Save this as a scoped secret first, then you can grant applications.
												</p>
											)
											: children}
									/>
								</>
							)
							: children}

						<DialogFooter>
							<div className="flex justify-between w-full">
								{onDelete
									? (
										<Button
											variant="destructiveOutline"
											type="button"
											onClick={onDeleteClick}
											disabled={busy}
										>
											<Trash2 /> {confirmingDelete ? 'Confirm delete' : 'Delete'}
										</Button>
									)
									: (
										<Button
											variant="destructiveOutline"
											type="button"
											onClick={closeModal}
											disabled={busy}
										>
											Cancel
										</Button>
									)}
								<Button
									type="submit"
									variant="submit"
									disabled={busy || !isDirty || !isValid}
								>
									<Save /> Save
								</Button>
							</div>
						</DialogFooter>
					</form>
				</Form>
			</DialogContent>
		</Dialog>
	);
}
