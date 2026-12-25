# Agent — design notes

Harper's built-in agent (harper `agent/`, its own `agent/DESIGN.md`) from **5.2.0**. This page starts, follows,
answers and stops its sessions. Its settings stay in Config > Overview (studio#2012).

## Every request goes to one named instance

A session's record replicates (`hdb_agent_session` isn't in `NON_REPLICATING_SYSTEM_TABLES`, harper
`resources/databases.ts`), but a run, its lock and its cancel live in the process that started it. On two 5.4.6 nodes:

- an approval one node asked for is also open on the other, and approving it there ran the action **there**;
- a stop sent to a node that isn't running the session marks it stopped (`signalledLiveRun: false`), and the run on the
  other node carries on.

So the page never uses a cluster's own address. It lists the members and reaches each by id, as
[Backups](../backups/DESIGN.md) does. `AgentInstanceTarget` carries the client and the instance's label together, and
every component that reads or writes takes one, so a view can't name one instance and send to another. The view is keyed
by instance and session, and the picker and list are locked while a write is in flight (`useIsWritingToAgent`).

## Where a session ran

Harper doesn't record it. `runInFlight` (5.4+) says only whether the instance that answered is running it. Studio keeps
what it saw in the query cache (`agentSessionPlaceQueryOptions`), with the number of requests and answers at that time
(`countHandoffs`); once there are more, someone may have continued it elsewhere, and the memory is ignored.

- Known to be another instance, and not ended: no Approve, Deny or request, and a button to open it there. No Stop
  either, except while it waits for an approval, when nothing is running it anywhere.
- Unknown, where sessions may be copied: whoever answers an approval must say they are continuing it here. So must
  whoever sends a request to a session that is **stopped**, not yet running or due to start again by itself. Another
  instance may be running it, Harper would start a second run, and each run writes the whole record.
- Stopped, before 5.4: the page still offers a stop here for a few minutes, since someone on another instance may only
  have marked it stopped.
- `sharesSessionsQueryOptions` must see a definite "no" to skip that. A cluster that can't be read counts as shared.
- Not moving, or stopped, on 5.4: the other members are asked **once** whether they run it, not on every poll
  (`runsSessionQueryOptions`). An instance's own page asks too, where Fabric can reach them. The session's state is part
  of the question, so a new state asks again and an older answer is never used.

If Harper starts recording the node, replace this with that field.

## What is sent, and what isn't

- **An answer is for the action on screen.** `resolveApproval` (harper `agent/session.ts`) checks only that the approval
  is open, so `answerApproval` reads the session again first and sends nothing unless the approval is open, unchanged
  (`sameAction`) and the session is waiting. That read and the answer aren't atomic: two people on two nodes can still
  both approve in the same moment. On one node Harper's lock refuses the second.
- **A stopped session's approvals aren't offered.** 5.2 and 5.3 leave them open, and an answer starts the run again. For
  the same reason writes go one at a time, in order (`ONE_AT_A_TIME`): a stop never overtakes the answer before it.
- **An unanswered request or answer is looked for, never repeated** (`findPrompt`, the read after
  `approve_agent_action`). When it can't be found, the form says so and keeps what was typed. What is found could be
  someone else's request in the same words, so it doesn't count as this instance's run. A 409 with `retryable: false` is
  the opposite case: Harper saved the request, so the form is cleared.
- **What was typed or answered stays with the reason it wasn't sent.** The refusal is often the first sign that someone
  else moved the session on, and the read after it takes the form's or the card's reason to exist away. So `PromptForm`
  stays while it holds something, and `SessionView` keeps the answer's failure.
- **A finished or stopped session can start again by itself.** `schedule_followup` keeps a timer in the process that ran
  it, and only a `cancel_agent_run` sent there clears it. A stop from another instance leaves it set. `nextFollowUp` reads its time from the tool's result, and the session is read
  again when it is due. The record keeps the time after a cancel or a restart, so Studio remembers its own cancels
  (`followUpsClearedQueryOptions`) and can't know of others.
- **"Stopped" is what the record says.** A stop that reached no run says that another instance's run may carry on.

## What is read, and when

`list_agent_sessions` answers with every session's whole transcript, and Harper has nothing smaller. So the list is read
when the page opens or gets focus again, on Refresh and after a new session, never on a timer. Listed sessions that may
be moving (`mayBeMoving`) are read one by one, at most `MAX_FOLLOWED` of them, and only a summary of each is kept. Someone
else's new session appears on the next read of the list.

Before 5.4 Harper keeps a tool's result however long it is, so the transcript draws a long one in steps.

A provider may reuse a tool call's id in a later turn, so `pairToolCalls` matches results and approvals by turn, not by id
alone.

## What an approval shows

Everything the agent writes, reads or asks for is untrusted. Its own words go through `MarkdownBody`; the rest is drawn
as text by `RevealedText`, which shows characters that are invisible or change direction as their code points and forces
left-to-right order. An approval's inputs are never cut, folded or scrolled in a box. Inputs too long to draw
(`readToolCall`) can be denied but not approved. Letters that only look alike aren't marked.

## What the page says about access

Only what Harper does: registry tools run as `agent.user`, the default user falls back to super user access while it
doesn't exist, and file, web and debugging tools run with the server's own access (`resolveAgentIdentity`, and
harper `agent/DESIGN.md`). Before 5.4 the settings come from the config file, which a `set_agent_config` doesn't
change, so the page says so.

Studio shows the page to super users only, and should until harper#3152 and harper#3153 are settled. The tools don't run
with the access of whoever asked, and sessions have no owner. A role can be allowed the agent's operations without being a
super user, so the page doesn't say that only super users can reach a session.

## Nothing in a session leaves the page

A transcript can hold records and secrets.

- Datadog names a click after the text clicked, so the page is wrapped in `data-dd-action-name`. Anything drawn in a
  portal is outside that wrapper and needs its own.
- Session reads use `quietErrors`: Datadog collects `console.error`.
- The open session isn't in the URL, which Datadog records, and nothing goes to browser storage.
- The list keeps each session's first 160 characters and drops its transcript (`summarizeAgentSession`).
