import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { ContinueHere } from '@/features/instance/config/agent/ContinueHere';
import {
	AgentInstanceTarget,
	PromptNotRunError,
	useIsWritingToAgent,
	useSendAgentPrompt,
} from '@/integrations/api/instance/agent/agent';
import type { AgentSession, AgentSessionSummary } from '@/integrations/api/instance/agent/agentSession';
import { isUnknownWriteOutcome } from '@/integrations/api/unansweredWrite';
import { describeError } from '@/react-query/queryClient';
import { FormEvent, useId, useRef, useState } from 'react';

/** What was typed, and why it wasn't sent, stay until Harper has it. */
export function PromptForm({ target, session, listed, blocked = false, switchedOff, secondRun, onSend, onSent }: {
	target: AgentInstanceTarget;
	session?: AgentSession;
	listed?: AgentSessionSummary[];
	/** The session takes no request now. The form stays only while it holds something. */
	blocked?: boolean;
	/** The agent takes no request at all now. */
	switchedOff: boolean;
	/** How this request could end up beside another instance's run. Harper doesn't prevent that, so someone must agree. */
	secondRun?: string;
	onSend?: () => void;
	onSent: (sessionId: string) => void;
}) {
	const id = useId();
	const [message, setMessage] = useState('');
	const [continueHere, setContinueHere] = useState(false);
	const sending = useRef(false);
	const { mutate: send, isPending, error } = useSendAgentPrompt();
	const writing = useIsWritingToAgent();
	const canSend = !writing && !blocked && !switchedOff && (continueHere || !secondRun) && message.trim() !== '';

	const onSubmit = (event: FormEvent) => {
		event.preventDefault();
		if (sending.current || !canSend) {
			return;
		}
		sending.current = true;
		onSend?.();
		send({ target, message, session, listed }, {
			onSuccess: ({ sessionId }) => {
				setMessage('');
				setContinueHere(false);
				onSent(sessionId);
			},
			onError: (failure) => {
				if (failure instanceof PromptNotRunError) {
					setMessage('');
				}
			},
			onSettled: () => {
				sending.current = false;
			},
		});
	};

	if (blocked && !message && !error) {
		return null;
	}
	return (
		<form className="flex flex-col gap-2" onSubmit={onSubmit} aria-busy={isPending || undefined}>
			<Label htmlFor={id}>{session ? 'Continue this session' : 'What should the agent do?'}</Label>
			<Textarea
				id={id}
				rows={4}
				autoComplete="off"
				value={message}
				disabled={isPending}
				placeholder={session ? undefined : 'For example: which tables have no index on the fields my queries use?'}
				onChange={(event) => setMessage(event.target.value)}
			/>
			{error && (
				<p role="alert" className="text-sm text-red">
					{isUnknownWriteOutcome(error)
						? session
							? "Studio couldn't confirm whether your request arrived, and it isn't in this session so far. Check the conversation before you send it again, or it may run twice."
							: "Studio couldn't confirm whether your request arrived. Check whether a new session appears in the list before you send it again, or it may run twice."
						: describeError(error).message}
				</p>
			)}
			{blocked
				? message && !isPending && (
					<p className="text-sm text-muted-foreground">
						This session can't take a request right now. What you typed stays here while this session is open.
					</p>
				)
				: secondRun && (
					<ContinueHere label={target.label} checked={continueHere} onChange={setContinueHere}>
						{secondRun}
					</ContinueHere>
				)}
			<div className="flex flex-wrap items-center gap-3">
				<Button type="submit" variant="submit" disabled={!canSend}>
					{session ? 'Send' : 'Start session'}
				</Button>
				<span className="min-w-0 break-words text-sm text-muted-foreground">
					{switchedOff ? `The agent is switched off on ${target.label}` : `Runs on ${target.label}`}
				</span>
			</div>
		</form>
	);
}
