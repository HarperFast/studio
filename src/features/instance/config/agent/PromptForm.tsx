import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { AgentInstanceTarget, PromptNotRunError, useSendAgentPrompt } from '@/integrations/api/instance/agent/agent';
import type { AgentSession } from '@/integrations/api/instance/agent/agentSession';
import { isUnknownWriteOutcome } from '@/integrations/api/unansweredWrite';
import { describeError } from '@/react-query/queryClient';
import { FormEvent, useId, useRef, useState } from 'react';

/** Starts a session, or continues `session`. What was typed stays until Harper has it. */
export function PromptForm({ target, session, listed, onSent }: {
	target: AgentInstanceTarget;
	session?: AgentSession;
	listed?: string[];
	onSent: (sessionId: string) => void;
}) {
	const id = useId();
	const [message, setMessage] = useState('');
	const sending = useRef(false);
	const { mutate: send, isPending, error } = useSendAgentPrompt();

	const onSubmit = (event: FormEvent) => {
		event.preventDefault();
		if (sending.current || !message.trim()) {
			return;
		}
		sending.current = true;
		send({ target, message, session, listed }, {
			onSuccess: (sentTo) => {
				setMessage('');
				onSent(sentTo);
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
			<div className="flex flex-wrap items-center gap-3">
				<Button type="submit" variant="submit" disabled={isPending || !message.trim()}>
					{session ? 'Send' : 'Start session'}
				</Button>
				<span className="min-w-0 break-words text-sm text-muted-foreground">Runs on {target.label}</span>
			</div>
		</form>
	);
}
