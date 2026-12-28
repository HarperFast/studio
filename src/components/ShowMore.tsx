import { Button } from '@/components/ui/button';
import { useState } from 'react';

/** The first `step` items of a list that can grow without bound, then `step` more at a time. */
export function useShownCount(step: number): [number, () => void] {
	const [shown, setShown] = useState(step);
	return [shown, () => setShown((current) => current + step)];
}

/** "Showing 25 of 80 clusters" and a button for the next `step`, or nothing once the whole list shows. */
export function ShowMore(
	{ shown, total, step, noun, onMore }: {
		shown: number;
		total: number;
		step: number;
		noun: string;
		onMore: () => void;
	},
) {
	if (shown >= total) { return null; }
	return (
		<div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
			<span>Showing {shown} of {total} {noun}.</span>
			<Button type="button" size="sm" variant="outline" onClick={onMore}>
				Show {Math.min(step, total - shown)} more
			</Button>
		</div>
	);
}
