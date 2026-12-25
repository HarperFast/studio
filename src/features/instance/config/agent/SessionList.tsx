import { Timestamp } from '@/components/Timestamp';
import { Button } from '@/components/ui/button';
import { RevealedText } from '@/features/instance/config/agent/RevealedText';
import { SessionStatusBadge } from '@/features/instance/config/agent/SessionStatusBadge';
import { AgentSessionSummary, isStalled } from '@/integrations/api/instance/agent/agentSession';
import { cn } from '@/lib/cn';
import { PlusIcon } from 'lucide-react';

export function SessionList({ sessions, readAt, shared, openId, disabled, onOpen, onNew, onMore }: {
	sessions: AgentSessionSummary[];
	readAt: number;
	shared: boolean;
	openId: string | undefined;
	disabled: boolean;
	onOpen: (sessionId: string) => void;
	onNew: () => void;
	/** Set when Harper may have more than it returned. */
	onMore?: () => void;
}) {
	return (
		<div className="flex min-w-0 flex-col gap-3">
			<Button type="button" variant="defaultOutline" disabled={disabled} onClick={onNew}>
				<PlusIcon />
				New session
			</Button>
			{sessions.length === 0
				? <p className="text-sm text-muted-foreground">No sessions yet.</p>
				: (
					<ul className="flex flex-col gap-1" aria-label="Sessions">
						{sessions.map((session) => (
							<li
								key={session.id}
								className={cn(
									'relative flex min-w-0 flex-col gap-1 rounded-md border p-3 text-sm hover:bg-accent/60',
									session.id === openId ? 'border-primary' : 'border-border',
								)}
							>
								<button
									type="button"
									className="line-clamp-2 text-left after:absolute after:inset-0 after:rounded-md focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-ring"
									aria-current={session.id === openId || undefined}
									disabled={disabled}
									onClick={() => onOpen(session.id)}
								>
									<RevealedText text={session.request || 'No request recorded'} />
								</button>
								<div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
									{/* On a cluster another instance may be running it, which this one can't say. */}
									<SessionStatusBadge status={session.status} stalled={!shared && isStalled(session, readAt)} />
									{session.user && <span className="break-all">{session.user}</span>}
									{session.updatedAt !== undefined && (
										<span className="relative">
											<Timestamp value={new Date(session.updatedAt).toISOString()} format="relative" />
										</span>
									)}
								</div>
							</li>
						))}
					</ul>
				)}
			{onMore && <Button type="button" size="sm" variant="ghost" onClick={onMore}>Show more</Button>}
		</div>
	);
}
