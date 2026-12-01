/**
 * A copyable, syntax-free code snippet showing how a component reads a secret of a given delivery
 * tier. The example is name-aware (dot vs bracket access) — see {@link buildSecretAccessExample}.
 * The scoped tier opens on the plain read; its rotation subscription is one click away.
 */
import { Button } from '@/components/ui/button';
import { writeToClipboard } from '@/hooks/useCopyToClipboard';
import { cn } from '@/lib/cn';
import { CheckIcon, ChevronDownIcon, CopyIcon } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { buildSecretAccessExample, SecretTier } from './accessExample';

export function SecretAccessExample({ name, tier }: { name: string; tier: SecretTier }) {
	const [showRotation, setShowRotation] = useState(false);
	const rotatable = tier === 'scoped';
	const code = buildSecretAccessExample(name, tier, { rotation: rotatable && showRotation });
	const codeId = useId();

	const [copied, setCopied] = useState(false);
	const resetTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
	useEffect(() => () => clearTimeout(resetTimer.current), []);

	const onCopy = useCallback(() => {
		void writeToClipboard(code).then((ok) => {
			if (!ok) {
				return;
			}
			setCopied(true);
			clearTimeout(resetTimer.current);
			resetTimer.current = setTimeout(() => setCopied(false), 1200);
		});
	}, [code]);

	// contain-inline-size: the unwrapped code must scroll inside the card, never widen the dialog
	// around it — every grid above it would otherwise grow to the longest line.
	return (
		<div className="contain-inline-size overflow-hidden rounded-lg border border-border bg-muted/40">
			<div className="flex h-9 items-center justify-between gap-2 border-b border-border pr-1 pl-3">
				<span className="text-xs font-medium text-muted-foreground">In your component</span>
				<div className="flex items-center gap-0.5">
					{rotatable && (
						<Button
							type="button"
							variant="ghost"
							size="sm"
							className="h-7 px-2 text-xs font-normal text-muted-foreground hover:text-foreground"
							aria-expanded={showRotation}
							aria-controls={codeId}
							onClick={() => setShowRotation((current) => !current)}
						>
							{showRotation ? 'Hide rotation handling' : 'Handle rotations'}
							<ChevronDownIcon className={cn('size-3.5 transition-transform', showRotation && 'rotate-180')} />
						</Button>
					)}
					<Button
						type="button"
						variant="ghost"
						size="sm"
						className="size-7 p-0 text-muted-foreground hover:text-foreground"
						onClick={onCopy}
						title="Copy example"
					>
						{copied ? <CheckIcon className="text-green-500" /> : <CopyIcon />}
						<span className="sr-only">Copy example</span>
					</Button>
				</div>
			</div>
			<pre id={codeId} className="overflow-x-auto p-3 text-xs leading-relaxed">
				<code className="font-mono text-foreground">{code}</code>
			</pre>
		</div>
	);
}
