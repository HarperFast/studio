import { RevealedText } from '@/features/instance/config/agent/RevealedText';
import { readToolCall, ToolInputs } from '@/features/instance/config/agent/ToolInputs';
import { MarkdownBody } from '@/features/instance/extensions/content/MarkdownBody';
import type {
	AgentApproval,
	AgentMessage,
	AgentSession,
	AgentToolCall,
} from '@/integrations/api/instance/agent/agentSession';
import { hasEnded } from '@/integrations/api/instance/agent/agentSession';
import { ChevronRightIcon } from 'lucide-react';
import { memo, ReactNode, useLayoutEffect, useRef, useState } from 'react';

function Turn({ from, children }: { from: string; children: ReactNode }) {
	return (
		<article className="flex min-w-0 flex-col gap-1 text-sm" aria-label={from}>
			<h5 className="text-xs font-medium text-muted-foreground">{from}</h5>
			{children}
		</article>
	);
}

function approvalNote(approval: AgentApproval, session: AgentSession): string | undefined {
	if (approval.resolved && !approval.consumed) {
		// The answer is saved apart from the run that acts on it, so a restart in between leaves one without the other.
		return approval.approved
			? 'Approved, not carried out yet. Harper does it when this session next runs.'
			: 'Denied. The agent hears about it when this session next runs.';
	}
	if (approval.resolved) {
		return approval.approved ? 'Approved' : 'Denied';
	}
	return hasEnded(session) ? 'Never answered' : 'Waiting for an answer';
}

function ToolCall({ call, result, note }: { call: AgentToolCall; result?: AgentMessage; note?: string }) {
	const [open, setOpen] = useState(false);
	return (
		<div className="flex min-w-0 flex-col gap-2 rounded-md border p-2">
			<button
				type="button"
				className="flex min-w-0 items-start gap-1.5 text-left text-xs"
				aria-expanded={open}
				onClick={() => setOpen(!open)}
			>
				<ChevronRightIcon className={`mt-px size-3.5 shrink-0 ${open ? 'rotate-90' : ''}`} aria-hidden />
				<span className="min-w-0">
					<RevealedText text={call.name || 'Unnamed tool'} className="font-mono font-medium" />
					<span className="text-muted-foreground">{note ? ` · ${note}` : result ? '' : ' · No result yet'}</span>
				</span>
			</button>
			{open && (
				<>
					<ToolInputs {...readToolCall(call.name, call.arguments)} />
					{result && (
						<div className="flex min-w-0 flex-col gap-1">
							<p className="text-xs font-medium">Result</p>
							<ToolResult content={result.content} />
						</div>
					)}
				</>
			)}
		</div>
	);
}

function ToolResult({ content }: { content: string }) {
	return (
		<div
			className="max-h-96 overflow-y-auto rounded-md border bg-muted/60 p-2 font-mono text-xs leading-relaxed"
			tabIndex={0}
		>
			<RevealedText text={content || 'Nothing'} />
		</div>
	);
}

/** The conversation as Harper stored it. Only the agent's own words are drawn as Markdown; all of it is untrusted. */
export const AgentTranscript = memo(function AgentTranscript({ session }: { session: AgentSession }) {
	const { messages, approvals } = session;
	const scroller = useRef<HTMLDivElement>(null);
	const following = useRef(true);
	useLayoutEffect(() => {
		if (following.current && scroller.current) {
			scroller.current.scrollTop = scroller.current.scrollHeight;
		}
	}, [messages]);

	const called = new Set(messages.flatMap(({ toolCalls }) => toolCalls.map(({ id }) => id)));
	return (
		<div
			ref={scroller}
			role="log"
			aria-label="Conversation"
			tabIndex={0}
			className="flex max-h-[60vh] flex-col gap-4 overflow-y-auto rounded-md border p-3"
			onScroll={({ currentTarget }) => {
				const { scrollHeight, scrollTop, clientHeight } = currentTarget;
				following.current = scrollHeight - scrollTop - clientHeight < 40;
			}}
		>
			{messages.map((message, index) => {
				if (message.role === 'tool' && message.toolCallId && called.has(message.toolCallId)) {
					return null;
				}
				if (message.role !== 'assistant') {
					return (
						<Turn
							key={index}
							from={message.role === 'user' ? 'Request' : message.role === 'tool' ? 'Tool result' : 'Harper'}
						>
							{message.role === 'tool'
								? <ToolResult content={message.content} />
								: <RevealedText text={message.content} />}
						</Turn>
					);
				}
				return (
					<Turn key={index} from="Agent">
						{message.content && <MarkdownBody markdown={message.content} name="the agent's reply" />}
						{message.toolCalls.map((call) => {
							const approval = approvals.find(({ toolCallId }) => toolCallId === call.id);
							return (
								<ToolCall
									key={call.id}
									call={call}
									result={messages.find(({ role, toolCallId }) => role === 'tool' && toolCallId === call.id)}
									note={approval && approvalNote(approval, session)}
								/>
							);
						})}
					</Turn>
				);
			})}
		</div>
	);
});
