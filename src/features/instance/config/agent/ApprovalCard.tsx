import { Button } from '@/components/ui/button';
import { ContinueHere } from '@/features/instance/config/agent/ContinueHere';
import { RevealedText } from '@/features/instance/config/agent/RevealedText';
import { hasHiddenInputs, isTooLongToDraw, ToolInputs } from '@/features/instance/config/agent/ToolInputs';
import { AgentInstanceTarget, useAnswerAgentApproval } from '@/integrations/api/instance/agent/agent';
import type { AgentApproval } from '@/integrations/api/instance/agent/agentSession';
import { isUnknownWriteOutcome } from '@/integrations/api/unansweredWrite';
import { describeError } from '@/react-query/queryClient';
import { ShieldAlertIcon } from 'lucide-react';
import { useId, useState } from 'react';

/**
 * One waiting action. It answers only the action it was drawn with, on the instance it was read from, so it must be
 * keyed by instance, session and approval. `placeUnknown`: nothing says this is the instance that asked.
 */
export function ApprovalCard({ target, sessionId, approval, placeUnknown, onAnswered }: {
	target: AgentInstanceTarget;
	sessionId: string;
	approval: AgentApproval;
	placeUnknown: boolean;
	onAnswered: () => void;
}) {
	const headingId = useId();
	const [continueHere, setContinueHere] = useState(false);
	const { mutate: answer, isPending, error } = useAnswerAgentApproval();
	const blocked = isPending || (placeUnknown && !continueHere);
	const tooLong = isTooLongToDraw(approval.arguments, approval.toolName);
	const send = (approved: boolean) => answer({ target, sessionId, approval, approved }, { onSuccess: onAnswered });

	return (
		<section className="flex min-w-0 flex-col gap-3 rounded-md border-2 border-yellow p-4" aria-labelledby={headingId}>
			<h4 id={headingId} className="flex items-start gap-2 text-sm font-semibold">
				<ShieldAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
				<span className="min-w-0">
					The agent wants to run{' '}
					{tooLong ? 'a tool' : <RevealedText text={approval.toolName || 'an unnamed tool'} className="font-mono" />}
				</span>
			</h4>
			{tooLong
				? (
					<p className="text-sm">
						This action is too long for Studio to show all of it, so it can't be approved here. You can deny it.
					</p>
				)
				: (
					<>
						{hasHiddenInputs(approval.toolName, approval.arguments) && (
							<p className="text-sm">
								This has characters that don't show on screen. Each is drawn as its code, such as{' '}
								<mark className="rounded-sm border border-yellow bg-yellow/40 px-1 font-mono text-xs text-foreground">
									U+200B
								</mark>.
							</p>
						)}
						<ToolInputs args={approval.arguments} />
						<p className="text-sm text-muted-foreground">
							If you approve, it runs on{' '}
							<strong className="font-medium text-foreground">{target.label}</strong>, with the agent's access and not
							yours.
						</p>
					</>
				)}
			{placeUnknown && (
				<ContinueHere label={target.label} checked={continueHere} onChange={setContinueHere}>
					Harper copies sessions between the instances of a cluster, and doesn't record which one asked for this. Your
					answer takes effect on {target.label}, even if another instance asked.
				</ContinueHere>
			)}
			{error && (
				<p role="alert" className="text-sm text-red">
					{isUnknownWriteOutcome(error)
						? "Studio couldn't confirm whether your answer arrived. If this action is still waiting in a moment, answer it again."
						: describeError(error).message}
				</p>
			)}
			<div className="flex flex-wrap gap-2">
				{!tooLong && (
					<Button
						type="button"
						variant="destructive"
						disabled={blocked}
						onClick={() => send(true)}
					>
						Approve
					</Button>
				)}
				<Button
					type="button"
					variant="defaultOutline"
					disabled={blocked}
					onClick={() =>
						send(false)}
				>
					Deny
				</Button>
			</div>
		</section>
	);
}
