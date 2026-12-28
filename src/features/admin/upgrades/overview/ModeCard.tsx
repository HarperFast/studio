import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { StaffRef } from '@/features/admin/upgrades/components/EntityRefs';
import { withSession } from '@/features/admin/upgrades/staffWrite';
import { formatUtc, MODE_DESCRIPTIONS, modeLabel } from '@/features/admin/upgrades/upgradeFormat';
import {
	LIVE_UPGRADE_MODES,
	UPGRADE_MODES,
	upgradeSettingsChangeKey,
	UpgradeSettingsView,
	useChangeUpgradeSettingsMutation,
} from '@/features/admin/upgrades/upgradesAdminApi';
import { describeError } from '@/react-query/queryClient';
import { useIsMutating } from '@tanstack/react-query';
import { useState } from 'react';

export function ModeCard({ view, canManage }: { view: UpgradeSettingsView; canManage: boolean }) {
	const [changing, setChanging] = useState(false);
	const saving = useIsMutating({ mutationKey: upgradeSettingsChangeKey }) > 0;
	const live = LIVE_UPGRADE_MODES.includes(view.mode);
	return (
		<Card>
			<CardHeader>
				<CardTitle className="flex flex-wrap items-center gap-2">
					Mode <Badge variant={live ? 'warning' : 'outline'}>{modeLabel(view.mode)}</Badge>
				</CardTitle>
				<CardDescription>
					{Object.hasOwn(MODE_DESCRIPTIONS, view.mode)
						? MODE_DESCRIPTIONS[view.mode]
						: 'Central manager treats this mode as off.'}
				</CardDescription>
			</CardHeader>
			<CardContent className="flex flex-wrap items-center justify-between gap-3">
				<p className="text-sm text-muted-foreground">
					{view.modeSetBy
						? (
							<>
								Set by <StaffRef userId={view.modeSetBy} />, {formatUtc(view.modeSetAt)}
							</>
						)
						: 'Central Manager records who set a mode only for the live ones.'}
				</p>
				{canManage && (
					<Button variant="outline" disabled={saving} onClick={() => setChanging(true)}>
						Change mode
					</Button>
				)}
			</CardContent>
			{changing && (
				<ModeDialog
					current={view.mode}
					refused={view.refusedMode !== null}
					onClose={() => setChanging(false)}
				/>
			)}
		</Card>
	);
}

// Sending the mode in force again is allowed while a stored mode is refused (the write replaces it), and for a mode
// that starts nothing, so a cached mode behind the real one never blocks stopping the scheduler.
function ModeDialog({ current, refused, onClose }: { current: string; refused: boolean; onClose: () => void }) {
	const [mode, setMode] = useState(current);
	const mutation = useChangeUpgradeSettingsMutation();
	const goesLive = LIVE_UPGRADE_MODES.includes(mode) && mode !== current;

	return (
		<Dialog open onOpenChange={(open) => !open && !mutation.isPending && onClose()}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Change the automatic-upgrade mode</DialogTitle>
					<DialogDescription>
						Takes effect at once, in either direction. Turning it on plans forward from now; turning it off stops the
						scheduler before its next write.
					</DialogDescription>
				</DialogHeader>
				<div className="flex flex-col gap-2">
					<Label htmlFor="upgrade-mode">Mode</Label>
					<Select value={mode} onValueChange={setMode}>
						<SelectTrigger id="upgrade-mode" className="w-full">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{UPGRADE_MODES.map((option) => <SelectItem key={option} value={option}>{modeLabel(option)}</SelectItem>)}
						</SelectContent>
					</Select>
					<p className="text-sm text-muted-foreground">{MODE_DESCRIPTIONS[mode]}</p>
				</div>
				{goesLive && (
					<Alert variant="warning">
						<AlertDescription>
							A live mode posts notices and starts upgrades for the cycles it covers.
						</AlertDescription>
					</Alert>
				)}
				{mutation.isError && (
					<p role="alert" className="text-sm text-destructive">{describeError(mutation.error).message}</p>
				)}
				<DialogFooter>
					<Button variant="ghostOutline" onClick={onClose} disabled={mutation.isPending}>Cancel</Button>
					<Button
						variant="submit"
						disabled={mutation.isPending || (mode === current && !refused && LIVE_UPGRADE_MODES.includes(mode))}
						onClick={() => mutation.mutate(withSession({ mode }), { onSuccess: onClose })}
					>
						{mutation.isPending ? 'Saving…' : `Set to ${modeLabel(mode)}${mode === current ? ' again' : ''}`}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
