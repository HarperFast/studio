/**
 * The delivery-tier chooser shown in the add/edit secret dialogs: pick whether a secret is exposed
 * as a global environment variable (`process.env.NAME`) or scoped to specific apps through the
 * `secrets` accessor (`secrets.NAME`), and see the exact code to read it either way. The two tiers
 * are mutually exclusive server-side (harper#1554), so the grants slot only renders when scoped.
 */
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radioGroup';
import { ExternalLinkIcon, GlobeIcon, LucideIcon, ShieldCheckIcon } from 'lucide-react';
import { ReactNode, useId } from 'react';
import { SecretTier } from './accessExample';
import { SecretAccessExample } from './SecretAccessExample';

/** The Harper docs hub for the secrets store — the `secrets` accessor, tiers, and change subscriptions. */
const SECRETS_DOCS_URL = 'https://docs.harper.fast/reference/v5/security/secrets';

const TIERS: { value: SecretTier; title: string; Icon: LucideIcon; description: ReactNode }[] = [
	{
		value: 'scoped',
		title: 'Scoped to specific apps',
		Icon: ShieldCheckIcon,
		description: (
			<>
				Only the applications you grant can read it, through the <code className="font-mono">secrets</code>{' '}
				accessor. Never placed on <code className="font-mono">process.env</code>.
			</>
		),
	},
	{
		value: 'processEnv',
		title: 'Environment variable',
		Icon: GlobeIcon,
		description: (
			<>
				Set on <code className="font-mono">process.env</code>{' '}
				for every component and its child processes. Global — it can't be scoped to specific apps.
			</>
		),
	},
];

export function SecretDeliveryPicker({
	name,
	tier,
	onTierChange,
	disabled,
	notice,
	grantsSlot,
}: {
	/** The secret name, used to render a copy-paste-correct access example. */
	name: string;
	tier: SecretTier;
	onTierChange: (tier: SecretTier) => void;
	disabled?: boolean;
	/** Rendered below the cards, so the card just clicked doesn't move under the pointer. */
	notice?: ReactNode;
	/** Grants editor to show under the scoped option (pending-grants on add, live editor on edit). */
	grantsSlot?: ReactNode;
}) {
	const idPrefix = useId();
	const headingId = `${idPrefix}-heading`;

	return (
		<div className="grid gap-5">
			<div className="grid gap-2">
				<span id={headingId} className="text-sm font-medium">How should applications read this secret?</span>
				<RadioGroup
					value={tier}
					onValueChange={(value) => onTierChange(value as SecretTier)}
					disabled={disabled}
					aria-labelledby={headingId}
					className="gap-2 sm:grid-cols-2"
				>
					{TIERS.map(({ value, title, Icon, description }) => (
						<Label
							key={value}
							htmlFor={`${idPrefix}-${value}`}
							className="flex items-start gap-3 rounded-lg border border-border p-3 font-normal cursor-pointer transition-colors hover:bg-accent/50 has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-primary/5 has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-60"
						>
							<RadioGroupItem value={value} id={`${idPrefix}-${value}`} className="mt-0.5" />
							<span className="grid gap-1">
								<span className="flex items-center gap-1.5 font-medium">
									<Icon className="size-4 text-muted-foreground" aria-hidden />
									{title}
								</span>
								<span className="text-sm leading-snug text-muted-foreground">{description}</span>
							</span>
						</Label>
					))}
				</RadioGroup>
				{notice}
			</div>

			{tier === 'scoped' && grantsSlot}

			<div className="grid gap-2">
				<SecretAccessExample name={name} tier={tier} />
				<a
					className="inline-flex w-fit items-center gap-1 text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
					href={SECRETS_DOCS_URL}
					target="_blank"
					rel="noreferrer"
				>
					Learn more about secrets in the Harper docs
					<ExternalLinkIcon className="size-3" aria-hidden />
				</a>
			</div>
		</div>
	);
}
