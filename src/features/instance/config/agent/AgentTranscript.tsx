import { Button } from '@/components/ui/button';
import { RevealedText } from '@/features/instance/config/agent/RevealedText';
import { readToolCall, ToolInputs } from '@/features/instance/config/agent/ToolInputs';
import { MarkdownBody } from '@/features/instance/extensions/content/MarkdownBody';
import {
	AgentApproval,
	AgentMessage,
	AgentSession,
	AgentToolCall,
	closedByStop,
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

function approvalNote(approval: AgentApproval, result: AgentMessage | undefined, session: AgentSession): string {
	if (closedByStop(approval, result)) {
		return 'Never answered: the session was stopped';
	}
	if (approval.resolved && !approval.consumed) {
		// The answer is saved apart from the run that acts on it, so a restart in between leaves one without the other.
		return !approval.approved
			? 'Denied. The agent hears about it when this session next runs.'
			: session.runInFlight === undefined
			// Before 5.4 Harper marks an action as carried out only once it has ended.
			? 'Approved. Harper has no result yet: it may still be running, or it runs when this session is continued.'
			: 'Approved, not carried out yet. Harper does it when this session next runs.';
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
	onToggle: (open: boolean) => void;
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
					onToggle(!open);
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

function isAtEnd({ scrollHeight, scrollTop, clientHeight }: HTMLElement): boolean {
	return scrollHeight - scrollTop - clientHeight < 40;
}

/** For a reply that can't be drawn as Markdown. */
const drawAsText = (text: string) => <RevealedText text={text} />;

/** The conversation as Harper stored it. Only the agent's own words are drawn as Markdown; all of it is untrusted. */
export const AgentTranscript = memo(function AgentTranscript({ session }: { session: AgentSession }) {
	const { messages } = session;
	const scroller = useRef<HTMLDivElement>(null);
	const content = useRef<HTMLDivElement>(null);
	const following = useRef(true);
	const lastTop = useRef(0);
	useLayoutEffect(() => {
		// Not when a message arrives: a reply is read off the page's thread, and drawn a moment later.
		const observer = new ResizeObserver(() => {
			const box = scroller.current;
			if (box && following.current) {
				box.scrollTop = box.scrollHeight;
			}
		});
		observer.observe(content.current!);
		return () => observer.disconnect();
	}, []);

	const { results, approvals, paired } = pairToolCalls(session);
	return (
		<div
			ref={scroller}
			role="log"
			aria-label="Conversation"
			tabIndex={0}
			className="max-h-[60vh] overflow-y-auto rounded-md border p-3"
			onScroll={({ currentTarget }) => {
				// The content may have grown since the scroll that this reports, so only a scroll up is a reader's.
				following.current = isAtEnd(currentTarget)
					|| (following.current && currentTarget.scrollTop >= lastTop.current);
				lastTop.current = currentTarget.scrollTop;
			}}
		>
			<div ref={content} className="flex flex-col gap-4">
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
							{message.content && (
								<MarkdownBody markdown={message.content} name="the agent's reply" drawAsText={drawAsText} />
							)}
							{message.toolCalls.map((call) => {
								const approval = approvals.get(call);
								const result = results.get(call);
								return (
									<ToolCall
										key={call.id}
										call={call}
										result={result}
										note={approval && approvalNote(approval, result, session)}
										onToggle={(open) => {
											if (open) {
												// The next message would scroll away what is being read.
												following.current = false;
											} else {
												requestAnimationFrame(() => {
													following.current ||= !!scroller.current && isAtEnd(scroller.current);
												});
											}
										}}
									/>
								);
							})}
						</Turn>
					);
				})}
			</div>
		</div>
	);
});
