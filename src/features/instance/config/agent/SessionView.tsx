import { Loading } from '@/components/Loading';
import { Timestamp } from '@/components/Timestamp';
import { Button } from '@/components/ui/button';
import { AgentTranscript } from '@/features/instance/config/agent/AgentTranscript';
import { ApprovalCard } from '@/features/instance/config/agent/ApprovalCard';
import { PromptForm } from '@/features/instance/config/agent/PromptForm';
import { RevealedText } from '@/features/instance/config/agent/RevealedText';
import { SessionStatusBadge } from '@/features/instance/config/agent/SessionStatusBadge';
import {
	AgentInstanceTarget,
	agentSessionPlaceQueryOptions,
	agentSessionQueryOptions,
	followUpsClearedQueryOptions,
	runsSessionQueryOptions,
	useAnswerAgentApproval,
	useIsWritingToAgent,
	useStopAgentRun,
} from '@/integrations/api/instance/agent/agent';
import {
	AgentSession,
	approvalsToAnswer,
	canPrompt,
	canStop,
	countHandoffs,
	hasEnded,
	isStalled,
	mayOutliveStop,
	nextFollowUp,
} from '@/integrations/api/instance/agent/agentSession';
import { isUnknownWriteOutcome } from '@/integrations/api/unansweredWrite';
import { formatFullTimestamp } from '@/lib/timeText';
import { describeError } from '@/react-query/queryClient';
import { useQueries, useQuery } from '@tanstack/react-query';
import { Loader2Icon, SquareIcon } from 'lucide-react';
import { ReactNode, useEffect, useRef, useState } from 'react';

const STARTING_MS = 6_000;

export function Note({ alert, children }: { alert?: boolean; children: ReactNode }) {
	return (
		<div
			role={alert ? 'alert' : undefined}
			className="flex min-w-0 flex-col items-start gap-2 rounded-md border border-yellow p-3 text-sm"
		>
			{children}
		</div>
	);
}

