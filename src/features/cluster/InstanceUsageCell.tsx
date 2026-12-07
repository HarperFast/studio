import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Instance } from '@/integrations/api/api.patch';
import { cn } from '@/lib/cn';
import type { ReactNode } from 'react';
import { InstanceUsage, USAGE_WINDOW_MINUTES } from './useClusterInstanceUsage';

const WARNING_PERCENT = 80;
const CRITICAL_PERCENT = 95;

/** Fill and track are steps of one hue, so the severity reads across the whole bar. */
function meterTone(percent: number) {
	if (percent >= CRITICAL_PERCENT) {
		return { fill: 'bg-destructive', track: 'bg-destructive/25' };
	}
	if (percent >= WARNING_PERCENT) {
		return { fill: 'bg-warning', track: 'bg-warning/25' };
	}
	// Primary is too dark to read on the dark row (1.6:1); violet-400 clears 3:1 there.
	return { fill: 'bg-primary dark:bg-violet-400', track: 'bg-primary/20 dark:bg-violet-400/25' };
}

export function formatPercent(percent: number) {
	return `${percent < 10 ? percent.toFixed(1) : Math.round(percent)}%`;
}

/** MiB-based but labelled MB and GB, like the table's Memory column and how memory is sold. */
export function formatMemory(bytes: number) {
	const mib = bytes / (1024 * 1024);
	return mib < 1024 ? `${Math.round(mib)} MB` : `${Number((mib / 1024).toFixed(1))} GB`;
}

function formatCores(cores: number) {
	const rounded = Number(cores.toFixed(2));
	return `${rounded} ${rounded === 1 ? 'core' : 'cores'}`;
}

function UsageMeter({ label, percent, detail }: { label: string; percent: number; detail: string }) {
	const { fill, track } = meterTone(percent);
	const text = formatPercent(percent);
	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<div
					role="meter"
					aria-label={label}
					aria-valuemin={0}
					aria-valuemax={100}
					aria-valuenow={Math.min(Math.round(percent), 100)}
					aria-valuetext={`${text}, ${detail}`}
					className="flex items-center gap-2"
				>
					<div className={cn('h-1 w-14 shrink-0 overflow-hidden rounded-full', track)}>
						<div className={cn('h-full rounded-full', fill)} style={{ width: `${Math.min(percent, 100)}%` }} />
					</div>
					<span className="tabular-nums">{text}</span>
				</div>
			</TooltipTrigger>
			<TooltipContent>{detail}</TooltipContent>
		</Tooltip>
	);
}

function Unavailable({ reason }: { reason: string }) {
	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<span className="text-muted-foreground">
					<span aria-hidden="true">—</span>
					<span className="sr-only">{reason}</span>
				</span>
			</TooltipTrigger>
			<TooltipContent>{reason}</TooltipContent>
		</Tooltip>
	);
}

function Loading() {
	return (
		<span className="block h-1 w-14 animate-pulse rounded-full bg-muted">
			<span className="sr-only">Loading usage</span>
		</span>
	);
}

function formatGb(gb: number) {
	return `${Number(gb.toFixed(gb < 10 ? 2 : 1))} GB`;
}

function pluralize(count: number, noun: string) {
	return `${count} ${count === 1 ? noun : `${noun}s`}`;
}

/**
 * Two lines that fit the height the row's sign-in buttons already give it: the reading, then what it is
 * measured against.
 */
function ResourceCell({ children, detail }: { children: ReactNode; detail: ReactNode }) {
	return (
		<div className="flex flex-col">
			<div className="leading-5">{children}</div>
			<div className="text-xs leading-4 whitespace-nowrap text-muted-foreground tabular-nums">{detail}</div>
		</div>
	);
}

/**
 * The storage the host manager last reported, from `xfs_quota` in base-10 GB like `storageGb` itself, or undefined
 * before its first report.
 */
export function reportedStorageGb(instance: Instance) {
	const used = instance.usedStorageGb;
	return typeof used === 'number' && Number.isFinite(used) ? used : undefined;
}

