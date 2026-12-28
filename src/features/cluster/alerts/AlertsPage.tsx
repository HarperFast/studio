import { TextLoadingSkeleton } from '@/components/TextLoadingSkeleton';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { SubmitErrorMessage } from '@/features/auth/components/SubmitErrorMessage';
import { ClusterContentWithSubNavMenu } from '@/features/cluster/components/ClusterContentWithSubNavMenu';
import { getClusterInfoQueryOptions } from '@/features/cluster/queries/getClusterInfoQuery';
import { useOrganizationClusterPermissions } from '@/hooks/usePermissions';
import { clusterIsSelfManaged } from '@/integrations/api/clusterIsSelfManaged';
import { describeError } from '@/react-query/queryClient';
import { useQuery } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { BellIcon, InfoIcon, TriangleAlertIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import {
	ClusterAlertPolicy,
	clusterAlertPolicyQueryOptions,
	ClusterAlertPolicyView,
	HOLD_MINUTES,
	LevelMapping,
	PageType,
	policyBody,
	samePolicy,
	useSaveClusterAlertPolicy,
} from './clusterAlertPolicy';

const PAGE_TYPES: { value: PageType; label: string }[] = [
	{ value: 'off', label: 'Nothing' },
	{ value: 'warning', label: 'Warning alert' },
	{ value: 'critical', label: 'Critical alert' },
];

export function AlertsPage() {
	const { organizationId, clusterId } = useParams({ strict: false }) as {
		organizationId: string;
		clusterId: string;
	};
	const { update } = useOrganizationClusterPermissions(organizationId, clusterId);
	const { data: cluster, error: clusterError } = useQuery(getClusterInfoQueryOptions(clusterId));
	// The rail offers this page only for clusters Fabric hosts; an address typed in still reaches it.
	const selfManaged = cluster ? clusterIsSelfManaged(cluster) : false;
	const { data: policy, error: policyError } = useQuery({
		...clusterAlertPolicyQueryOptions(clusterId),
		enabled: !!cluster && !selfManaged,
	});
	const error = policyError ?? (cluster ? null : clusterError);

	return (
		<ClusterContentWithSubNavMenu className="max-w-4xl pb-20">
			<div className="space-y-6">
				<header>
					<h1 className="text-2xl font-light text-foreground">Alerts</h1>
					<p className="mt-2 text-sm text-muted-foreground">
						Your applications raise an alert about this cluster by reporting a status with{' '}
						<code>logger.status()</code>. Choose what each status raises. Everyone who can view the cluster sees its
						alerts, and each person chooses whether they reach their phone.
					</p>
				</header>
				{selfManaged
					? (
						<Alert>
							<InfoIcon />
							<AlertTitle>Not available for self-hosted clusters</AlertTitle>
							<AlertDescription>Fabric raises these alerts only for the clusters it hosts.</AlertDescription>
						</Alert>
					)
					: policy
					? (
						<>
							{error && (
								<Alert variant="destructive">
									<TriangleAlertIcon />
									<AlertTitle>The alert settings couldn't be refreshed</AlertTitle>
									<AlertDescription>
										These may not be the latest. {describeError(error).message}
									</AlertDescription>
								</Alert>
							)}
							<AlertPolicyForm key={clusterId} clusterId={clusterId} policy={policy} canUpdate={update} />
						</>
					)
					: error
					? (
						<Alert variant="destructive">
							<TriangleAlertIcon />
							<AlertTitle>The alert settings couldn't be loaded</AlertTitle>
							<AlertDescription>{describeError(error).message}</AlertDescription>
						</Alert>
					)
					: <TextLoadingSkeleton />}
			</div>
		</ClusterContentWithSubNavMenu>
	);
}

interface Draft {
	base: ClusterAlertPolicyView;
	policy: ClusterAlertPolicy;
	holdText: string;
}

// Defaults carry no `updatedAt`, so a change to Fabric's defaults shows only in the fields.
const differs = (a: ClusterAlertPolicyView, b: ClusterAlertPolicyView) =>
	a.updatedAt !== b.updatedAt || a.isDefault !== b.isDefault || !samePolicy(a, b);

const draftOf = (policy: ClusterAlertPolicyView): Draft => ({
	base: policy,
	policy: policyBody(policy),
	holdText: String(policy.holdMinutes),
});

function AlertPolicyForm({ clusterId, policy, canUpdate }: {
	clusterId: string;
	policy: ClusterAlertPolicyView;
	canUpdate: boolean;
}) {
	const holdId = useId();
	const [draft, setDraft] = useState(() => draftOf(policy));
	const [seen, setSeen] = useState(policy);
	const { mutate, isPending, error, reset } = useSaveClusterAlertPolicy(clusterId);
	const hold = Number(draft.holdText);
	const holdValid = Number.isInteger(hold) && hold >= HOLD_MINUTES.min && hold <= HOLD_MINUTES.max;
	const next = { ...draft.policy, holdMinutes: holdValid ? hold : draft.policy.holdMinutes };
	// Typed text that reads as the saved hold (`05`) is still an edit, and so is any draft kept over a newer policy.
	const dirty = !holdValid || draft.holdText !== String(draft.base.holdMinutes) || !samePolicy(next, draft.base)
		|| differs(seen, draft.base);
	// Not on every render: undoing an edit back to the old value would swap in someone else's settings mid-keystroke.
	if (seen !== policy) {
		setSeen(policy);
		if (!dirty && differs(policy, draft.base)) { setDraft(draftOf(policy)); }
	}
	// A save of one's own still waiting behind an earlier one is not someone else's change.
	const changedElsewhere = !isPending && differs(policy, draft.base) && !samePolicy(next, policy);
	const disabled = !canUpdate || isPending;
	const edit = (policyEdit: Partial<ClusterAlertPolicy>) =>
		setDraft({ ...draft, policy: { ...draft.policy, ...policyEdit } });

	const save = (value: ClusterAlertPolicy | null) => {
		reset();
		mutate(value, {
			onSuccess: (saved) => {
				setDraft(draftOf(saved));
				toast.success(value ? 'Alert settings saved' : 'Alert settings back on the defaults');
			},
		});
	};

	return (
		<Card className="gap-0 py-0">
			<CardHeader className="flex flex-row items-start justify-between gap-4 border-b py-5">
				<div className="min-w-0 space-y-1.5">
					<h2 className="flex items-center gap-2 text-base font-semibold">
						<BellIcon className="size-4 text-primary" aria-hidden="true" />
						What raises an alert
					</h2>
					<CardDescription>Needs Harper 5.4 or later on the cluster.</CardDescription>
				</div>
				<Badge variant="secondary">{policy.isDefault ? 'Defaults' : 'Customized'}</Badge>
			</CardHeader>
			<CardContent className="space-y-6 py-5">
				{changedElsewhere && (
					<Alert>
						<InfoIcon />
						<AlertTitle>Someone else changed these settings</AlertTitle>
						<AlertDescription>
							Saving replaces their change with yours.
							<Button type="button" variant="link" className="h-auto p-0" onClick={() => setDraft(draftOf(policy))}>
								Show their settings
							</Button>
						</AlertDescription>
					</Alert>
				)}
				<MappingRow
					title="Your applications' statuses"
					description="What your code reports with logger.status()."
					value={draft.policy.application}
					disabled={disabled}
					onChange={(application) => edit({ application })}
				/>
				<MappingRow
					title="Harper's health checks"
					description="Disk, memory and CPU against the instance's own limits."
					value={draft.policy.healthChecks}
					disabled={disabled}
					onChange={(healthChecks) => edit({ healthChecks })}
				/>
				<div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-center">
					<div>
						<p className="text-sm font-medium">Every instance taken out of rotation</p>
						<p className="text-sm text-muted-foreground">
							Each serving instance's availability set to Unavailable, so the cluster serves no traffic.
						</p>
					</div>
					<PageTypeSelect
						label="Every instance taken out of rotation"
						value={draft.policy.drained}
						disabled={disabled}
						onChange={(drained) => edit({ drained })}
					/>
				</div>
				<div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-center">
					<div>
						<label htmlFor={holdId} className="text-sm font-medium">Hold time, in minutes</label>
						<p className="text-sm text-muted-foreground">
							How long a status must last before it raises an alert, and be gone before the alert ends.
						</p>
					</div>
					<Input
						id={holdId}
						type="number"
						inputMode="numeric"
						min={HOLD_MINUTES.min}
						max={HOLD_MINUTES.max}
						step={1}
						className="w-24"
						value={draft.holdText}
						disabled={disabled}
						aria-invalid={!holdValid}
						onChange={(event) => setDraft({ ...draft, holdText: event.target.value })}
					/>
				</div>
				{!holdValid && (
					<p className="text-sm text-destructive">
						Choose a whole number of minutes from {HOLD_MINUTES.min} to {HOLD_MINUTES.max}.
					</p>
				)}
				<SubmitErrorMessage message={error ? describeError(error).message : undefined} />
				{canUpdate
					? (
						<div className="flex flex-wrap justify-end gap-3 border-t pt-5">
							{!policy.isDefault && (
								<Button
									type="button"
									variant="outline"
									disabled={isPending}
									onClick={() => save(null)}
								>
									Use the defaults
								</Button>
							)}
							<Button
								type="button"
								disabled={isPending || !holdValid || samePolicy(next, policy)}
								onClick={() => save(next)}
							>
								Save
							</Button>
						</div>
					)
					: (
						<p className="border-t pt-5 text-sm text-muted-foreground">
							Only someone who can update this cluster can change these.
						</p>
					)}
			</CardContent>
		</Card>
	);
}

function MappingRow({ title, description, value, disabled, onChange }: {
	title: string;
	description: string;
	value: LevelMapping;
	disabled: boolean;
	onChange: (value: LevelMapping) => void;
}) {
	return (
		<div className="space-y-3">
			<div>
				<p className="text-sm font-medium">{title}</p>
				<p className="text-sm text-muted-foreground">{description}</p>
			</div>
			<div className="grid gap-3 sm:grid-cols-2">
				{(['warning', 'error'] as const).map((level) => (
					<div key={level} className="flex items-center justify-between gap-3 rounded-md border px-3 py-2">
						<span className="text-sm">{level === 'warning' ? 'A warning raises' : 'An error raises'}</span>
						<PageTypeSelect
							label={`${title}: ${level}`}
							value={value[level]}
							disabled={disabled}
							onChange={(type) =>
								onChange({ ...value, [level]: type })}
						/>
					</div>
				))}
			</div>
		</div>
	);
}

function PageTypeSelect({ label, value, disabled, onChange }: {
	label: string;
	value: PageType;
	disabled: boolean;
	onChange: (value: PageType) => void;
}) {
	return (
		<Select value={value} onValueChange={(type) => onChange(type as PageType)} disabled={disabled}>
			<SelectTrigger className="w-40" aria-label={label}>
				<SelectValue />
			</SelectTrigger>
			<SelectContent>
				{PAGE_TYPES.map((type) => <SelectItem key={type.value} value={type.value}>{type.label}</SelectItem>)}
			</SelectContent>
		</Select>
	);
}
