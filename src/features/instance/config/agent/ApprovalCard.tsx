import { Button } from '@/components/ui/button';
import { ContinueHere } from '@/features/instance/config/agent/ContinueHere';
import { RevealedText } from '@/features/instance/config/agent/RevealedText';
import { readToolCall, ToolInputs } from '@/features/instance/config/agent/ToolInputs';
import type { AgentApproval } from '@/integrations/api/instance/agent/agentSession';
import { ShieldAlertIcon } from 'lucide-react';
import { useId, useMemo, useState } from 'react';

/**
 * One waiting action. It answers only the action it was drawn with, on the instance it was read from, so it must be
 * keyed by instance, session and approval. `placeUnknown`: nothing says this is the instance that asked.
 */
export function ApprovalCard({ label, approval, placeUnknown, disabled, failure, onAnswer }: {
	label: string;
	approval: AgentApproval;
	placeUnknown: boolean;
	disabled: boolean;
	failure?: string;
	onAnswer: (approved: boolean) => void;
}) {
	const headingId = useId();
	const [continueHere, setContinueHere] = useState(false);
	const blocked = disabled || (placeUnknown && !continueHere);
	const call = useMemo(() => readToolCall(approval.toolName, approval.arguments), [approval]);
	const { tooLong } = call;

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
						{call.misleading && (
							<p className="text-sm">
								Part of this may not be what it looks like. A character that doesn't show is drawn as its code, such as
								{' '}
								<mark className="rounded-sm border border-yellow bg-yellow/40 px-1 font-mono text-xs text-foreground">
									U+200B
								</mark>. An input name in quotes has characters that names don't usually have, so the tool may ignore
								it.
							</p>
						)}
						<ToolInputs {...call} />
						<p className="text-sm text-muted-foreground">
							If you approve, it runs on{' '}
							<strong className="font-medium text-foreground">{label}</strong>, with the agent's access and not yours.
						</p>
					</>
				)}
			{placeUnknown && (
				<ContinueHere label={label} checked={continueHere} onChange={setContinueHere}>
					Harper copies sessions between the instances of a cluster, and doesn't record which one asked for this. Your
					answer takes effect on {label}, even if another instance asked.
				</ContinueHere>
			)}
			{failure && <p role="alert" className="text-sm text-red">{failure}</p>}
			<div className="flex flex-wrap gap-2">
				{!tooLong && (
					<Button
						type="button"
						variant="destructive"
						disabled={blocked}
						onClick={() => onAnswer(true)}
					>
						Approve
					</Button>
				)}
				<Button
					type="button"
					variant="defaultOutline"
					disabled={blocked}
					onClick={() =>
						onAnswer(false)}
				>
					Deny
				</Button>
			</div>
		</section>
	);
}