export function InstanceStorageCell({ instance }: { instance: Instance }) {
	const total = instance.storageGb;
	const used = reportedStorageGb(instance);
	if (total === undefined) {
		return used === undefined ? <Unavailable reason="Storage isn’t reported for this instance" /> : formatGb(used);
	}
	if (used === undefined) {
		return (
			<ResourceCell detail={`${total} GB`}>
				<Unavailable reason="Storage use isn’t reported yet" />
			</ResourceCell>
		);
	}
	const detail = `${Number(used.toFixed(2))} of ${total} GB`;
	return (
		<ResourceCell detail={detail}>
			{total > 0 ? <UsageMeter label="Storage used" percent={(used / total) * 100} detail={`${detail} used`} /> : null}
		</ResourceCell>
	);
}

function cpuAllotment(instance: Instance) {
	return [
		instance.cpuCores === undefined ? undefined : pluralize(instance.cpuCores, 'core'),
		instance.threads === undefined ? undefined : pluralize(instance.threads, 'thread'),
	].filter(Boolean).join(' · ');
}

function CpuReading({ instance, usage }: { instance: Instance; usage: InstanceUsage }) {
	if (usage.kind === 'loading') {
		return <Loading />;
	}
	if (usage.kind === 'unavailable') {
		return <Unavailable reason={usage.reason} />;
	}
	if (usage.cpuCoresUsed === undefined) {
		return <Unavailable reason={`No CPU samples in the last ${USAGE_WINDOW_MINUTES} minutes`} />;
	}
	const used = formatCores(usage.cpuCoresUsed);
	if (usage.cpuPercent === undefined) {
		return <span className="tabular-nums">{used}</span>;
	}
	return (
		<UsageMeter
			label="CPU"
			percent={usage.cpuPercent}
			detail={`${used} of ${formatCores(instance.cpuCores!)}, averaged over the last ${USAGE_WINDOW_MINUTES} minutes`}
		/>
	);
}

/** `usage` is undefined where usage isn't shown at all (no permission to read it), leaving the allotment. */
export function InstanceCpuCell({ instance, usage }: { instance: Instance; usage: InstanceUsage | undefined }) {
	const allotment = cpuAllotment(instance);
	if (!usage) {
		return allotment;
	}
	return (
		<ResourceCell detail={allotment}>
			<CpuReading instance={instance} usage={usage} />
		</ResourceCell>
	);
}

function MemoryReading({ instance, usage }: { instance: Instance; usage: InstanceUsage }) {
	if (usage.kind === 'loading') {
		return <Loading />;
	}
	if (usage.kind === 'unavailable') {
		return <Unavailable reason={usage.reason} />;
	}
	if (usage.rssBytes === undefined) {
		return <Unavailable reason={`No memory samples in the last ${USAGE_WINDOW_MINUTES} minutes`} />;
	}
	const used = formatMemory(usage.rssBytes);
	if (usage.memoryPercent === undefined) {
		return <span className="tabular-nums">{used}</span>;
	}
	return (
		<UsageMeter
			label="Memory used"
			percent={usage.memoryPercent}
			detail={`${used} of ${formatMemory(instance.memoryMb! * 1024 * 1024)} resident in Harper’s process`}
		/>
	);
}

/** `usage` is undefined where usage isn't shown at all (no permission to read it), leaving the allotment. */
export function InstanceMemoryCell({ instance, usage }: { instance: Instance; usage: InstanceUsage | undefined }) {
	const total = instance.memoryMb === undefined ? undefined : formatMemory(instance.memoryMb * 1024 * 1024);
	if (!usage) {
		return total;
	}
	const detail = usage.kind === 'measured' && usage.rssBytes !== undefined && total
		? `${formatMemory(usage.rssBytes)} of ${total}`
		: total;
	return (
		<ResourceCell detail={detail}>
			<MemoryReading instance={instance} usage={usage} />
		</ResourceCell>
	);
}
