# Cluster lifecycle screens

## Cluster RUNNING doesn't mean every instance has settled

Central manager's cluster status means "serviceable", not "every member settled". A scale-up patches the cluster
`RUNNING` once its new members reach `CLONING`, because CM's `waitForInstanceStatus` counts `CLONING` as success. A new
cluster can likewise report `RUNNING` while members are still copying. So the Starting-up and Scaling screens also
derive completion from the instances, in [`allInstancesRunning.ts`](allInstancesRunning.ts):

- **Starting-up** waits for every instance to be running. The admin user must not be created until every member is up.
- **Scaling** waits only until nothing is still in progress. `STOPPED`, `ERROR` and `FAILED` count as at rest, or
  scaling a cluster with a stopped member would never finish.

Both treat a missing or unknown status as still in progress.

Scaling also has a failure state. Central manager marks the cluster `FAILED` when an update task crashes while the
cluster is still `UPDATING`, because a partial update leaves the cluster's shape unknown. Scaling then says the update
didn't finish, links to the instances and points at support. It offers no retry or edit link: central manager's
`assertClusterMutable` refuses any update unless the cluster is `RUNNING` with no `FAILED` instance, so either would end
in a 400 ([HarperFast/studio#1784](https://github.com/HarperFast/studio/issues/1784)).

## A cluster update ends in its workflow, not in the cluster's status

Central manager runs a plan or instance change as a workflow that holds the cluster (`workflowId`) and, when it fails
before the new plans apply, undoes it: the cluster is `RUNNING` again on the plans it had, exactly as after a success.
So neither the Scaling screen nor [`ClusterWorkflowNotice`](components/ClusterWorkflowNotice.tsx) reads the outcome
from the cluster:

- **Scaling** is not done while a workflow holds the cluster. The edit form passes the id of the workflow it started
  (`?workflow=`), and an `UNDONE` read of that one is the failure; a read of it that fails is reported as unknown,
  never as done. Without the id the cluster's last workflow is read instead, and on a central manager that has none
  the instance rule above decides alone.
- **The notice** reports an `UNDONE` update until it is dismissed (per workflow id, in `localStorage`). It says nothing
  for `ABANDONED`: staff can abandon an update after its plans applied, and the customer read doesn't say which.
- **A domain change** that fails on an instance keeps the new list and leaves that instance `FAILED`. The notice shows
  while a named instance is still `FAILED` and re-sends the cluster's own list, which is how central manager repairs it.

## Clone progress is approximate, and only read in a clone status

[`cloneProgress.ts`](cloneProgress.ts) reads `cloneExpectedGb`, `cloneProgressGb`, `cloneProgressAt` and
`cloneStartedAt` only while `isCloning` holds (a hand-kept mirror of CM's `CLONE_STATUSES`):

- CM leaves the fields on the row after the instance reaches `RUNNING`.
- CM stamps them only on entry to `CLONE_READY`, so `CLONE_PENDING` shows a waiting state rather than a previous
  clone's figures.

"Copied" is the new instance's whole-disk usage, and "expected" is the source's usage when the copy started. The ratio
can therefore pass 100% or plateau below it, which is why it is clamped and both figures are labelled `~`.

Both figures are fractional. Host manager reports each instance's usage every 90 seconds, in base-10 GB to four decimal
places
([`monitoringController.js#L421-L423`](https://github.com/HarperDB/host-manager/blob/b4ab9ada5324bde2e26f9b79c9291b7266d091e6/src/controllers/monitoringController.js#L421-L423)),
and central manager stores any growth over 10 MB
([`cloneProgress.js#L75-L80`](https://github.com/HarperFast/central-manager/blob/63bba08b68f26111223d294273af6aaa9ef191bb/src/lib/cloneProgress.js#L75-L80)).
So the caption shows a copy under 1 GB in MB rather than rounding it to `~0 GB`, and hides an amount that would still
read as `~0`. In practice that is the 0 central manager stamps on entry to `CLONE_READY`, which stays until the first
report over 10 MB ([HarperFast/studio#1925](https://github.com/HarperFast/studio/issues/1925)).

There is no "stalled" or "host not reporting" state. Telling those apart needs the host's last report time, which CM
does not expose.

## The cluster card's sync chip comes from central manager

The cluster list reads only the organization response, which doesn't expand instances, and it does no per-card
polling. So the card can't derive sync state from instances the way the Instances page and the Starting-up and
Scaling screens do. It reads the organization response's `clusterSyncSummaries` instead — computed by central manager
and keyed by cluster id ([HarperFast/central-manager#888](https://github.com/HarperFast/central-manager/issues/888)) —
which `buildClusterList` attaches to each list item. A cluster with no entry, or a response without the map, shows no
chip.

The chip reads "Syncing", or "Syncing · ~31%" once every copy has an expected size. The percent is the slowest
member's progress, not the cluster's total bytes: a cluster is synced when its last member is, and a byte total read 50%
with one member not yet started. It deliberately shows no instance count: Studio presents a cluster as one entity.

## A 403 on the cluster route means setup isn't finished

`clusterLayoutRoute` loads the cluster in `beforeLoad`, so a refusal fails the route before any page under it renders.
Central manager answers `GET /Cluster/{id}` with 403 to members who aren't org admins until a new cluster's setup is
finished; its other per-cluster refusals read as 404, so they can't be mistaken for this. The route's
[`ClusterRouteError`](components/ClusterRouteError.tsx) shows "Pending Owner Setup" for a 403 and the generic error
page for anything else. Handle it there, not per page: every page under the route would otherwise need its own check.

The cluster card links a `PROVISIONING` cluster to Starting-up and an `UPDATING` one to Scaling for every viewer, so a
non-admin on a new cluster lands on that message instead of a dead card
([HarperFast/studio#1773](https://github.com/HarperFast/studio/issues/1773)).

## Nothing connects to a cluster before its setup, and setup keeps no earlier connection

Fabric Connect is whoever Harper resolves the central-manager proxy's request to: the proxy forwards no credential, and
Harper answers a credential-less request on its operations socket as its first super user, which until Finish Setup runs
is the provisioning `HDB_ADMIN`, which setup then drops. From Harper 5.4 that request runs instead as a built-in
record-less super user named `local` (HarperFast/harper#3755), before and after the drop; the sealed setup below is
written for that. A token minted for it still verifies after
that, but resolves to a user with no role, so every operation through it answers 403 "not authorized due to role
restrictions", with `User <name> has no role or permissions` naming that user.

A direct connection's token recovery ([`retryExpiredOperationToken.ts`](../../integrations/api/retryExpiredOperationToken.ts))
treats that refusal like an expired token, but only when it names the user the token was minted for. Harper refuses
that user's refresh token too, since the record holding its hash is gone, so recovery re-mints through the proxy for
whichever super user Harper resolves to now, and replays the request once. That covers a user dropped from the Users
page or another client ([HarperFast/studio#1981](https://github.com/HarperFast/studio/issues/1981)).

Before setup, though, Fabric Connect can only connect as the account setup deletes. So the in-cluster pages' guard,
`checkClusterInstanceAuthenticationBeforeLoad`, sends a cluster whose `resetPassword` is still set to its overview, which
routes on to Starting-up or Finish-setup, before it restores or mints any connection.
A `STOPPED` cluster that `isStartBlocked` refuses stays on its overview, which offers no connection.
The setup flow ([`useInstanceResetPasswordMutation`](../../integrations/api/instance/auth/useInstanceResetPasswordMutation.ts))
also forgets the cluster's and its instances' connections (`clusterSignInIds`) first and runs on a fresh direct
client. Otherwise every step would run as the Bearer's account, whatever credentials it presented, because Harper reads
the `Authorization` header before the session cookie. If its own login still falls back to Fabric Connect, it connects
again once `HDB_ADMIN` is gone. If that fails, or still names `HDB_ADMIN` (the proxy can reach an instance the drop has
not replicated to yet), setup finishes signed out instead, and the user connects from the overview.

## Setup on 5.4.0+ seals its writes through the proxy

Harper 5.4.0 runs an operation the client sealed to the cluster's secrets key (`encrypted_operation`,
[HarperFast/harper#4205](https://github.com/HarperFast/harper/pull/4205)), and seals the answer back, so central manager's
Fabric Connect proxy relays ciphertext both ways. On such a cluster Finish Setup no longer needs the provisioning
account's password, which central manager will stop writing for 5.4.0+ hosted clusters once this is deployed
([HarperFast/central-manager#963](https://github.com/HarperFast/central-manager/pull/963)), nor a browser that can reach
the instance directly.

The cluster record decides, in [`sealedSetup.ts`](sealedSetup.ts): a Fabric-hosted cluster whose every live member
reports 5.4.0 or later and carries the same `secretsKeyFingerprint`. The fingerprint is what proves the key exists and
reached each host; without it, asking central manager for the key would create one and restart the members
(`ClusterSecretsKey.js`), in the middle of setup. Anything else keeps the `tempPassword` flow above, and a 5.4.0
prerelease counts as below the floor. The sealed path never reads `tempPassword`. Members that could seal but do
not all carry the key yet get their own message when there is no `tempPassword` either (`clusterKeyPending`): the key is
on its way, not a permission problem.

Every write goes to one member, the leader where the record names one, through
`getInstanceClient({ id: instanceId, forceFabricConnect: true })` as `encrypted_operation`
([`runSealedOperation`](../../integrations/api/instance/sealedOperation.ts), over
[`lib/crypto/sealedOperation.ts`](../../lib/crypto/sealedOperation.ts), whose tests open what it seals with Harper's own
reference client, copied unchanged from v5.4.0), in fields mode: central manager's proxy log shows each request's
`operation`, `role` and `active`, so it records what setup ran, while `username` and `password` travel as sealed values
bound to their place in the operation, and the operation text is bound to the envelope by its hash. The calls are
`list_users`, then `add_user` (or `alter_user` for an admin an earlier attempt created), then
`create_authentication_tokens` with the typed username and password, then `list_users` again and a `drop_user` for every
other super user, then the PATCH. Setup never looks for the provisioning account by name: host-manager gives it a random
one when central manager sends no temporary password, and nothing reports it. The mint comes before the drops and
carries the credentials on purpose: the node checks the password and names that user, so the tokens are the admin's
whatever other super users exist, and a wrong password stops setup while the provisioning account still exists. The
second list must show the new admin as an active super user before anyone is deleted. A credential-free mint would name
the node's first stored super user, which need not be the form's. The proxy itself runs every request as Harper's
record-less `local` principal, so the browser connects afterwards with those tokens directly or not at all
(`establishFabricConnectAuth` with `tokens`): a session through the proxy would be `local`'s, and setup then finishes
signed out rather than report it as the admin's. That connection stays the admin's through token recovery too: a re-mint
through the proxy names whichever super user the node resolves, so `authStore` pins the connection to its token's user
(`subject`) and refuses a re-mint that names anyone else, where an ordinary connection takes whoever the proxy resolves.
Only a claim or a sign-out replaces that connection: an ordinary connect that fails before claiming leaves it alone.

While `resetPassword` is set the cluster has no admin anyone chose to keep, so setup leaves exactly one super user: the
form's. That covers the provisioning account, admins earlier attempts left under other names, inactive ones, and any
super user someone added through the proxy before finishing setup. Users without `super_user` are left alone. Two setups
running at once are not serialized, and Harper's refusal to drop the last active super user does not settle them: it
checks and then deletes, so two drops at once can both pass and leave no admin at all. So setup lists the users again
after the drops and sends the PATCH only once its own admin is the one super user left; otherwise the cluster stays
pending setup and a retry adds the admin again. A drop already past Harper's check when that last list is read can still
land after it; only an atomic check in Harper would close that. The proxy can delete users after setup too, so setup
reads the cluster record afresh before its first write and before each round of drops, and stops if `resetPassword` is
already clear: a form left open must not delete the admin a finished setup kept. A retry sent to a new leader before an
earlier attempt's admin replicated to it can still miss that admin. A sign-out of the cluster stops setup before its
next request, a retried one or a key refetch included, and before the PATCH; a retry resumes from there. The form's own
name, already there, is adopted only if it is an active super user, and `alter_user` sets the typed password; an
`add_user` answering that the name already exists (an earlier attempt's copy arrived after the list) reads the list once
more and adopts it the same way. A `drop_user` answering "does not exist" means another attempt deleted it first. The
node answers a timestamp outside its window with its own clock and an envelope for another key with its fingerprint;
each is retried once, with the offset remembered for the session and the key fetched again. A sealed write that ran but
could not return its result (`executed`), or whose answer could not be read, is reported as an unknown outcome, like an
unanswered write, since the user may have been created or dropped all the same; a sealed read in that state
(`list_users`), or whose request got no sealed answer, is only a failed read, which keeps the text of any plaintext
answer the proxy or node sent instead. A sealed write the node itself answered with 502, 503 or 504 reads as an unknown
outcome too, since Harper answers those when the worker running it exits. A node's plaintext 503 also reads as an
unknown outcome, since the toast cannot tell it from a gateway's, though a refusal before admission ran nothing and is
safe to retry. There is no plaintext fallback: a node without custody or a refused envelope stops setup.

## A read-only connection is direct only, and its allowlist comes from its token

Staff with `cluster:connectReadOnly` and no update right connect through a second kind of Fabric Connect: central
manager mints a scoped token (`sub: scoped-operation`, one hour, no refresh token) whose inline role allows only reads,
and proxies nothing else for them. So the session must reach the instance directly, and `establishFabricConnectAuth`
([`authStore.ts`](../auth/store/authStore.ts)) refuses the proxy fallback for such a token (`isScopedOperationToken`)
rather than routing every operation through a proxy that refuses each one.

Harper's `user_info` names no role for the token's holder: it looks the role up by id, and a scoped token's role exists
only in the token. Studio therefore takes the allowlist from the token's claims (`withScopedTokenRole`,
[`scopedOperationToken.ts`](../auth/scopedOperationToken.ts)), on connect and on reload. Without it every operation gate
reads "no allowlist" and hides every page. The claims are read, not verified: they only decide what Studio shows, and the
instance enforces the scope it signed.

## Setup does not accept `HDB_ADMIN` as the admin's name

It is the setup account's name on every cluster set up with a temporary password, so it is the first one an attacker
tries ([`finishSetupFormSchema.ts`](finishSetupFormSchema.ts), any letter case). Only the setup form refuses it: the
Users page can still add it, and a cluster that already has one keeps it.

## An interrupted setup finishes from the admin it already created

This is the `tempPassword` path; the sealed one resumes as described above.

Central manager's `ResetPasswordUpdater` takes no body and only clears `resetPassword`
([`Cluster.js#L465-L469`](https://github.com/HarperFast/central-manager/blob/63bba08b/src/resources/cluster/Cluster.js#L465-L469)).
So an attempt that got past `drop_user` but not that PATCH leaves the cluster pending setup, with the admin already
created and the temporary password refused. A retry tells that state apart only by Harper's own refusal: the `login`
request itself answering 401. A network error or a 5xx stays an ordinary failure.

From there the form's credentials are tried first, and if they sign in as a super user of that name, only the PATCH is
re-sent. Otherwise setup falls back to Fabric Connect, which is safe only once nothing but that admin is left to resolve
to: setup refuses if the connection names `HDB_ADMIN`, a user who is not a super user, or an admin other than the
form's. It then sets the typed password with `alter_user`, re-sends the PATCH, and signs in directly with the new
password, keeping the Fabric Connect connection only if that sign-in fails. Any attempt that fails, recovery or not, signs the
cluster out again, since setup is still pending; its logout is best effort, so the failure the user sees is the
step's own.

An attempt that stopped after `add_user` but before `drop_user` looks different: the temporary password still signs
in. Setup reads `list_users` as `HDB_ADMIN` before writing. Unlike the sealed path, it only ever drops `HDB_ADMIN`, so it
finishes with the admin an attempt made, never beside it (`existingAdminFor`): the form's name, already an active super
user, is adopted, and a new name beside an earlier attempt's admin is refused and names that admin. An `add_user`
answering "User … already exists" (a copy that arrived after the list) reads the list again and adopts it the same way.
Adopting sets the typed password with `alter_user` as
`HDB_ADMIN`, which still can, and the usual sign-in as the new admin then proves the password. It does not sign in first
to see whether the old password matches: where the sign-in falls back to Fabric Connect, that still resolves to
`HDB_ADMIN` and could not confirm the admin. Then it drops `HDB_ADMIN` and sends the PATCH as usual. It never alters or
drops any other user. A sign-out stops this path as it stops the sealed one (`signOutGuard`): before the first write, the
drop and the PATCH.

## A terminated cluster keeps only its overview and usage

Central manager keeps a terminated cluster's record, so Studio can still open it. `isDeletedCluster`
([`clusterStatuses.ts`](../../config/clusterStatuses.ts)) is the one test for "gone": `TERMINATING`, `TERMINATED` or
`REMOVED`, or `FAILED` with `terminatedAt` (a first build that was rolled back). For such a cluster the overview says it
is gone, and the cluster rail ([`ClusterPageLayout`](components/ClusterPageLayout.tsx)) keeps only Overview, plus Usage
on a managed cluster (a self-hosted one never shows Usage). Scaling (Configuration when self-hosted), Version, Domains
and Instances are hidden, the same way the rail already hides what a member's permissions don't allow. A bookmark to one
of those pages, or to the `/scaling` update screen, redirects to the overview (`redirectAwayFromDeletedCluster`).
So does one to the in-cluster pages (apps, databases, APIs, operations, status, logs and config, for the cluster and for
each instance): their shared guard, `checkClusterInstanceAuthenticationBeforeLoad`, redirects before it checks,
restores or mints any sign-in, so a sign-in remembered from before the termination can't open them or run their loader
against the torn-down host. Nor does the overview check one: `ClusterHome` mounts `useInstanceAuth` only for a live
cluster. Starting-up, where Finish-setup sends a cluster that isn't ready, says the cluster is gone too. It checks for
`FAILED` first, so a rolled-back build still offers Try Again.

A terminated cluster's sign-ins, its own and each instance's (`terminatedClusterSignIns`), are forgotten locally
(`signOutEntitiesLocally`, which posts no logout to the gone hosts) at two points. When Studio's terminate succeeds,
`terminateCluster` takes the instances from the cluster record, read alongside the DELETE or back after it, because the
organization's cluster list doesn't carry them; with neither read it forgets nothing, since it can't tell whether the
cluster was self-hosted. And when any page of a terminated cluster renders, `ClusterLayout` does
it, which covers a terminate done in another tab, by another member or by central manager. It skips `TERMINATING`,
which is not final. Never from a route guard: guards also run on hover preloads, so a hover would delete stored
credentials. A sign-in left behind is not harmless. Each app sign-out posts a logout to every remembered host except
one reached through the Fabric Connect proxy (the root `DESIGN.md` says why), and a stored Basic Auth credential would
stay in localStorage for good.

Since central manager runs a delete as a durable workflow (central-manager#1134), `DELETE /Cluster/:id` answers at
admission with `{ id, workflowId, status: 'TERMINATING' }` and the cluster reads `TERMINATING` until every member has
confirmed its teardown, then `TERMINATED`; an older central manager still answers `{ id, deleted: true }` once the
teardown ran. `terminationStarted` ([`terminateCluster.ts`](../clusters/mutations/terminateCluster.ts)) is the one test
that tells the two apart, so a success toast claims the cluster is gone only on the older answer. A `TERMINATING`
cluster stays in the organization's list (which polls), its card opens the overview, and it leaves the free-plan count
(`organizationUsesFreePlan`) the way a terminated one does, since central manager frees the plan at admission; its hosts
serve until each confirms, so Studio's own terminate logs them out rather than only forgetting them. A delete
that stops leaves the cluster `TERMINATING` with the workflow paused; the overview reads `GET /Cluster/:id/workflow`
([`clusterWorkflow.ts`](queries/clusterWorkflow.ts)) only while the cluster is `TERMINATING` and
[`ClusterDeleteNotice`](components/ClusterDeleteNotice.tsx) names the members that did not confirm. A 404 is a
cluster that never had a workflow, and a 400 a central manager older than the read: both answer null, the notice shows
nothing, and the read is polled only while a workflow holds the cluster (`Cluster.workflowId`), where such an answer is a
passing anomaly. The older contract never writes `TERMINATING`, so it is never read there. The upgrade notice
([`ClusterWorkflowNotice`](components/ClusterWorkflowNotice.tsx)) shares this one read and its key, and neither toasts a
failure: the delete notice says it could not check, and the upgrade notice falls back to its plain state. The read is not
held fresh past its poll, because the upgrade notice reuses the unheld key after a re-run ends.

A self-hosted cluster removed from Fabric is never cleared on render. Its servers may still run, and forgetting their
sign-ins locally would leave their cookie sessions open. Removing one from Studio sends each remembered sign-in's server a
logout the way app sign-out does (`signOutEntities`: one attempt, a 10s timeout, not awaited by the removal, none for a
sign-in reached through the Fabric Connect proxy), and forgets the sign-in without waiting for the answer. So a failed logout still forgets it, and a server unreachable at that moment
keeps its session. Removed elsewhere, its sign-ins stay until an app sign-out logs them out.

None of the hidden pages can do anything there. Central manager's `assertClusterMutable` refuses every update to a cluster
that isn't `RUNNING`, which covers `TERMINATING` too, and once the cluster is `TERMINATED` the instances are torn down,
along with the certificates issued on them. A `TERMINATING` cluster's instances may still serve, while its delete is
paused: that is why an admitted delete sends them a logout (above) and why the guards, not the teardown, are what keep
the pages closed. Nor is anything left to unbind under Domains once the cluster is `TERMINATED`: the delete sets
`clusterId` to null on each of the cluster's domains, so the organization can bind them to another cluster or delete
them. It leaves the cluster's own `domainIds` in place, so a terminated cluster's `domains` still lists them, though
none is bound to it any more.

Before the workflow delete, that unbind was best-effort and ran after the teardown was committed, so a failure was only
logged and a domain it missed stayed bound to the dead cluster, which only support could release: `DELETE /Domain`
refuses a bound domain, and the cluster can no longer change
([`deleteCluster.js#L133-L141`](https://github.com/HarperFast/central-manager/blob/642af5eadfde95cf174d73d04cec468abaf006f2/src/resources/cluster/deleteCluster.js#L133-L141)).
The workflow delete's `releaseDomains` step fails on a domain that stays bound, which pauses the delete before the
cluster reads `TERMINATED`: the overview then shows the paused delete even though every member is gone.

## Custom domains: cert intent is cluster-wide, and certificate progress is polled

`generateDomainCerts` is one flag for the whole cluster. Central manager reads an absent flag on a `domainIds` edit as
unchanged, and stamps the result onto every running instance and the Cluster row, which later expansions read
([HarperFast/central-manager#669](https://github.com/HarperFast/central-manager/pull/669)). So only a bind states it:
an unbind that sent `false` would revoke it for every domain still bound
([HarperFast/studio#1626](https://github.com/HarperFast/studio/issues/1626)).

Nothing pushes certificate progress. Central manager answers the domain change before host manager acts on it; host
manager then upserts a `ChallengeCertificate` row per added domain, and Studio reads progress from that row's
`issueDate` and `inProgress`. The Domains table polls those rows at 5s while one is generating or for three minutes
after a domain change (`watchChallengeCertificates`, which the mutation calls), and once a minute otherwise. A cluster
without the table answers 404, which `getSearchByValue` reads as an empty result, so an idle poll never errors and
nothing else stops it ([HarperFast/studio#1630](https://github.com/HarperFast/studio/issues/1630)).

The Bind selection is page state that outlives its rows, so Bind counts and sends only the ticked domains the current
list still offers for binding (`canBindDomain`, the same predicate that renders the checkbox). A removal takes its row
out of the cached list as soon as it succeeds, rather than when the refetch lands, and Bind waits while one is in flight
([HarperFast/studio#1800](https://github.com/HarperFast/studio/issues/1800)).

## Custom domains: a domain change is built and checked from a fresh read

`PUT /Cluster/{id}` replaces the cluster's whole `domainIds` list, and central manager unbinds every domain the new
list leaves out without checking which cluster that domain is bound to. So callers of `useSetDomainIdsOnCluster` pass
intent (`add`, `remove`), and the mutation builds the list from a fresh read of the cluster and of the organization's
domains, never from what the page last saw: another tab or member may have bound a domain since.

Before sending, it refuses what central manager would refuse, so the user gets a reason instead of a bare 400
([HarperFast/studio#1686](https://github.com/HarperFast/studio/issues/1686)), in
[`describeDomainChangeRefusal.ts`](../clusters/mutations/describeDomainChangeRefusal.ts):

- **The cluster can't change.** Central manager refuses a domain change unless the cluster is `RUNNING` and no instance
  is in its `TRANSITIONING_INSTANCE_STATES`, which include `STOPPED` and `UPDATED`. Studio keeps a copy of that list. A
  status missing from the copy still reaches central manager, whose own refusal is then shown, so the copy must never
  list more than central manager's does. A `FAILED` instance is not refused: a domain change that fails on an instance
  keeps the new list, and sending the list again is what repairs that instance.
- **A domain it touches is refused.** That covers a missing, unverified or foreign-bound domain, and a self-managed
  cluster. Studio refuses rather than drops. Dropping a domain bound elsewhere would unbind it there. Dropping a deleted
  id doesn't help either: Harper resolves a missing id in the `domains` relationship to `undefined`, so central
  manager's own removal loop fails on such a cluster whatever the request carries. A refusal over a domain the cluster
  already lists points at support, since nothing on the page clears it.

Failures stay on the page beside the control, for both domain changes and cluster edits, and the global toast is off
for both mutations. Each mutation reports a real request failure to RUM itself, at mutation level, but not a refusal,
which is Studio declining to send.

## Record locks: the cluster holds the intent, each member holds what it runs

Central manager writes the cluster's `recordLocks` before its background roll starts, and changes a member's own
`recordLocks` only as it hands that member's restart to host manager
([`updateCluster.js`](https://github.com/HarperFast/central-manager/blob/2581925f/src/resources/cluster/updateCluster.js#L992-L1033)).
A roll that fails puts the member it stopped on back to its old value, marks it `FAILED`, returns the rest to `RUNNING`
and the cluster to `RUNNING`. So [`recordLocksState`](recordLocks/recordLocksState.ts) reads a member that disagrees
with the cluster as one the roll hasn't reached: `applying` while the cluster is `UPDATING`, `stopped` once it isn't.
Re-sending the cluster's own value resumes a stopped roll and skips members already done, once every live member is
`RUNNING` again.

Every member can carry the new value while the last one, and the cluster, are still `UPDATING`: the value is stamped
at handover, not when the restart finishes. So a save isn't seen through until the cluster runs again, and the page
keeps polling while the cluster is `UPDATING`, whatever the members say. A roll the page watched (members disagreeing
while the cluster updated) stays applying until the cluster runs, save or not. A page that never saw one doesn't
assume it: an `UPDATING` cluster whose members all match may be running any other update, so it shows On or Off
with the switch disabled until the cluster runs.

The roll's `UPDATING` write starts before the PUT answers, but nothing waits for it, so a read right after a save can
still find the cluster `RUNNING` with members disagreeing, exactly like a stopped roll. The page treats that picture
as the roll starting until it sees the roll, sees a member that isn't `RUNNING` on a `RUNNING` cluster (a change
can't start from that, so the roll already ran and stopped), or `ROLL_START_GRACE_MS` passes, the cluster isn't
updating, and a read requested since the save has been answered (`clusterReadRequestedSince`: when it was requested,
since one that only landed later may predate the save). Without that, a page whose reads all failed would fall back to
the cached cluster from before the save. Those request times are kept for ten minutes per cluster. A stopped roll keeps
polling, slower, so a recovered instance unlocks Try again without a reload. The save is kept in a module-level store
(`pendingRecordLocksSaves`) that the page subscribes to, recorded at mutation level, so a save that settles after the
page was left and opened again still reads as the roll starting rather than offering Try again over it.

`recordLocksBlocker` mirrors only what central manager is certain to refuse, read from the same record: self-hosted, a
cluster that isn't `RUNNING`, no instances, a live member that isn't `RUNNING`, and, when turning on, a member below
5.3.0 or with a version `semver.valid` rejects. A 5.3.0 prerelease is below the floor (`semver.lt`). Turning off has no
version check. Anything else it refuses, such as a maintenance drain, arrives as its own error beside the control.

The setting goes in a PUT of its own: central manager answers 400 when `name`, `regionPlans`, `version`, `domainIds` or
`generateDomainCerts` ride along. `skipGtmWait` may: the confirmation offers it as "Immediate restart", as the version
update does, and central manager then restarts each member without draining it first. On create, `recordLocks` rides
with the rest as an explicit `true` or `false` for a Fabric-hosted cluster on 5.3.0+, and is left out for self-hosted
clusters and versions below 5.3.0 so a box touched before switching away never becomes a 400. Sending `false` matters from `5.4.0-alpha.1` onward (`RECORD_LOCKS_AUTO_MIN_VERSION` in central manager's
`recordLockHomes.js`), where central manager turns record locks on by default unless the request says `false`; the
checkbox therefore starts checked for `5.4.0-alpha.1`+ (`defaultsRecordLocksOn`) and resets to the version's default
when crossing that boundary until the user changes it. While record locks are on, the version picker disables versions below 5.3.0, which
central manager would refuse.

Nothing here can see whether a member runs the LMDB storage engine, where `lock()` doesn't work at all; central manager
doesn't check that either, so the page says it instead.

## Instance CPU and memory come from cluster-wide analytics reads

The CPU and Memory meters on the Instances page's cards cost two requests a minute for the whole cluster, not one
per card. [`getClusterInstanceUsage.ts`](../../integrations/api/instance/status/getClusterInstanceUsage.ts) sends one
`get_analytics` for `resource-usage` (process CPU time per period, in cores) and one for `main-thread-utilization`
(which carries `process.memoryUsage()`, so RSS) through central manager's cluster proxy, each over the last five
minutes. Harper aggregates about once a minute, so polling faster would only repeat the same rows. Each metric is its
own query, so a failure retries only its own fan-out and leaves the other meter up.

Three facts about Harper shape it, verified against a 5.4.3 cluster on stage:

- **Fabric doesn't replicate `hdb_analytics`.** A plain query returns only the node the proxy picked.
  `replicated: true` fans the read out to every peer and merges the rows
  ([`read.ts#L86-L87`](https://github.com/HarperFast/harper/blob/bf042750f1fe0fc4803bf49829114e0395ab826d/resources/analytics/read.ts#L86-L87)); Harper skips the fan-out when the table does replicate, so the flag is
  safe either way.
- **Before 5.2.0 (and 5.1.20 on the 5.1 line), a time-windowed read scanned the metric's whole history**, up to a
  year of rows, because the planner drove it off the `metric` index instead of the primary-key window
  ([harper#1796](https://github.com/HarperFast/harper/issues/1796), fixed at [`read.ts#L203`](https://github.com/HarperFast/harper/blob/bf042750f1fe0fc4803bf49829114e0395ab826d/resources/analytics/read.ts#L203)).
  The fan-out reaches every node, so the read waits until every member's `version` and central manager's
  `reportedVersion` are both on a fixed build (`useClusterInstanceUsage`). That counts stopped and TERMINATING
  members, and TERMINATED ones until the host manager confirms the teardown (`terminationConfirmedAt`,
  [`incomingMsgHandler.js#L474-L487`](https://github.com/HarperFast/central-manager/blob/0a9e4dcf1cffe7778bff6ff916101157e0b0bc58/src/lib/incomingMsgHandler.js#L474-L487)),
  since the cluster GET returns them all
  ([`Cluster.js#L357`](https://github.com/HarperFast/central-manager/blob/0a9e4dcf1cffe7778bff6ff916101157e0b0bc58/src/resources/cluster/Cluster.js#L357)).
  A null `reportedVersion` (set for the length of an upgrade) or an absent one counts as not fixed.
- **Each row's `node` is Harper's hostname, which on Fabric is the instance's `replicationFqdn`** (for example
  `q9l-us-east1-b-1.<cluster>.harperfabric.com`), not its `instanceFqdn`.

CPU is the period-weighted mean of `cpuUtilization` over the window (Harper rounds it to 0.01 cores per cycle, and
cycles alternate between 30 and 90 seconds), divided by the plan's `cpuCores`; it can pass 100% while an instance
bursts. Memory is the newest RSS sample over the plan's `memoryMb`. RSS leaves out the page cache the storage engine
leans on, so it reads lower than the container's own accounting.

Central manager's operation proxy needs update permission on the cluster and logs every call in `ProxiedRequestLog`
([`Cluster.js#L676`](https://github.com/HarperFast/central-manager/blob/0a9e4dcf1cffe7778bff6ff916101157e0b0bc58/src/resources/cluster/Cluster.js#L676), [`#L733`](https://github.com/HarperFast/central-manager/blob/0a9e4dcf1cffe7778bff6ff916101157e0b0bc58/src/resources/cluster/Cluster.js#L733)), so members without it see only each instance's allotment rather than
a poll into a 403. Cards are keyed by instance id, so a usage refresh, a re-sort or a filter that
removes cards above one never remounts it or hands its `InstanceStatusCell` (and that cell's `get_status` poll) to
another instance.

Storage costs no request at all: central manager's cluster GET copies each instance's `usedStorageGb` from its
`InstanceMonitoring` record
([`Cluster.js#L372-L377`](https://github.com/HarperFast/central-manager/blob/0a9e4dcf1cffe7778bff6ff916101157e0b0bc58/src/resources/cluster/Cluster.js#L372-L377)),
which the host manager fills from `xfs_quota` in base-10 GB, the same unit as the `storageGb` quota
([`monitoringController.js#L607-L609`](https://github.com/HarperFast/host-manager/blob/393319c361dd1685bb8ae1b44ea7efbc4831afdc/src/controllers/monitoringController.js#L607-L609)).
It is absent until the first report.

## Update batch size mirrors central manager's admission cap

A version update can roll several instances at a time (`batchSize`). Central manager admits 1 to half
the cluster's RUNNING members, and only 1 on a sharded cluster, because its batches are slices of member order and a
wider one could hold every owner of a shard. [`maxUpdateBatchSize`](updateBatchSize.ts) copies that rule so the picker
offers only values that should pass; central manager decides again when the update starts. **Change both together.**
At 1 Studio sends no `batchSize` ([`batchSizeField`](updateBatchSize.ts)), so a central manager that predates the
field, which strips it, runs the same update it was asked for.
