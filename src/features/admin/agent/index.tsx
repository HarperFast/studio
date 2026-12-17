import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { agentOverviewQueryOptions, agentSettingsQueryOptions } from '@/features/admin/agent/agentAdminApi';
import { ActiveRuns, PastRuns, useActiveRunChanges } from '@/features/admin/agent/components/Activity';
import { LoadFailed } from '@/features/admin/agent/components/AgentBits';
import { AgentSettingsForm, useAgentSettingsEditor } from '@/features/admin/agent/components/AgentSettingsForm';
import { MutedClusters } from '@/features/admin/agent/components/MutedClusters';
import { SpendPanel } from '@/features/admin/agent/components/SpendAndWatches';
import { StartRunButton } from '@/features/admin/agent/components/StartRun';
import { RefreshFailed } from '@/features/admin/workflows/components/WorkflowBits';
import { useCloudAuth, useStaffPermission } from '@/hooks/useAuth';
import { useQuery } from '@tanstack/react-query';
import { ComponentProps } from 'react';

export function switchedOffReason(
	overview: { agentEnabled: boolean; roles: Array<{ role: string; enabled: boolean }> },
) {
	if (!overview.agentEnabled) { return 'The agent is switched off, so no run starts. Turn it on under Settings.'; }
	const off = overview.roles.filter((role) => !role.enabled).map((role) => role.role);
	if (off.length && off.length === overview.roles.length) {
		return `The ${off.join(', ')} role is switched off, so no run starts. Turn it on under Settings.`;
	}
	return null;
}

/** Staff page for the investigation agent. AdminShell gates it on agent:read; Investigate, Cancel and muting need agent:run; Settings and Muted clusters gate themselves. */
function SettingsTab(props: Omit<ComponentProps<typeof AgentSettingsForm>, 'settings'>) {
	const settings = useQuery(agentSettingsQueryOptions());
	return settings.isLoading
		? <p className="text-sm text-muted-foreground">Loading settings…</p>
		: settings.data
		? (
			<>
				{settings.error && (
					<div className="mb-4">
						<RefreshFailed error={settings.error} />
					</div>
				)}
				<AgentSettingsForm settings={settings.data} {...props} />
			</>
		)
		: <LoadFailed what="settings" error={settings.error} />;
}

export function AgentAdminIndex() {
	const canRun = useStaffPermission('agent:run');
	const canReadClusters = useStaffPermission('cluster:read');
	const canReadConfig = useStaffPermission('config:read');
	const canWriteConfig = useStaffPermission('config:write');
	const { user } = useCloudAuth();
	const isCoreSuperUser = user !== null && 'fabricRole' in user && user.fabricRole === 'super_user';
	const overview = useQuery(agentOverviewQueryOptions());
	const offReason = overview.data ? switchedOffReason(overview.data) : null;
	const settingsEditor = useAgentSettingsEditor({ canRead: canReadConfig });
	useActiveRunChanges();

	return (
		<div className="min-w-0">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<h1 className="text-2xl font-semibold tracking-tight">Agent</h1>
				{canRun && <StartRunButton offReason={offReason} runBudgetUsd={overview.data?.runBudgetUsd} />}
			</div>
			<p className="mt-2 text-sm text-muted-foreground max-w-3xl">
				The investigation agent starts on its own when a cluster operation fails, reads a fixed set of evidence and
				writes a finding. It never changes a cluster.
			</p>

			{offReason && (
				<Alert className="mt-4">
					<AlertTitle>Switched off</AlertTitle>
					<AlertDescription>{offReason}</AlertDescription>
				</Alert>
			)}

			{overview.isLoading
				? <p className="mt-6 text-sm text-muted-foreground">Loading spend…</p>
				: overview.data
				? (
					<>
						{overview.error && (
							<div className="mt-6">
								<RefreshFailed error={overview.error} />
							</div>
						)}
						<SpendPanel overview={overview.data} />
					</>
				)
				: (
					<div className="mt-6">
						<LoadFailed what="spend" error={overview.error} />
					</div>
				)}

			<Tabs defaultValue="activity" className="mt-6">
				<TabsList className="mb-2 w-full justify-start gap-5 rounded-none border-b bg-transparent p-0 dark:bg-transparent [&>button]:rounded-none [&>button]:border-0 [&>button]:border-b-2 [&>button]:border-transparent [&>button]:bg-transparent [&>button]:px-0 [&>button]:py-3 [&>button]:flex-none [&>button[data-state=active]]:border-foreground [&>button[data-state=active]]:bg-transparent [&>button[data-state=active]]:shadow-none">
					<TabsTrigger value="activity">Activity</TabsTrigger>
					<TabsTrigger value="muted">Muted clusters</TabsTrigger>
					<TabsTrigger value="settings">Settings</TabsTrigger>
				</TabsList>
				<TabsContent value="activity" className="mt-4">
					<ActiveRuns canCancel={canRun} />
					<PastRuns />
				</TabsContent>
				<TabsContent value="muted" className="mt-4">
					{canReadClusters
						? <MutedClusters canWrite={canRun} />
						: (
							<p className="text-sm text-muted-foreground">
								Seeing which clusters the agent is muted on needs the cluster:read permission.
							</p>
						)}
				</TabsContent>
				<TabsContent value="settings" className="mt-4">
					{canReadConfig
						? (
							<SettingsTab
								canWrite={canWriteConfig}
								isCoreSuperUser={isCoreSuperUser}
								editor={settingsEditor}
							/>
						)
						: (
							<p className="text-sm text-muted-foreground">
								Reading the agent's settings needs the config:read permission.
							</p>
						)}
				</TabsContent>
			</Tabs>
		</div>
	);
}
