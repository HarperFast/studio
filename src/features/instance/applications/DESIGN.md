# Applications — design notes

## Unsaved edits belong to the file, not the path

The editor keeps three things for each path: the file's unsaved edits, in a session-storage buffer
(`EditorFileContent/{entityId}/{path}`, [`editorFileContent`](context/editorFileContent.ts)); its loaded contents, in
the `get_component_file` query; and the text editor's Monaco model, which `keepCurrentModel` keeps after the file is
closed. All three are keyed by path. So anything that changes which file a path names has to update them, or the next
file at that path opens with the last one's text and Save writes it into it (#1934). Every such operation goes through
[`editorPathState`](lib/editorPathState.ts) once the server confirms it:

- **Delete** (the delete modal, the assistant's `dropComponentFile`, the old folder after a folder rename) discards the
  unsaved edits and the cached contents, for the file or for everything under the folder or project. The open file's
  query is emptied rather than removed: its observer would otherwise fetch a file that is gone, into an error toast.
- **Replace** (New File over an existing file, an upload, the destination of a move) discards the unsaved edits, which
  were made to the file that is gone, and resets the cached contents so the old ones aren't handed out while the new
  ones load. New File and uploads do this even when nothing was at the path, which clears edits a delete left behind
  before this was in place.
- **Rename or move** carries the unsaved edits to the new path, as a desktop editor would, and replaces any there. A
  folder rename moves file by file, so the rest of a destination folder keeps its own. The edits are copied once the
  copy at the new path lands, and leave the old path only once its drop is confirmed. An unanswered drop leaves them
  on both paths, so they stay reachable whether or not the old file is gone; a refused one, on the original only.
  Edits typed at the new path while the drop is in flight are newer than the copy, and stay there either way.

All three dispose the Monaco models at the old path, because @monaco-editor/react reuses a path's model as it is and
applies `value` only when it changes. A model still on screen goes a tick after the editor lets go of it, since Monaco
keeps using it while it detaches. They reach Monaco through the loader, so a chunk that deletes files, such as the
assistant's, doesn't pull Monaco in. For the file that is open, `TextEditorView` covers two more gaps:

- It is read-only until the file's contents are known, and while the provider's contents still trail the query after
  a replace. Monaco ignores an undefined `value` and keeps showing the model's last text, and typing into that would
  save it here. The library also keeps an old `onChange` subscribed, and fires it when it writes `value` into a
  read-only editor, so the editor passes one handler for good. That handler reads the open file's setter and the
  read-only state, which are set on commit. The editor subscribes to the query for this, since a reload that brings
  back the text the provider already holds changes nothing else it renders from.
- When its `value` changes to text nobody typed, as when the file is replaced while open or moved edits land on it,
  the library writes it into the model as an undoable edit. The editor then sets the same text with `setValue`, which
  drops the history, so Ctrl+Z can't bring the replaced file back for Save to write. A replacement with the same text
  changes nothing the editor is handed, and its reload can land before the provider even shows the contents missing.
  So `editorPathState` also counts each delete, replace and move away per path (`useReplacementCount`), and the
  editor drops the history once the contents after a counted replacement are loaded, whatever the text. It records
  per model which file and count its history follows, because a model taken back before its disposal keeps its
  history, and the same path on another instance shares the model. Typing, saving, and switching to another file and
  back keep their history; switching instances does not.

Apart from the rename's copy, an operation whose outcome is unknown (an unanswered write) changes nothing, because
discarding edits for a file that may still be there loses work. Call sites run these where an unmount can't skip them:
after an `await`, or in a mutation's own `onSuccess`, which takes the instance from the request because the page can
have moved to another by then. A `mutate()` call's `onSuccess` is dropped once its component unmounts.

Buffers are read and written through the session-storage store (`sessionStorageStore`), which every mounted
`useSessionStorage` on a key renders, so an open editor or the tree's unsaved marker updates at once. Writing to
session storage directly would leave a mounted editor showing the old buffer. The store keeps a write that storage
refuses in memory, so a full storage doesn't lose edits mid-rename. The buffers under a folder are found from what
session storage persisted and from the keys the store holds only in memory (`refusedSessionKeys`).

The assistant's `setComponentFile` tool leaves the buffer alone: it writes to a file the person may be editing, which
is a conflict between two editors rather than a path naming a different file.

## A protected `.env` file can't be renamed or moved

A rename or move copies each file and drops the old path, and from Harper 5.2 the copy of a protected `.env` file
would be its masked rendering: `get_component_file` never returns its values, and `set_component_file` writes whatever
it is sent (#2204). So [`protectedEnvFiles`](lib/protectedEnvFiles.ts) refuses one, or a folder holding one, before
anything is written: the Rename dialog says why and offers no Rename, a drag in the tree is refused with a toast, and a
folder rename checks again in the listing it moves from. In case the tree didn't know, a move reads each `.env` file it
holds before copying anything, so a batch can't move half its files first, and the copy refuses any read that answers
`protected`. Older Harper flags nothing and returns the raw text, so its `.env` files move as before. A
real rename needs a move operation in Harper.

## Saving a file

The editor's save settles in the mutation's own `onSuccess`, from the request alone
([`EditorViewProvider`](context/EditorViewProvider.tsx)), so a save that lands after another file was opened, or after
the page is gone, still does it: it puts what was saved in the file's cached contents, and clears the file's buffer if
the buffer still equals what was saved. `set_component_file` reports neither a size nor a time, so the cached size is
the UTF-8 length of what was written and the time stays unknown until the next read. It cancels any read of the file
first, since a read sent before the save landed would answer with the old contents after it. A save that lands after
sign-out cleared the caches settles nothing.

Every whole-file write of an open file is this save: the text and schema editors call `saveFile`, and the `.env` secrets
view calls `writeFile`, which rejects instead of toasting so its dialog reports the outcome. Saves are tracked per file
in the mutation cache, so another file can be edited and saved while one is in flight, and a remounted page still sees a
save it started. A second save of the same file is refused until the first settles, with a toast when it would have
written something newer.

A rename or move reads a file, copies it and its buffer, then drops it, so a save that lands in between writes to the
file being dropped and clears the buffer the copy needs. Within a tab the two never overlap on an instance
([`editorSaveInterlock`](lib/editorSaveInterlock.ts)): `useRenameFiles` refuses while an editor save is in flight, and
the save refuses while a rename is, each saying why. The Rename dialog and the toolbar's Rename and Restart are disabled
while a save is in flight.

Across the tabs of one browser they wait for each other instead (#1964): neither tab can show what the other is doing,
and a rename that waits for a save copies what was saved. They wait through Web Locks, which every tab of the origin
shares and a closed tab releases. A save holds the instance and its file shared, so saves never wait for each other. A
rename or move holds the instance shared and each path it reads, writes or drops exclusively, so a save of another file
goes ahead. A folder rename holds the instance exclusively from its first move until the old folder is dropped, because
that drop takes every file under it and Web Locks have no lock on a prefix. Once it holds that lock it lists the
folder's files from the instance, since this tab's tree can lack one another tab made. Each takes the instance first and
then its paths in sorted order, all before sending anything, so two tabs can never each hold what the other waits for.
Lock names carry the instance id and the path and nothing more, since any script on the page can list them. The path is
the file the instance resolves it to, without `.` or empty segments ([`plainPath`](lib/plainPath.ts)), so `app/./a.js`
and `app/a.js` take one lock. Harper refuses any file path containing `..` (harper
`v5.4.1:components/operationsValidation.ts:114`), so no lock needs to resolve one.

A write holds its locks until its answer comes back. One that gets no verdict (no response, as after a timeout or a
dropped connection, or a 502, 503 or 504: `isUnansweredWrite`) lets go of them when it fails, though the instance may
still apply it later. A folder rename that starts then can drop the file it writes, or the write can land after the drop
and bring the old folder back holding just that file. So what this section promises about a write assumes the write
was answered.

The other writes of a path hold what a save holds ([`holdForWrite`](lib/holdForWrite.ts), #2176): New File and New
Folder, each file of an upload, the assistant's `setComponentFile` tool, the `.env` view's key writes to a protected
file, and the Scheduled jobs page's rewrite of an app's config file, which holds them through its check that the file is
unchanged. So a folder rename's drop can't take a file another tab made in the folder while the rest moved, once that
write was answered. They wait within a tab too, since Web Locks don't tell one tab from another. An upload holds each
file only while writing it, so a folder rename can land between two of its files, which then end up on either side of
it, neither lost. Like a save, one that waited out a rename onto its path still writes it, over what the rename put
there: New File and an upload asked about overwriting before they waited, not after.

A save waits inside its mutation, so it reads as saving meanwhile. A file rename or move waits under its progress toast,
and a folder rename in its pending dialog. While a rename waits for another tab, or a folder rename lists its files, the
toast's Cancel or closing the dialog gives it up before it writes anything, and this tab's saves go ahead again. Once it
is moving files, the toast's Cancel stops it before its next step, and so does a sign-out of the instance, closing the
Rename dialog, or leaving the page while the dialog is open (#2176); a move dragged in the tree has no dialog to close.
A file it read but hadn't copied stays where it was, one it copied but hadn't dropped is at both paths, and the toast
counts the steps that were done. A folder whose files didn't all move keeps its old folder, and so does one whose
session ended during its last step. An upload's Cancel gives up a write still waiting the same way, and sends none of
the files after it. Closing New File's dialog, or leaving the page, while it asks about overwriting or waits gives up
its write too. A write of any kind whose instance was signed out of while it waited sends nothing, since the next
session's credentials would carry it. The Scheduled jobs page checks again after its re-read. An upload checks each file
against the session it began in, so a sign-out and sign-in between two of its files stops it there, with the error toast
and the rest unsent. New File, a `.env` key write and the Scheduled jobs page's save check against the session the
person clicked in, and take their locks inside their mutation like a save. So one paused for a lost connection holds
nothing meanwhile, and sends nothing if the instance was signed out of before it ran. A save that waited out another
tab's rename of its file still writes the path it was sent for, so the file comes back there with what was saved, beside
the renamed copy, rather than being lost. Without Web Locks (an insecure context, an older browser), or when they refuse
a request (logged with `console.debug`, which RUM doesn't collect), only the tab's own interlock holds, and the other
writes wait for nothing. Another browser can still interleave; closing that needs renames the server makes atomic. So
can three kinds of write that take none of these locks:

- A delete (the delete dialog, the assistant's `dropComponentFile`). Ordering it against another write can't change
  what it takes: a file made in a folder just before the folder is deleted goes with it either way. At worst a file
  deleted during a rename survives under the name the rename gave it.
- A deploy, which replaces a whole application on every node and can run for minutes. With no lock on a prefix it
  would have to hold the instance, and every save in every tab with it, for that long. A rename that overlaps one can
  drop a file the deploy just wrote.
- Creating an application (`add_component`), which writes an application root, and no rename moves or drops one.

## When a deploy is done

Studio deploys with `restart: 'rolling'`. The node that receives the deploy answers once its own part is done and hands
the other nodes to a `restart_service` job, named in the response's `restartJobId` (Harper 4.6+). The deployment record
does not help: only the receiving node writes it, so before Harper 5.4 it reads `success` while that job runs and after
it fails. From 5.4 a rolling deploy whose release Harper certifies reads `rolling_out` until the job ends it `success` or
`partial` (harper `v5.4.0-beta.2:components/operations.ts:1247`); one it does not certify still reads `success`.

So [`deployAndFollowComponent`](../../../integrations/api/instance/applications/deployComponent.ts) follows the job with
`get_job` before the mutation settles ([`restartJob.ts`](../../../integrations/api/instance/applications/restartJob.ts)):

- **A failed job rejects with `DeployRolloutError`.** The release is live on the receiving node; the error and the
  progress panel name each node that did not take it. Its message quotes those nodes' errors, so Datadog withholds it
  like `SSEOperationError`.
- **A job Studio could not follow resolves, as `rollout.state === 'unfollowable'`, and is never reported as success.**
  That covers a job that ended with a result in neither shape below. [`reportDeployOutcome`](modals/reportDeployHealth.ts)
  skips the post-deploy health check for it, because that check reads the one node Studio reaches, which can be healthy
  on the release a rejecting node kept; `reportDeployResult` is the same policy for a caller that does not health-check.
  Any new caller of the deploy mutation reports through one of the two.
- **The job may not be there.** `hdb_job` is a non-replicating system table, so only the receiving node can answer for
  it. Central manager's cluster proxy sends every operation to the first running instance, so over the proxy the deploy
  and its polls reach the same node; a direct connection to a cluster's address can reach another node, which answers
  `[]`. A row missing for 20 seconds counts as `not-found`.
- **Every node's outcome arrives at once.** Harper writes the job's row when it starts and when it ends, never in between.

The job comes in two shapes. Harper 5.4's certified rollout activates the staged release on each other node, and each
certifies it with a canary of its own: `result.activated` on success, `message: { error, activated }` on failure. Older
versions, and a 5.4 deploy whose release was not armed for a canary, run the plain restart: `result.replicated`, where a
node the job could not reach is listed with its error and the job still completes, so that node reads `unconfirmed`.

Canary certification is shown only when the response carries it, which only 5.4+ does. There is no version check on
the deploy path: `registration_info` is denied to a role with an operations allowlist, which is exactly the kind of
role that may be allowed to deploy, so a version gate there would hide the result from it.

## Staging and activation are gated the other way

Stage only (`activate: false`) and Activate (`deployment_id`) are offered only when `registration_info` reads 5.3.0 or
later (`useStagedDeploymentsAvailable`), and an unreadable version offers neither. The difference from certification is
what happens when the guess is wrong: a node older than 5.3.0 accepts `activate: false` as an unknown field and makes
the release live, which is the opposite of what the person asked for. Certification only adds a field to a response.

All three kinds of request are built in one place, [`deployRequestBody`](../../../integrations/api/instance/applications/deployComponent.ts),
because Harper's validator refuses the wrong mix outright: a stage with `restart`, or an activation carrying `package`,
install options or `activate`. A stage succeeds only once every other node confirmed staging it, so a stage restarts
nothing and is reported without a health check. Rollback to a kept release (#1232) is the same activation call.

## Going back needs each node to say it keeps the release

Activating an id a node does not hold answers 404 there, and the activation is recorded `failed`, though the node that
received it has already switched, so the cluster is left split between releases. The records cannot say which
nodes hold what: retention prunes without writing a record, a release deployed from a `file:` directory or made live
before 5.3.0 is never kept, and `origin_node` is the receiving node's host name rather than its node name. So from
5.4.0-alpha.1 the Deployments page asks `list_releases` (`useComponentReleases`), and what is on disk decides the offer
(`releaseOffer`): live on every node offers nothing, live on some offers Activate again, and a node with no copy, or
one that could not answer, disables it and is named with the reason the record can give. One thing outranks the
nodes: while another deploy of the component reads `rolling_out`, a staged release offers no activation, since a
second rolling activation of a different release would run alongside it (`rolloutOfAnother`). Until those records can
be read, nothing is enabled, and the confirmation asks for them again. Harper ends a rollout's record when its job
fails or when the node that received it next boots, so one whose node never returns reads `rolling_out` for good, and
nothing Studio can read tells it from one still running. So the detail also offers "Activate anyway", which overrides
only the rollout: its confirmation leads with a warning naming the rollout and when it started, and a node with no copy
still disables it.

Before 5.4 a staged release keeps the records-based offer, because staging succeeds only once every node confirmed it,
and going back to any other release is not offered: nothing says a node still holds a release it once ran. From 5.4,
when `list_releases` fails nothing is enabled, a stage included, and a role that may not run it is offered no activation
(`denied`, not `unsupported`): retention prunes stages too, without a record. A
failed deploy is offered wherever some node holds it, since it may be live on the node that received it.
`list_releases` is never polled or refetched on focus, since every node walks each kept release's tree to size it.
`useComponentReleases` asks again when the component's newest record starts, ends, or reaches another node, not at each
step of a build (`recordsGeneration`). What the nodes hold also changes without a newer record, as a rollout behind the
newest one finishes or a node joins, so `ActivateRelease` asks once more before it confirms (`useRecheckRelease`). It
decides on the answer that ask read from the cache, since the props reflect it only a render later, and confirms nothing
if the ask fails. An answer being refetched, or whose refetch failed, does not enable an activation.

## Private database copies

Harper 5.3 can run an application on its own copy of some databases (`branchedDatabases`: a list of names, or `true` for
every database except `system`). Harper reads the setting only from the application's root-config entry, and only a
deploy writes it there, through
[`deployRequestBody`](../../../integrations/api/instance/applications/deployComponent.ts): `set_configuration` writes
only `<app>_package` and `<app>_port` into an entry (harper `config/configUtils.ts`, `COMPONENT_PARAM_SUFFIXES`). A
stage sends it too, but Harper keeps it with the staged release and writes it to the entry only when that release is
activated, so a stage leaves the cached setting current. What follows:

- **A package redeploy resends it.** A package deploy replaces the entry whole, so leaving the setting out turns the
  copy off and the application quietly goes back to the shared data. The redeploy form starts from the current
  setting, read from the entry in `get_configuration` ([`useApplicationBranchedDatabases`](hooks/useBranchedDatabases.ts)),
  and when the form doesn't offer the setting it resends the current one as it is. A redeploy by someone who can read
  it waits for a current read, since the last answer can be the very setting a redeploy would undo. Opening the
  dialog re-reads it, because another tab, the CLI or a colleague may have changed it; Studio's own imports, deploys,
  activations and drops invalidate the query once they settle, answered or not, cancelling any read already in
  flight, since one sent before the write would otherwise count as current; a failed read invalidates it too; and a
  read still in flight may be about to change the answer. The toolbar label and the delete warning show the setting
  only while it is current, so neither claims a copy that was just turned off.
- **Unreadable is unknown, never Off.** A super user can read `get_configuration`, and so can a role whose allowlist
  grants it, which Harper's gate 2 admits ([`checkSuperUserOperationAllowed`](../../../hooks/checkOperationPermission.ts)).
  Harper refusing the read (a 403) makes the setting unreadable rather than failed until a read succeeds: it isn't
  retried or toasted, and neither asking again nor a failure of another kind meanwhile undoes it. For anyone who
  can't read it, the private copy dialog says why it can't save, and the redeploy and stage dialogs warn that the
  copy may turn off, unless a version already read and known to predate copies rules one out
  ([`useBranchedDatabasesPossible`](hooks/useBranchedDatabases.ts)): a role that can't read the setting often can't
  read `registration_info` either.
- **A package deploy offers it from 5.3.2, to super users.** 5.3.0 and 5.3.1 accept it on a package deploy and ignore
  it at load (HarperFast/harper#3071), and an unreadable version offers nothing, for the same reason staging isn't
  offered on one.
- **Any other application gets it from a payload deploy, from 5.4.0-alpha.1.** An application made from a template,
  by the assistant, or with `harper deploy` has no package to redeploy. From harper#3505 a payload deploy writes only
  the entry's routing keys and keeps any it isn't sent, so Off is `[]`
  ([`privateCopyToPayloadSetting`](components/PrivateDatabaseCopy/privateCopyValue.ts)); Harper refuses `null` and
  `false`. [`ApplicationPrivateCopyModal`](modals/ApplicationPrivateCopyModal.tsx) packages the application's files as
  they are on the server and deploys them again with the new setting
  ([`deployApplicationFiles`](../../../integrations/api/instance/applications/deployComponent.ts)), which replaces its
  files on every node, so Save waits for the open file to be saved and no save to be in flight. The archive is
  streamed down (`package_component { stream: true }`) and uploaded as multipart, never as base64 in JSON, which holds
  several times the archive in Harper's shared process; and only over a direct connection, because Fabric Connect
  refuses bodies over 2 MB and records each body it relays. A save is confirmed by reading the entry back: a deploy
  whose stream was lost, or whose entry reads differently, is never reported as a success.
- **A release carries its own.** Activating a staged or earlier release can't carry the setting (Harper refuses it),
  and brings back the one that release was deployed with. From 5.4 the deployment record says which, as `routing`
  (HarperFast/harper#4077), and an activation's record carries its release's
  ([`releasePrivateCopy`](../config/deployments/functions/releasePrivateCopy.ts)): `null` keeps the current setting, and
  a record without it, from an older Harper or a deploy that hasn't decided it, is unknown. The deployments table shows
  it in a column only when a record on the page has it, the record's detail shows it, and the activation dialog says
  what the release puts back, or that Studio can't read it. The dialog also shows the current setting to anyone who
  can read it, on 5.3.2 or later.
- **Removing an application leaves the copy on disk, for now or for good.** Studio drops without `restart`. Before
  5.4.0-alpha.2 Harper deletes the copies only on a later drop, so the copy stays and a later application of the same
  name picks it up. From 5.4.0-alpha.2 Harper records the removal it owes and discards the copy by itself once no
  worker has the application loaded, usually after the next restart; a same-name application deployed before then
  still picks it up. The delete dialog words this by the answering node's version, as other version gates do, so a
  cluster mid-upgrade can be worded for its newer nodes; it is neutral when the latest read failed or doesn't parse.
  Harper's `drop_component` answer names "branched database storage" whenever it leaves a copy, and the
  toast shows it.

## A live deploy is sent once

A live (SSE) deploy that gets no event stream goes out again as the buffered POST only when its status proves Harper
never started it: a 4xx. Harper refuses a request before the operation starts (authentication, permissions,
validation) with a 4xx, and answers one it started with a 200 event stream at once. Everything else can follow a deploy
that is already running: a gateway's 5xx after forwarding, a 2xx that is not a stream, a dropped connection, the idle
watchdog firing before headers. Harper's own request-queue 503 never started anything either, but status alone cannot
tell it from a gateway's. So [`onDeployComponentSubmit`](../../../integrations/api/instance/applications/deployComponent.ts)
turns those into `SSEInconclusiveError`, which every deploy caller already answers by checking rather than resending.
`streamOperation` stays neutral: it puts the `status` on `SSEUnsupportedError` and leaves the decision to the caller,
because a read (`get_deployment`) may fall back on anything.

## Who reports a failed deploy

Every caller of [`useDeployComponentMutation`](../../../integrations/api/instance/applications/deployComponent.ts)
shows its own failure. The mutation opts out of the global error toast and reports the failure to RUM itself, with a
mutation-level `console.error` that still runs after the caller unmounts. A new caller has to render or toast the
rejection, or the person sees nothing.

Callers await `mutateAsync` rather than reporting from `mutate()` callbacks, which React Query drops once the caller
unmounts. Following a rollout keeps a deploy pending for up to 30 minutes, so its outcome often lands after the form
or modal that started it is gone. A failure that lands while its progress panel or import form is still on screen is
shown there only; one that lands later goes to a toast, with the deployment record when the failure named one.

## Type acquisition stops at its budget

The editor's type acquisition (`@typescript/ata`) asks jsDelivr for every declaration file in a package's tree at once,
and it keeps reading the imports of files the extra-lib budget has already turned away. So the budget alone limits what
reaches the language worker, not how much is downloaded: one large dependency graph took ~1,000 requests in two seconds,
and the RUM SDK dropped events once its 20 MiB upload queue filled. Every acquisition request therefore goes through
[`createBudgetedFetcher`](components/TextEditorView/harper-language/typeAcquisition.ts), which keeps at most
`MAX_CDN_REQUESTS_IN_FLIGHT` on the network and answers anything still queued with a 503 once the budget is spent.
A slot covers the response body, not just its headers: `fetch` resolves on headers, and the budget is only charged
once ata has read the body, so releasing earlier lets a slow link download far past it. The slots live for the whole
tab, so each request also times out, and a failed one becomes a non-OK response that loses only that file instead of
rejecting ata's whole pass. A replacement for ata's fetch path has to keep all of these.

The budget counts files as well as characters, because the worker's cost is per file. Monaco re-clones the whole
extra-lib set to the worker on every change event, so each file that lands on its own costs a clone of everything
before it. `@mui/icons-material` is ~10,000 one-line declarations, ~2 MB in all: well inside the character budget,
yet one session logged ~14,000 "DataCloneError: … out of memory" errors importing it. `MAX_EXTRA_LIB_FILES_TOTAL`
seals the budget like the character cap does, and accepted files are handed to Monaco in batches
(`EXTRA_LIB_FLUSH_MS`), so a burst of arrivals costs one clone per batch, not one per file.

## Fields a model fills

The schema editor offers `@embed` on a `[Float]` field and `@decide` on a `String`, `Boolean` or `Int`
field ([`DerivedValueEditor`](components/SchemaEditorView/DerivedValueEditor.tsx)), each from the
release that has it, and on any field that already carries one so a misplaced directive can be seen
and removed. The model is chosen from the names in the instance's `models` settings. Only a super
user can read those (`get_configuration`, which also returns every key), and the read is made only
on a Harper that has models. For any other role, and while they load, the name is typed instead. A name the instance doesn't have stays selected and is marked, never dropped.

What the editor refuses is exactly what Harper refuses, because one bad directive fails the whole
schema: see [`derivedFields.ts`](lib/schema/derivedFields.ts). Each rule is one Harper throws, and
the set was run against a live Harper 5.4.0-beta.4: 55 schemas, valid and not, each deployed as its
own app, and Harper loaded exactly the ones the editor accepts. When a rule changes, repeat that
rather than trusting a reading of Harper's source. `confidence` and `decision` have no inputs; they
are kept as written and still validated.

The controls show the errors `validateSchema` already found for the field, so the two can't disagree.
The editor never rewrites what it can't show. A `"""block"""` string is read the way Harper reads
it. Decision values that one per line can't hold (an empty value, a space at either end, a line
break, a block string) are shown as written, for editing as text. Arguments left by a change of
field type (`values` on an `Int` field, say) block Save and get a button that removes only them.

## The assistant can't write a protected `.env` file

From Harper 5.2 a read of a protected `.env` file is a masked rendering of its key names, and `set_component_file`
writes whatever it is sent, so an assistant that reads the file, adds a line and writes it back replaces every value
(#2207). The assistant's `getComponentFile` tool says so beside the masked text, and its `setComponentFile` tool
refuses the write ([`protectedEnvFile`](components/Chat/tools/protectedEnvFile.ts)). Like the `.env` view, it asks the
instance rather than its version: it reads a file whose name Harper protects before writing it, and refuses when the
read answers `protected`. Older Harper flags nothing and returns the raw text, so the write goes ahead as before. A
file the read didn't find is written, since there was nothing to lose; one created between the read and the write is
overwritten, as any write outside the editor can interleave. A read that fails some other way, or that a sign-out of
the instance overtakes, refuses. Both tools read and check a file by its plain name, without `.` or empty segments:
the file the instance resolves the path to, so the protected-name check always sees the real name. The model is told
to ask the person to change the value in the `.env` view, because the assistant has no tool that sets one key: its
tools come from `@harperfast/agent-tools`, which has none. Deleting the file is another matter: `dropComponentFile`
asks the person first, like any delete.

## The log panel follows the whole instance

[`EditorPane`](components/EditorPane.tsx) shows [`LogPanel`](components/LogPanel.tsx) under the open file, with the
Logs page's hook and table. What holds it together:

- **Mounting is what starts the reads.** `useInstanceLogs` fetches on mount, so the panel is mounted only while it is
  open, and closing it stops the poll and aborts the stream. While it is closed, the editor's pane keeps its own
  `bottom`, so nothing about the editor's layout depends on the panel.
- **It never claims to show one application.** Harper tags a line with the component's name only when the line comes
  from the component's own scope logger. On Harper 5.4.6 with the default module loader, lines from the global `logger`,
  errors a resource throws, and unhandled rejections all arrive with no tag; only component-load failures and
  `import { logger } from 'harper'` are tagged. Filtering by tag would hide the errors someone opened the panel for.
- **An instance page streams and reads.** Harper's stream delivers a line once the next one starts (harper v5.4.6
  `utility/logging/readLog.ts:443`), so on a quiet instance the line someone is waiting for stays hidden. The 5-second
  read beside the stream (`pollBesideStream`) shows it. When the stream ends, its lines are dropped once the reads no
  longer reach back to them: nothing says what was written in between, and the panel has no Live switch to resume it.
- **A cluster page only reads.** A replicated `read_log` answers for every node and names each line's, but a stream
  covers just the node that answers it (`readLog.ts:40`), so the panel polls there even on a direct connection.
- **Polling can trail the newest lines.** A buffered read picks its tail assuming 200-byte lines, so a log of shorter
  ones comes back without its latest (harper#4092). The Logs page has the same limit.
