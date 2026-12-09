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
import { useInstanceContainerOps } from '@/hooks/useInstanceContainerOps';
import { useContainerOpsPermission } from '@/hooks/usePermissions';
import { Instance } from '@/integrations/api/api.patch';
import { LifeBuoyIcon } from 'lucide-react';
import { useState } from 'react';

/**
 * An ERROR or FAILED container may still be up, so those get Restart, which host-manager turns into a start when
 * it is not.
 */
export function DownInstanceConnectHelp({ instance }: { readonly instance: Instance }) {
	const [open, setOpen] = useState(false);
	const canRunContainerOps = useContainerOpsPermission();
	const { run, isPending } = useInstanceContainerOps(instance);
	const name = instance.name ?? instance.id;
	const isStopped = instance.status === 'STOPPED';
	const action = isStopped ? 'start' : 'restart';
	const verb = isStopped ? 'Start' : 'Restart';
	const [openedFor, setOpenedFor] = useState(action);
	if (openedFor !== action) {
		setOpenedFor(action);
		setOpen(false);
	}
	const state = isStopped ? 'stopped' : instance.status === 'FAILED' ? 'in a failed state' : 'in an error state';

	const runAndClose = (safeMode: boolean) => {
		setOpen(false);
		void run(action, safeMode ? { safeMode, label: `${verb}ing in safe mode` } : { safeMode });
	};

	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger asChild>
				<Button
					variant="defaultOutline"
					aria-label={`How to connect to ${name} instance`}
					title={`How to connect to ${name} instance`}
				>
					<LifeBuoyIcon className="text-yellow" /> How to connect
				</Button>
			</DialogTrigger>
			<DialogContent className="sm:max-w-[560px]">
				<DialogHeader>
					<DialogTitle className="flex items-center gap-2">
						<LifeBuoyIcon className="size-5 text-yellow" />
						Connect to {name}
					</DialogTitle>
					<DialogDescription>
						Fabric Connect can&apos;t reach this instance while it&apos;s {state}. {verb}{' '}
						it first.{!isStopped && ' If it is still serving anything, restarting interrupts it briefly.'}
					</DialogDescription>
				</DialogHeader>
				<ul className="list-disc space-y-2 pl-5 text-sm">
					<li>
						<strong>{verb}</strong> brings it back with your applications, if nothing is wrong with them.
					</li>
					<li>
						<strong>{verb} in safe mode</strong>{' '}
						if an application, component, or config change keeps it from starting. Harper starts without your
						applications and components, so you can Fabric Connect, read the Logs, and fix the application or the
						Config. Then use Restart in this instance's row menu to bring them back.
					</li>
				</ul>
				{!canRunContainerOps && (
					<p className="text-sm text-muted-foreground">
						Only an organization admin can {action} an instance. Ask one to {action}{' '}
						it in safe mode if you need its logs.
					</p>
				)}
				<DialogFooter>
					<div className="flex flex-wrap justify-end gap-3">
						<Button type="button" variant="defaultOutline" onClick={() => setOpen(false)}>Close</Button>
						{canRunContainerOps && (
							<>
								<Button
									type="button"
									variant="defaultOutline"
									onClick={() => runAndClose(false)}
									disabled={isPending}
								>
									{verb}
								</Button>
								<Button type="button" variant="warning" onClick={() => runAndClose(true)} disabled={isPending}>
									<LifeBuoyIcon /> {verb} in safe mode
								</Button>
							</>
						)}
					</div>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
