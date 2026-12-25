import { Badge } from '@/components/ui/badge';
import type { AgentSession } from '@/integrations/api/instance/agent/agentSession';
import { ComponentProps } from 'react';

const LABELS: Record<AgentSession['status'], { text: string; variant: ComponentProps<typeof Badge>['variant'] }> = {
	idle: { text: 'Starting', variant: 'outline' },
	running: { text: 'Running', variant: 'outline' },
	awaiting_approval: { text: 'Waiting for approval', variant: 'warning' },
	completed: { text: 'Finished', variant: 'success' },
	aborted: { text: 'Stopped', variant: 'outline' },
	error: { text: 'Failed', variant: 'destructive' },
	unknown: { text: 'Unknown status', variant: 'outline' },
};

/** `stalled`: it reads as under way, but the instance that answered isn't running it. */
export function SessionStatusBadge({ status, stalled }: { status: AgentSession['status']; stalled: boolean }) {
	const { text, variant } = stalled ? { text: 'Not moving', variant: 'warning' as const } : LABELS[status];
	return <Badge variant={variant}>{text}</Badge>;
}
