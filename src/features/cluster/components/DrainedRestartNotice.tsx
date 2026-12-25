import { ContactUs } from '@/components/ContactUs';
import { ProgressBar } from '@/components/ProgressBar';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import type { DrainedRestartView } from '@/features/cluster/drainedRestart';
import { useContainerOpsPermission } from '@/hooks/usePermissions';
import { cn } from '@/lib/cn';
import { CircleCheckIcon, LoaderCircleIcon, PauseCircleIcon, TriangleAlertIcon } from 'lucide-react';

const ICONS = {
	running: <LoaderCircleIcon className="animate-spin motion-reduce:animate-none" />,
	stopping: <LoaderCircleIcon className="animate-spin motion-reduce:animate-none" />,
	paused: <PauseCircleIcon />,
	unfinished: <TriangleAlertIcon />,
	finished: <CircleCheckIcon />,
};

export function DrainedRestartNotice({ view, organizationId, onDismiss, className }: {
	view: DrainedRestartView;
	organizationId?: string;
	/** Absent while the restart still holds the cluster. */
	onDismiss?: () => void;
	className?: string;
}) {
	return (
		<div className={className}>
			<Alert
				variant={view.state === 'paused' ? 'destructive' : view.state === 'finished' ? 'default' : 'warning'}
				role="status"
				aria-live="polite"
			>
				{ICONS[view.state]}
				<AlertTitle>{view.title}</AlertTitle>
				<AlertDescription className="justify-items-stretch">
					<DrainedRestartDetail view={view} held={!onDismiss} organizationId={organizationId} />
					{onDismiss && (
						<Button type="button" variant="outline" size="sm" className="justify-self-start" onClick={onDismiss}>
							Dismiss
						</Button>
					)}
				</AlertDescription>
			</Alert>
		</div>
	);
}

export function DrainedRestartDetail({ view, held, organizationId, className }: {
	view: DrainedRestartView;
	/** The workflow can read as ended just before the cluster does, when it can't be restarted yet. */
	held: boolean;
	organizationId?: string;
	className?: string;
}) {
	const canRestart = useContainerOpsPermission(organizationId);
	return (
		<div className={cn('grid gap-1', className)}>
			<p>
				{view.detail}
				{view.state === 'running' && ' Other changes to this cluster wait until it finishes.'}
				{view.state === 'unfinished' && !held && (canRestart
					? ' You can restart the cluster again.'
					: ' An organization administrator can restart the cluster again.')}
				{view.state === 'paused' && (
					<>
						{' '}
						{/* Above the card's own link, which covers all of it. */}
						<span className="relative z-10">
							<ContactUs overEmail />
						</span>{' '}
						if you need it sooner.
					</>
				)}
			</p>
			{view.progress && (
				<div className="mt-1 max-w-md">
					<ProgressBar
						width={`${(view.progress.finished / view.progress.total) * 100}%`}
						className="bg-green/80"
						animated
					/>
					<p className="mt-1 text-xs">{view.progress.finished} of {view.progress.total} groups done</p>
				</div>
			)}
		</div>
	);
}
