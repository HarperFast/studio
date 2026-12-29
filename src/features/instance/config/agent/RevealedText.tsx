import { revealHidden } from '@/features/instance/config/agent/revealHidden';
import { cn } from '@/lib/cn';
import { memo } from 'react';

/**
 * Text someone else wrote, whole and in the order it is stored in: hidden characters are drawn as their code points,
 * and right-to-left letters can't reorder what is around them.
 */
export const RevealedText = memo(function RevealedText({ text, className }: { text: string; className?: string }) {
	return (
		<span
			dir="ltr"
			className={cn('whitespace-pre-wrap [overflow-wrap:anywhere] [unicode-bidi:bidi-override]', className)}
		>
			{revealHidden(text).map((part, index) =>
				'text' in part ? part.text : (
					<mark
						key={index}
						title="Characters that don't show on screen"
						className="mx-0.5 rounded-sm border border-yellow bg-yellow/40 px-1 font-mono text-[0.85em] text-foreground"
					>
						{part.codes.join(' ')}
					</mark>
				)
			)}
		</span>
	);
});
