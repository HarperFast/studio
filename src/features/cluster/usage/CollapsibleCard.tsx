import { ChevronRight } from 'lucide-react';
import { ReactNode, useId, useState } from 'react';

export function CollapsibleCard(
	{ id, header, aside, defaultOpen = true, open: controlledOpen, onOpenChange, children }: {
		id?: string;
		header: ReactNode;
		aside?: ReactNode;
		defaultOpen?: boolean;
		/** Pass with `onOpenChange` to have the parent own the open state. */
		open?: boolean;
		onOpenChange?: (open: boolean) => void;
		children: ReactNode;
	},
) {
	const contentId = useId();
	const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
	const open = controlledOpen ?? uncontrolledOpen;
	const toggle = () => {
		if (controlledOpen === undefined) { setUncontrolledOpen(!open); }
		onOpenChange?.(!open);
	};
	return (
		<section id={id} className="scroll-mt-4 overflow-hidden rounded-xl border border-border bg-card">
			<button
				type="button"
				onClick={toggle}
				aria-expanded={open}
				aria-controls={contentId}
				className="flex w-full items-center gap-2.5 px-3 py-3.5 text-left transition-colors hover:bg-accent/40 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:gap-3 sm:px-4"
			>
				<ChevronRight
					aria-hidden="true"
					className={`size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none ${
						open ? 'rotate-90' : ''
					}`}
				/>
				<span className="min-w-0 flex-1">{header}</span>
				{aside && (
					<span className="max-w-[40%] shrink-0 self-start pt-0.5 text-right text-xs font-medium text-muted-foreground tabular-nums">
						{aside}
					</span>
				)}
			</button>
			<div id={contentId} hidden={!open} className="border-t border-border px-3 py-4 sm:px-4">
				{open && children}
			</div>
		</section>
	);
}

export function HeaderText({ title, meta, children }: { title: string; meta?: string; children?: ReactNode }) {
	return (
		<>
			<span className="flex flex-wrap items-center gap-x-2 gap-y-1">
				<span className="text-sm font-medium text-foreground">{title}</span>
				{children}
			</span>
			{meta && <span className="mt-1 block text-xs text-muted-foreground">{meta}</span>}
		</>
	);
}