/** One session, as one instance has it. It must be keyed by both, so nothing typed or asked follows to another. */
export function SessionView({
	target,
	sessionId,
	shared,
	others,
	allReachable,
	isOutOfReach,
	switchedOff,
	justSent,
	modelHelp,
	onOpenOn,
}: {
	target: AgentInstanceTarget;
	sessionId: string;
	/** Harper may have copied this session from another instance. */
	shared: boolean;
	/** The cluster's other instances, where this page can reach them. */
	others: AgentInstanceTarget[];
	/** `others` leaves none out, so together they can rule a run out. */
	allReachable: boolean;
	/** Whether an instance is stopped, failed or no longer in the cluster, as far as anyone knows. */
	isOutOfReach: (entityId: string) => boolean;
	switchedOff: boolean;
	justSent: boolean;
	modelHelp: ReactNode;
	onOpenOn?: (entityId: string, sessionId: string) => void;
}) {
	const [startingUntil, setStartingUntil] = useState(() => justSent ? Date.now() + STARTING_MS : 0);
	const { data: session, error, dataUpdatedAt, refetch } = useQuery(
		agentSessionQueryOptions(target, sessionId, startingUntil),
	);
	const { data: remembered } = useQuery(agentSessionPlaceQueryOptions(sessionId));
	const { data: followUpsCleared } = useQuery(followUpsClearedQueryOptions(target, sessionId));
	const stop = useStopAgentRun();
	const [stopMayHaveMissed, setStopMayHaveMissed] = useState(false);
	const answer = useAnswerAgentApproval();
	const writing = useIsWritingToAgent();
	const section = useRef<HTMLElement>(null);
	const isRead = session !== undefined;
	useEffect(() => section.current?.focus({ preventScroll: true }), [isRead]);
	const stalled = !!session && isStalled(session, dataUpdatedAt);
	const lastPlace = session && remembered?.handoffs === countHandoffs(session) ? remembered : undefined;
	const lostPlace = lastPlace && lastPlace.entityId !== target.entityId && isOutOfReach(lastPlace.entityId);
	const place = lostPlace ? undefined : lastPlace;
	// Asked when a run turns out not to be here: only the instance running it can say so, and only from 5.4. An approval
	// can be waiting while the run that asked for it finishes the other calls of the same turn.
	const askAbout = session?.runInFlight === false
			&& (stalled || session.status === 'aborted'
				|| (session.status === 'awaiting_approval' && place?.entityId !== target.entityId))
		? session
		: undefined;
	const elsewhere = useQueries({
		queries: askAbout ? others.map((other) => runsSessionQueryOptions(other, askAbout, target)) : [],
	});

	if (!session) {
		return error
			? (
				<Note alert>
					<p>This session could not be read from {target.label}: {describeError(error).message}</p>
					<Button type="button" size="sm" variant="defaultOutline" onClick={() => refetch()}>Try again</Button>
				</Note>
			)
			: <Loading text="Loading..." />;
	}

	// A "no" kept from an earlier visit may be older than the run.
	const runsThere = elsewhere.map(({ data, isSuccess, isFetching }) =>
		isSuccess && (data || !isFetching) ? data : undefined
	);
	// Only the first try: an instance that doesn't answer mustn't hold back an approval.
	const asking = elsewhere.some(({ data, isFetching, failureCount }) => isFetching && !data && failureCount === 0);
	const nobodyRunsIt = allReachable && runsThere.length > 0 && runsThere.every((runs) => runs === false);
	const running = others.find((_, index) => runsThere[index]);
	const ranElsewhere = running ?? (place?.entityId === target.entityId ? undefined : place);
	const belongsElsewhere = ranElsewhere !== undefined && (running !== undefined || !hasEnded(session));
	const placeUnknown = shared && place === undefined && !session.runInFlight;
	// A stop still reaches the run of a session another instance has only marked stopped.
	const mayStillRun = shared && !ranElsewhere && !stop.data && mayOutliveStop(session, dataUpdatedAt);
	const mayRunElsewhere = placeUnknown && !nobodyRunsIt && session.status !== 'awaiting_approval';
	const waiting = approvalsToAnswer(session);
	const answered = answer.variables?.approval.id;
	const answeredCardShown = !ranElsewhere && waiting.some(({ id }) => id === answered);
	const answerFailure = answer.error
		? !isUnknownWriteOutcome(answer.error)
			? describeError(answer.error).message
			: answeredCardShown
			? "Studio couldn't confirm whether your answer arrived. If this action is still waiting in a moment, answer it again."
			: "Studio couldn't confirm whether your answer arrived. The conversation shows whether the action was approved or denied."
		: undefined;
	// Where sessions aren't copied, a stop always reached the process that keeps the timer.
	const followUp = shared || session.status !== 'aborted' ? nextFollowUp(session, dataUpdatedAt) : undefined;
	const nextRun = ranElsewhere ? followUp : nextFollowUp(session, dataUpdatedAt, followUpsCleared);
	const mayRunTwice = shared && place?.entityId !== target.entityId
		&& (followUp !== undefined || (!nobodyRunsIt && (session.status === 'aborted' || session.status === 'idle')));
	// Someone's answer may have started a run on another instance after the last read and before the stop.
	const startedBeforeStop = mayRunElsewhere && stop.variables !== undefined
		&& countHandoffs(session) > countHandoffs(stop.variables.session);
	const onSent = () => setStartingUntil(Date.now() + STARTING_MS);
	const onStop = () => {
		// An answer still on its way keeps its place: this stop waits for it.
		if (answer.isError) {
			answer.reset();
		}
		setStopMayHaveMissed(mayRunElsewhere);
		stop.mutate({ target, session });
	};
	const openThere = ranElsewhere && (
		onOpenOn && others.some(({ entityId }) => entityId === ranElsewhere.entityId)
			? (
				<Button
					type="button"
					size="sm"
					variant="defaultOutline"
					disabled={writing}
					onClick={() => onOpenOn(ranElsewhere.entityId, sessionId)}
				>
					Open on {ranElsewhere.label}
				</Button>
			)
			: <p>Open the Agent page of {ranElsewhere.label} to do that.</p>
	);

	return (
		<section ref={section} tabIndex={-1} className="flex min-w-0 flex-col gap-4 outline-none" aria-label="Session">
			<div className="flex items-start justify-between gap-2">
				<div className="flex min-h-9 min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
					<SessionStatusBadge status={session.status} stalled={stalled && !ranElsewhere} />
					{session.user && <span className="break-all">Started by {session.user}</span>}
					{session.updatedAt !== undefined && (
						<Timestamp value={new Date(session.updatedAt).toISOString()} format="relative" />
					)}
					{shared && (
						<span className="break-words">
							{session.runInFlight
								? `Running on ${target.label}`
								: lostPlace
								? `Last ran on ${lastPlace.label}, which can't be reached now`
								: place
								? `Last ran on ${place.label}`
								: "Harper doesn't record which instance ran it"}
						</span>
					)}
				</div>
				{/* Any instance can stop a waiting session, unless the run that asked is still going on another one. */}
				{(canStop(session) || mayStillRun)
					&& !(belongsElsewhere && (running || session.status !== 'awaiting_approval')) && (
					<Button
						type="button"
						size="sm"
						variant="destructiveOutline"
						className="shrink-0"
						disabled={stop.isPending}
						onClick={onStop}
					>
						<SquareIcon />
						{stop.isPending ? 'Stopping…' : mayStillRun ? 'Stop it here too' : 'Stop'}
					</Button>
				)}
			</div>

			<AgentTranscript session={session} />

			{error && (
				<Note alert>
					<p>
						This may be out of date. {target.label} could not be read again: {describeError(error).message}
					</p>
				</Note>
			)}

			{ranElsewhere && belongsElsewhere && (
				<Note>
					<p>
						{session.status === 'awaiting_approval'
							? (
								<>
									{ranElsewhere.label} asked for this approval, so answer it there. An answer sent here would run on
									{' '}
									{target.label} instead.
								</>
							)
							: (
								<>
									{ranElsewhere.label}{' '}
									{hasEnded(session) ? 'is still running this session' : 'is running this session'}. Stop it there: a
									stop sent here only marks it stopped, and the run carries on.
								</>
							)}
					</p>
					{openThere}
				</Note>
			)}

			{!ranElsewhere && session.status === 'running' && !session.runInFlight && (stalled || placeUnknown) && (
				<Note>
					<StalledRun
						label={target.label}
						session={session}
						stalled={stalled}
						maybeElsewhere={mayRunElsewhere}
					/>
				</Note>
			)}
			{!ranElsewhere && session.status === 'idle' && stalled && (
				<Note>
					<p>
						The last request or answer is on{' '}
						{target.label}, but it isn't running this session. Send another request to continue it.
					</p>
				</Note>
			)}

			{!ranElsewhere && waiting.length > 0 && asking && (
				<p role="status" className="text-sm text-muted-foreground">
					Asking the other instances whether one is still running this session…
				</p>
			)}
			{!ranElsewhere && waiting.map((approval) => (
				<ApprovalCard
					key={approval.id}
					label={target.label}
					approval={approval}
					placeUnknown={placeUnknown}
					disabled={writing || asking}
					failure={answered === approval.id ? answerFailure : undefined}
					onAnswer={(approved) => {
						stop.reset();
						answer.mutate({ target, sessionId, approval, approved }, { onSuccess: onSent });
					}}
				/>
			))}
			{/* Its card goes once the action is no longer waiting, which can be why the answer failed. */}
			{answerFailure && !answeredCardShown && (
				<Note alert>
					<p>{answerFailure}</p>
				</Note>
			)}

			{(session.runInFlight || (session.status === 'running' && !stalled)) && (
				<p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
					<Loader2Icon className="size-4 animate-spin" aria-hidden />
					{session.status === 'aborted' ? 'Stopped. Finishing the step it was on…' : 'Working…'}
				</p>
			)}

			{hasEnded(session) && session.lastError && session.status !== 'aborted' && (
				<Note alert>
					<p className="font-medium">
						{session.status === 'error' ? 'This session ended with an error.' : 'Harper left a note on this session.'}
					</p>
					<p>
						Harper's message: <RevealedText text={session.lastError} />
					</p>
					{session.status === 'error' && modelHelp}
				</Note>
			)}

			{followUp !== undefined && (
				<Note>
					{nextRun === undefined
						? (
							<p>
								No follow-up for this session is waiting on {target.label} any more.
								{placeUnknown && ' If another instance ran the session, cancel it there too.'}
							</p>
						)
						: (
							<>
								<p>
									The agent asked Harper to start this session again. Next run: {formatFullTimestamp(new Date(nextRun))}
								</p>
								{session.status === 'aborted' && !placeUnknown && (
									<p>The stop cancelled that only if it was sent to the instance that ran this session.</p>
								)}
								{ranElsewhere
									? (
										<>
											<p>{ranElsewhere.label} ran this session, so only it can cancel that.</p>
											{openThere}
										</>
									)
									: (
										<>
											{placeUnknown && <p>Only a stop sent to the instance that ran this session cancels that.</p>}
											<Button
												type="button"
												size="sm"
												variant="destructiveOutline"
												disabled={writing}
												onClick={onStop}
											>
												{placeUnknown ? `Cancel it on ${target.label}` : 'Cancel it'}
											</Button>
										</>
									)}
							</>
						)}
				</Note>
			)}

			{stop.error && (
				<Note alert>
					<p>
						{isUnknownWriteOutcome(stop.error)
							? "Studio couldn't confirm whether the session was stopped. Its status above was read again since."
							: describeError(stop.error).message}
					</p>
				</Note>
			)}
			{stop.data && !stop.data.stoppedRun && (stopMayHaveMissed || startedBeforeStop)
				&& session.status === 'aborted' && (
				<Note alert>
					<p>
						This session is marked stopped, but {target.label}{' '}
						wasn't running it. If another instance is, that run carries on: open this session on that instance and stop
						it there too.
					</p>
				</Note>
			)}

			<PromptForm
				target={target}
				session={session}
				blocked={!canPrompt(session) || belongsElsewhere}
				switchedOff={switchedOff}
				secondRun={mayRunTwice
					? describeSecondRun(target.label, ranElsewhere?.label, followUp !== undefined)
					: undefined}
				onSend={() => {
					stop.reset();
					answer.reset();
				}}
				onSent={onSent}
			/>
		</section>
	);
}

function describeSecondRun(here: string, there: string | undefined, startsAgain: boolean): string {
	const who = there
		? `${there} ran this session last. If it`
		: "Harper doesn't record which instance ran this session. If another one";
	return startsAgain
		? `${who} starts it again, as the agent asked, while your request runs on ${here}, the two can overwrite each other's messages.`
		: `${who} is still running it, your request starts a second run on ${here}, and the two can overwrite each other's messages.`;
}

function StalledRun({ label, session, stalled, maybeElsewhere }: {
	label: string;
	session: AgentSession;
	stalled: boolean;
	maybeElsewhere: boolean;
}) {
	const certain = session.runInFlight === false;
	return (
		<>
			{stalled && (
				<p>
					{certain ? `This session isn't running on ${label}.` : 'Nothing has changed in this session for a while.'}
					{' '}
					If Harper restarted during the run, the run is gone and the session stays marked as running until you stop it.
				</p>
			)}
			{maybeElsewhere && (
				<p>
					{certain
						? 'Another instance of the cluster may be running it.'
						: "Harper doesn't record which instance of the cluster is running it."}{' '}
					A stop sent to an instance that isn't running it only marks it stopped, and the run carries on.
				</p>
			)}
		</>
	);
}
