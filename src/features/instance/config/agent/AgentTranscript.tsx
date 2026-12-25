import { Button } from '@/components/ui/button';
import { RevealedText } from '@/features/instance/config/agent/RevealedText';
import { readToolCall, ToolInputs } from '@/features/instance/config/agent/ToolInputs';
import { MarkdownBody } from '@/features/instance/extensions/content/MarkdownBody';
import {
	AgentApproval,
	AgentMessage,
	AgentSession,
	AgentToolCall,
	hasEnded,
	pairToolCalls,
} from '@/integrations/api/instance/agent/agentSession';
import { ChevronRightIcon } from 'lucide-react';
import { memo, ReactNode, useLayoutEffect, useMemo, useRef, useState } from 'react';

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

function ToolCall({ call, result, note, onToggle }: {
	call: AgentToolCall;
	result?: AgentMessage;
	note?: string;
	onToggle: () => void;
}) {
	const [open, setOpen] = useState(false);
	const inputs = useMemo(() => open && readToolCall(call.name, call.arguments), [open, call]);
	return (
		<div className="flex min-w-0 flex-col gap-2 rounded-md border p-2">
			<button
				type="button"
				className="flex min-w-0 items-start gap-1.5 text-left text-xs"
				aria-expanded={open}
				onClick={() => {
					onToggle();
					setOpen(!open);
				}}
			>
				<ChevronRightIcon className={`mt-px size-3.5 shrink-0 ${open ? 'rotate-90' : ''}`} aria-hidden />
				<span className="min-w-0">
					<RevealedText text={call.name || 'Unnamed tool'} className="font-mono font-medium" />
					<span className="text-muted-foreground">{note ? ` · ${note}` : result ? '' : ' · No result yet'}</span>
				</span>
			</button>
			{inputs && (
				<>
					<ToolInputs {...inputs} />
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

/** Before 5.4 Harper keeps a tool's result however long it is, and drawing all of it can stall the page. */
const RESULT_STEP = 50_000;

function ToolResult({ content }: { content: string }) {
	const [shown, setShown] = useState(RESULT_STEP);
	// Half of a pair would be drawn as a hidden character.
	const end = /[\uD800-\uDBFF\r]/.test(content[shown - 1] ?? '') ? shown - 1 : shown;
	return (
		<div
			className="max-h-96 overflow-y-auto rounded-md border bg-muted/60 p-2 font-mono text-xs leading-relaxed"
			tabIndex={0}
		>
			<RevealedText text={content.slice(0, end) || 'Nothing'} />
			{content.length > end && (
				<div className="mt-2 flex flex-wrap items-center gap-2 border-t pt-2 font-sans">
					<p>
						This is the first {end.toLocaleString()} of {content.length.toLocaleString()} characters.
					</p>
					<Button type="button" size="sm" variant="defaultOutline" onClick={() => setShown(shown + RESULT_STEP)}>
						Show more
					</Button>
				</div>
			)}
		</div>
	);
}

/** The conversation as Harper stored it. Only the agent's own words are drawn as Markdown; all of it is untrusted. */
export const AgentTranscript = memo(function AgentTranscript({ session }: { session: AgentSession }) {
	const { messages } = session;
	const scroller = useRef<HTMLDivElement>(null);
	const following = useRef(true);
	useLayoutEffect(() => {
		if (following.current && scroller.current) {
			scroller.current.scrollTop = scroller.current.scrollHeight;
		}
	}, [messages]);

	const { results, approvals, paired } = pairToolCalls(session);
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
				if (paired.has(message)) {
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
							const approval = approvals.get(call);
							return (
								<ToolCall
									key={call.id}
									call={call}
									result={results.get(call)}
									note={approval && approvalNote(approval, session)}
									onToggle={() => {
										// The next message would scroll away what is being read.
										following.current = false;
									}}
								/>
							);
						})}
					</Turn>
				);
			})}
		</div>
	);
});
