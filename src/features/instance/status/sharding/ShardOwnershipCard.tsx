import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { InstanceClientIdConfig } from '@/config/instanceClientConfig';
import { useInstanceAuth } from '@/hooks/useAuth';
import { getRegistrationInfoQueryOptions } from '@/integrations/api/instance/status/getRegistrationInfo';
import {
	type DatabaseSharding,
	getShardOwnershipQueryOptions,
	reportsShardOwners,
	type ShardOwnership,
} from '@/integrations/api/instance/status/getShardOwnership';
import { cn } from '@/lib/cn';
import { describeError } from '@/react-query/queryClient';
import { useQuery } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import type { ReactNode } from 'react';

interface Props {
	instanceParams: InstanceClientIdConfig;
	className?: string;
}

/**
 * Which nodes own each shard of every sharded database, as one node's `cluster_status` reports it (harper-pro#1319).
 * Read-only: Fabric manages shard settings. Renders nothing for a role other than super user, a Harper before
 * {@link reportsShardOwners}, or a cluster with no sharded database.
 */
export function ShardOwnershipCard({ instanceParams, className }: Props) {
	const superUser = useInstanceAuth(instanceParams.entityId).user?.role?.permission?.super_user === true;
	const { data: registration } = useQuery({ ...getRegistrationInfoQueryOptions(instanceParams), enabled: superUser });
	const enabled = superUser && reportsShardOwners(registration?.version);
	const query = useQuery({ ...getShardOwnershipQueryOptions(instanceParams), enabled });
	const refresh = () => void query.refetch();

	// Checked before reading `query.data`: a disabled query still hands back what a super user cached.
	if (!enabled) {
		return null;
	}
	if (query.isError) {
		return (
			<ShardCardFrame className={className} refresh={refresh} isFetching={query.isFetching}>
				<div role="alert" className="text-sm text-destructive">
					Couldn't read <code>cluster_status</code>: {describeError(query.error).message}
				</div>
			</ShardCardFrame>
		);
	}
	const report = query.data;
	if (!report || report.databases.length === 0) {
		return null;
	}
	return (
		<ShardCardFrame
			className={className}
			refresh={refresh}
			isFetching={query.isFetching}
			description={
				<>
					Reported by {report.nodeName
						? (
							<>
								node <code>{report.nodeName}</code>
							</>
						)
						: 'the node this connection reaches'}, as it sees the cluster: a listed owner can still be disconnected, and
					a node that has just joined can be missing for a while.
				</>
			}
		>
			<div className="space-y-6">
				{report.databases.map((database) => <DatabaseShards key={database.database} database={database} />)}
			</div>
		</ShardCardFrame>
	);
}

function ShardCardFrame({ className, description, refresh, isFetching, children }: {
	className?: string;
	description?: ReactNode;
	refresh: () => void;
	isFetching: boolean;
	children: ReactNode;
}) {
	return (
		<Card className={className}>
			<CardHeader className="flex flex-row items-start justify-between gap-2">
				<div className="flex-1 min-w-0">
					<CardTitle>Shard ownership</CardTitle>
					{description && <CardDescription>{description}</CardDescription>}
				</div>
				<Button
					type="button"
					variant="ghost"
					size="icon"
					onClick={refresh}
					disabled={isFetching}
					aria-busy={isFetching}
					aria-label={isFetching ? 'Refreshing…' : 'Refresh shard ownership'}
					title={isFetching ? 'Refreshing…' : 'Refresh'}
				>
					<RefreshCw className={cn('h-4 w-4', isFetching && 'animate-spin')} />
				</Button>
			</CardHeader>
			<CardContent>{children}</CardContent>
		</Card>
	);
}

function stateVariant(state: string) {
	if (state === 'available') {
		return 'success';
	}
	return state === 'held' || state === 'quarantined' ? 'destructive' : 'warning';
}

function DatabaseShards({ database }: { database: DatabaseSharding }) {
	const { map, recovery } = database;
	// While recovering with no error, `state` already is the phase, so only a reason adds anything.
	const showRecovery = recovery && recovery.phase !== 'ready' && (recovery.reason || recovery.phase !== database.state);
	return (
		<section aria-label={`Database ${database.database}`} className="space-y-2">
			<div className="flex flex-wrap items-center gap-2">
				<h3 className="font-mono text-sm font-semibold">{database.database}</h3>
				<Badge variant={stateVariant(database.state)}>{database.state}</Badge>
				{map.kind !== 'none' && map.version !== undefined && (
					<span className="text-xs text-muted-foreground">map version {map.version}</span>
				)}
			</div>
			{database.errors.length > 0 && (
				<ul className="list-disc pl-5 text-sm text-destructive">
					{database.errors.map((error, index) => <li key={index}>{error}</li>)}
				</ul>
			)}
			{showRecovery && (
				<p className="text-sm">
					Recovery is <span className="font-medium">{recovery.phase}</span>
					{recovery.reason && <>: {recovery.reason}</>}
				</p>
			)}
			{database.waitingOrigins.length > 0 && (
				<div className="text-sm">
					<p>Origins waiting for a source:</p>
					<ul className="list-disc pl-5">
						{database.waitingOrigins.map((waiting) => (
							<li key={waiting.origin}>
								<code>{waiting.origin}</code>
								{waiting.missingSource && <>: {waiting.missingSource}</>}
							</li>
						))}
					</ul>
				</div>
			)}
			{map.kind === 'installed' && (
				<>
					<ShardTable shards={map.shards} />
					{map.nodesOwningNoSlots.length > 0 && (
						<p className="text-sm">
							<span className="text-muted-foreground">Own no slots:</span>{' '}
							<span className="font-mono">{map.nodesOwningNoSlots.join(', ')}</span>
						</p>
					)}
				</>
			)}
			{map.kind === 'unavailable' && (
				<p className="text-sm text-muted-foreground">
					A shard map is installed, but this report has no readable shard owners.
				</p>
			)}
		</section>
	);
}

function ShardTable({ shards }: { shards: ShardOwnership[] }) {
	return (
		<Table>
			<TableHeader>
				<TableRow>
					<TableHead>Shard</TableHead>
					<TableHead>Slots</TableHead>
					<TableHead>Owners</TableHead>
				</TableRow>
			</TableHeader>
			<TableBody>
				{shards.map((shard) => (
					<TableRow key={shard.shard}>
						<TableCell className="font-mono">{shard.shard}</TableCell>
						<TableCell>{shard.slots.toLocaleString()}</TableCell>
						<TableCell className="font-mono">
							{shard.owners.length > 0
								? shard.owners.join(', ')
								: <span className="font-sans text-muted-foreground">No node assigned</span>}
						</TableCell>
					</TableRow>
				))}
			</TableBody>
		</Table>
	);
}
