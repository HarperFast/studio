/**
 * The shared frame of both grants editors — PendingGrantsInput (add flow, collected locally) and
 * SecretGrantsEditor (edit flow, applied live) — so the two read the same: heading, guidance, the
 * granted applications as removable chips, then the picker passed as `children`.
 */
import { Badge } from '@/components/ui/badge';
import { XIcon } from 'lucide-react';
import { ReactNode } from 'react';

export function GrantedApplications({
	description,
	grants,
	onRemove,
	removeLabel,
	disabled,
	children,
}: {
	description: ReactNode;
	grants: string[];
	onRemove: (granted: string) => void;
	/** The remove button's verb, e.g. "Remove" before the secret exists, "Revoke" once grants are live. */
	removeLabel: string;
	disabled?: boolean;
	children: ReactNode;
}) {
	return (
		<div className="grid gap-2">
			<div className="grid gap-1">
				<span className="flex items-center gap-2 text-sm font-medium">
					Granted applications
					{grants.length > 0 && (
						<span className="rounded-full bg-muted px-1.5 text-xs font-normal tabular-nums text-muted-foreground">
							{grants.length}
						</span>
					)}
				</span>
				<p className="text-sm text-muted-foreground">{description}</p>
			</div>
			{grants.length > 0 && (
				<ul className="flex flex-wrap gap-1.5" aria-label="Granted applications">
					{grants.map((granted) => (
						<li key={granted}>
							<Badge variant="secondary" className="gap-1 py-0.5 pr-1 font-mono font-normal">
								{granted}
								<button
									type="button"
									onClick={() => onRemove(granted)}
									disabled={disabled}
									title={`${removeLabel} ${granted}`}
									className="rounded-sm p-0.5 text-muted-foreground transition-colors cursor-pointer hover:bg-foreground/10 hover:text-foreground disabled:cursor-default disabled:opacity-50"
								>
									<XIcon className="size-3" />
									<span className="sr-only">{removeLabel} {granted}</span>
								</button>
							</Badge>
						</li>
					))}
				</ul>
			)}
			{children}
		</div>
	);
}
