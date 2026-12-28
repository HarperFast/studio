# Studio Design Notes

This file collects architecture and design notes for studio that aren't otherwise discoverable from code or commit history. Future agents (and humans) should read this before making non-trivial changes.

## Active design documents

- [`src/features/instance/log/MAP.md`](src/features/instance/log/MAP.md) — navigation index for log inspection, transport, and context behavior.
- [`src/features/instance/log/DESIGN.md`](src/features/instance/log/DESIGN.md) — the inbound bookmark URL (`?log=`) that opens Logs on one entry: what it accepts and drops, the bounded and cancellable read it starts, what a stale link shows, why it carries no address or credential, and that nothing builds one yet.

- [`src/features/organizations/DESIGN.md`](src/features/organizations/DESIGN.md) — shared organization target policy, switch destinations, and account-menu behavior.

- [`src/features/clusters/DESIGN.md`](src/features/clusters/DESIGN.md) — cluster list lifecycle classification, optional metadata and notification scope, where a saved cluster draft reopens, and when the cluster form may terminate a cluster.

- [`src/features/cluster/DESIGN.md`](src/features/cluster/DESIGN.md) — when the Starting-up and Scaling screens may report done, how clone progress is read, where the cluster card's sync chip gets its data, how custom-domain cert intent, certificate progress and the Bind selection work, why a domain change is built from a fresh read, why nothing connects to a cluster before its setup, how an interrupted setup finishes, which pages a terminated cluster still opens, how a delete that central manager runs as a workflow is told from a finished one and reported when it stops, when its sign-ins are forgotten, and why the update batch-size cap must change with central manager's.

- [`src/features/instance/databases/DESIGN.md`](src/features/instance/databases/DESIGN.md) — when the browse grid may show its spinner, why a table without a primary key can't be listed, why a filtered list pages without a count, why Export CSV writes the file in the browser instead of asking Harper for `text/csv`, where columns for undeclared properties come from, why a filter no index can answer asks first, why an import job Studio stopped following reads as outcome unknown, and why a vector search starts from a stored vector or from text, never a pasted vector.

- [`src/features/instance/applications/DESIGN.md`](src/features/instance/applications/DESIGN.md) — what happens to a path's unsaved edits, loaded contents and Monaco model when its file is deleted, replaced or moved; how an editor save settles after the page is gone, one file at a time, and how saves, renames and the editor's other writes wait for each other across tabs; when a rolling deploy is done: following its restart job, and why a job Studio can't follow is never a success; and when a live deploy may be sent again; why a redeploy resends an application's private database copy setting, how an application without a package gets one from a payload deploy, and why an unreadable setting is unknown rather than Off; why type acquisition stops requesting declarations once its budget is spent.
- [`src/features/instance/extensions/DESIGN.md`](src/features/instance/extensions/DESIGN.md) — where component pages and a cluster's tab focus come from, what Studio trusts in them, how a page's requests are held to what it declared, and how a cluster preset is set up after the first sign-in.
- [`src/features/instance/config/backups/DESIGN.md`](src/features/instance/config/backups/DESIGN.md) — why every backup request goes to one node and the same one, who may use it, what a backup's size and id mean, and what a purge's confirmation can and can't promise.
- [`src/features/instance/config/deployFromGitHub/DESIGN.md`](src/features/instance/config/deployFromGitHub/DESIGN.md) — why Deploy from GitHub writes exactly what `harper deploy setup=true provider=github-actions` writes and only creates, why its floor is 5.3.0-beta.3, how its status is a planned rerun, and what the workflow it hands out leaves out of create-harper's.
- [`src/features/instance/config/previews/DESIGN.md`](src/features/instance/config/previews/DESIGN.md) — why PR previews need 5.4.0-alpha.2, where the audience comes from, how a private repository's token is sealed, and why a drop replicates from any page of a cluster.
- [`src/features/instance/config/roles/DESIGN.md`](src/features/instance/config/roles/DESIGN.md) — why the role editor's JSON text is the only source of truth, what forces the JSON view, and what Save changes on purpose.
- [`src/features/instance/config/scheduledJobs/DESIGN.md`](src/features/instance/config/scheduledJobs/DESIGN.md) — why a job's last run comes from `system.hdb_scheduler_state` only from 5.4.0-beta.1 and from Harper's log before it, where Harper's own load error is and isn't logged, how Studio checks a job the way Harper does, and how an edit keeps the rest of the config file.
- [`src/features/instance/config/waf/DESIGN.md`](src/features/instance/config/waf/DESIGN.md) — who may manage the firewall and why a cluster super user is enough, why its mode can be set but not shown, and what a rule edit must carry over that the form can't show.
- [`src/router/DESIGN.md`](src/router/DESIGN.md) — why a failed route load is reported and shown only by its route, why a preload still toasts, and which routes other systems link to and so must never move without a redirect.

- [`docs/status-redesign.md`](docs/status-redesign.md) — port of analytics-viz visualizations + spec system into the instance Status tab. Covers: 8-tab IA, the data-path adapter (no SQL — `get_analytics` only), the Jobs tab's own poll and permission gate, bucket-by-window clamps, chart-surface CSS tokens, feature-flag rollback, testing strategy. Read before touching `src/features/instance/status/**`.

## API explorer (the instance/cluster "APIs" tab)

The `/apis` route is a **custom, in-house API explorer** ([`src/features/instance/apis/explorer/`](src/features/instance/apis/explorer/)) — it replaced the previous `swagger-ui-react` embed. Read before touching `src/features/instance/apis/**`.

- **Spec source**: the target instance's own OpenAPI doc, fetched at runtime from `GET /api/openapi/rest` ([`getOpenAPI.ts`](src/integrations/api/instance/status/getOpenAPI.ts)). It's Harper-generated OpenAPI 3.0 — untagged, no `summary`/`operationId` — so the sidebar groups by **path/resource** (first segment → path → method), not by tag. Parsing/rendering treat every spec field as optional.
- **Pure logic vs. UI**: `spec.ts` (flatten/group/`$ref`-resolve/example-gen) and `request.ts` (URL/headers/body/auth + `fetch` execution + the code snippet) are pure and unit-tested; the components render them. Prefer extending the tested modules over adding logic in components.
- **Server URL is a selector, not a guess.** `useEntityRestURL()` derives the REST base by stripping `:9925` off the operations URL, which lands on the wrong port for instances that serve REST elsewhere (a local dev instance serves REST on `:9926`, not port 80). The explorer therefore offers **both** the Studio-computed URL and the spec-declared `servers[]`, defaulting to the computed one. Do not go back to overwriting `spec.servers[0].url`.
- **Try-it-out is credentialed cross-origin `fetch`** (`credentials: 'include'`), the same model Swagger used — which is why the **CORS warning + one-click enable** flow in [`APIDocs.tsx`](src/features/instance/apis/APIDocs.tsx) matters and must be preserved. Auth offers Cookie (session, default) / Basic / Bearer; Basic/Bearer add an `Authorization` header.
- **Persistence**: the server + auth selections persist per tab in `sessionStorage` under `ApiExplorerSettings`, **keyed by entity id**, so a credential set for one instance never applies to another ([`settings.ts`](src/features/instance/apis/explorer/settings.ts)).
- **A sign-out never resets the explorer's sign-out generation.** Each stored credential is stamped with its entity's generation, which lives in `localStorage` as `Studio:ExplorerAuthEpoch` so every tab shares it. A tab drops a credential whose stamp no longer matches, both on the live `storage` event and when it loads (`installExplorerCrossTabCleanup`); a tab that was reloading or frozen during the sign-out gets only the second. A reset would make every credential stamped 0 current again, so the full sign-out's storage wipe keeps that key. Its global bump is the sign-out's only write of the record: the collapse covers the per-entity bumps, which are skipped. It runs even when an earlier teardown step throws, is written again after the wipe when a full store refused it, and collapses the record to one `'*'` slot above every entity's count, so no instance id outlives the sign-out (`signOutHandlers.test.ts`, HarperFast/studio#1946). All of this needs storage to accept one write: if it refuses the retry too, the record stays as it was until this tab's next entity sign-out, which writes the collapse instead; a reload forgets that it is owed. Two tabs bumping at the same moment can still lose one of the writes.

## Operations console (the instance/cluster "Operations" tab)

[`src/features/instance/operations/`](src/features/instance/operations/) sends one freeform operations-API body through the entity's own `getInstanceClient` client (direct, basic, or proxied — whatever every other page uses). The rules, each pinned by a test there:

- **The typed text is the request body.** It is parsed only to validate it and read `operation`; re-serializing the parse would round integers past 2^53 (a primary key) before Harper saw them. Axios sends a string body that parses as JSON as-is, only trimmed.
- **At most one send.** It sets `skipGatewayRetry`, because the shared client replays a 502/503/504 for any body whose `operation` reads by name, and a component's `get_…` operation is no proof that it only reads. Only a request Studio refused before sending counts as unsent. Anything that reached Harper marks data stale, an error answer included, because an arbitrary operation can change something before it fails; and a request abandoned mid-flight (the page unmounted) is reported as possibly applied.
- **Only Harper's own reads skip the confirmation.** [`isBuiltInRead`](src/features/instance/operations/operationKinds.ts) is the restart gate's naming rule ([`isReadOperation`](src/integrations/api/isReadOperation.ts)) _and_ membership in the role editor's catalog of Harper's operations, because a component can register a mutating `get_…`. Everything else — unknown names, every `sql` — confirms, showing the exact body. It guards against a mistyped paste; Harper's `verifyPerms` is what authorizes each operation.
- **Operations Studio has to know about are not sent blind.** A `restart` is tracked with `markRestarting` exactly like the Restart button's (released at once on a 4xx; a 5xx can be a gateway losing the answer to a restart that ran), so the page's reads are held (an instance) or their connectivity errors muted (a cluster, which restarts one member) until `waitUntilAnsweringAfterRestart` sees the target again. `logout` is refused: it would end the session the rest of Studio is still using. Any other operation with such a side effect needs the same treatment rather than a raw send.
- **Nothing leaves the page.** Failures render inline and never pass through `console.error` or the global React Query handlers (RUM reports the former, and bodies carry passwords and secrets). The editor buffer is not persisted, and the console remounts per entity so a confirmation written for one instance can never be sent to another. After a possible write, entity queries are marked stale with `refetchType: 'none'`, never refetched into whatever the operation just did. The download is abandoned once progress passes 5 MB (XHR reports progress about every 50 ms, so this bounds, not caps, what arrives), and display truncates like the API explorer.

## Admin API tokens (the Admin "API Tokens" page)

[`src/features/admin/apiToken/`](src/features/admin/apiToken/) mints, lists and revokes staff API tokens against central manager's `Admin/ApiToken` (HarperFast/central-manager#973).

- **The secret leaves the shared caches as soon as the form has it.** The query cache only ever holds `GET /Admin/ApiToken/` rows, which carry no secret. The mint's result does pass through the MutationCache, which is readable through `queryClient.getMutationCache()` and the devtools, so the form copies it into page state and `reset()`s in the same success callback, and the mutation runs with `gcTime: 0` so the discarded result is collected once its observer unmounts (`useGenerateApiToken.test.ts`). Sign-out clears the MutationCache as well (`clearAuthStateLocally`).
- **The role caps are a mirror, not the rule.** [`staffTokenRoles.ts`](src/features/admin/apiToken/staffTokenRoles.ts) repeats central manager's `STAFF_API_TOKEN_LIFETIMES` so the form can bound the lifetime field and pick a default; the server refuses anything longer. Change both together (`staffTokenRoles.test.ts` pins the numbers).
- **The role picker cannot see the owner's role.** Nothing central manager exposes says which staff role another account holds (a `fabricRole` on `Admin/User` is a central manager follow-up), so the form offers every staff role and leaves "no wider than the owner's" to the server's 403. That refusal names the owner's role, so `roleRefusalMessage` puts it under the role field; the mint mutation opts out of the global toast and the form toasts every other failure itself.
- **Visibility is a permission, not a role name.** The rail shows the page to `apiToken:self` (every staff role holds it, so an owner who cannot mint still sees and revokes their own tokens); the mint form is gated on `apiToken:create`. The role-name fallback for an API without `staffPermissions` never reaches the page, since such a central manager predates the token API it drives. `super_user` stays carved out: it may password-login, and a token is a staff credential it cannot mint.

## Admin Agent (the investigation agent's runs, spend, mutes and settings)

[`src/features/admin/agent/`](src/features/admin/agent/) reads central manager's `/Admin/Investigation` and `/Admin/AgentOverview`, and the agent's rows of `/Admin/Configuration`; [`agentAdminApi.ts`](src/features/admin/agent/agentAdminApi.ts) is the only file that knows their shapes (contract: HarperFast/central-manager#1201). The per-cluster agent mute, `/Admin/ClusterAgentMute` (HarperFast/central-manager#1449), is typed by hand in [`agentMuteApi.ts`](src/features/admin/agent/agentMuteApi.ts), as the usage-alert mute is, and is a separate flag from it. A run's watches come only with its own read; there is no cross-cluster watch list.

- **A poll replaces the page; it never merges.** There is no subscription or change cursor: each list query re-sends its request (`runListQueryOptions`) and React Query swaps in the answer, which is what drops a run that left the filter. Cadence is `runListInterval`: 5 s while an open run is shown or the view is `status=active`, else 30 s; Past runs asks for `status=terminal` (contract v4), so the server fills its pages. `useActiveRunChanges` runs at page level, whichever tab is open, and a run that appears in or leaves Active refetches the past list and spend at once; spend also polls every 30 s for a run that starts and ends between two polls.
- **An agent mute is last-write-wins, by decision.** `/Admin/ClusterAgentMute` takes no `expected` value, and Studio adds no read-before-write: a client check would only narrow a race the server alone could close, and even a server compare would only narrow it (Harper has no cross-node compare-and-set). Two staff changing the same cluster's mute at once is rare, and the result shows in the list. A write's answer goes into the list at once and the list is then re-read; a re-read from a node that has not caught up can drop the row again until the next refetch (focus, or reopening the tab; the list does not poll). Reopening a cluster's form re-reads its mute the same way and can show the earlier state; a save from it is still that operator's own last write. The tab needs `cluster:read` (list and cluster search), not only `agent:run`: central manager grants `agent:run` only to roles that also hold `cluster:read` (`ROLE_GRANTS` in its `src/constants/staffRoles.js`).
- **Settings save through Admin → Configuration's write.** `saveAgentSettings` calls `updateConfiguration` once per changed key, so its changed-since-opened check and central manager's per-key rules apply unchanged; the two pages cannot drift. That check is only as good as its baseline: a draft keeps the value it started from (`SettingDraft.expected`), never the latest refetch, or a stale draft would overwrite a newer save. The check is best-effort: `updateConfiguration` re-reads the key, then sends the PATCH with `expected`. A central manager with HarperFast/central-manager#1054 compares `expected` inside its write and answers 409 `valueChanged` (read as someone else's change); one without it ignores the field, so a save landing between the re-read and the PATCH still wins silently. Even the server compare only narrows the race (Harper has no cross-node compare-and-set); the admin audit history records both writes. The keys shown are Configuration's rows named `AGENT_…` plus the agent's data-source URLs (`isAgentSetting`), read through the Configuration page's own query, so a save on either page refreshes both.

## Cloud authentication presentation

All cloud authentication routes use `AuthLayout`; keep form submission, validation, OAuth targets, and error handling in the existing route components/hooks. `AuthInput` keeps `FormControl` directly around the input so label/error associations and React Hook Form refs reach the DOM. React 19 passes `ref` through props; browser tests verify first-invalid-field focus. Password selectors must use an exact label match because the reveal button also has “password” in its accessible name.

The wide hero artwork spans both columns beneath the form card in three independent layers: a globe-only background, SVG energy lines/particles, and a transparent platform cutout. There is only one globe surface per theme, so resizing it cannot create a seam against the platform. Keep its max-width unrestricted; the footer’s bottom margin reserves its overflow without moving the form or platform. Each platform cutout has its own scale/offset to align with the original 2054 × 766 coordinates. Keep the headline and feature copy as HTML. `HeroParticles` draws static lines and animates particles from the same theme-specific paths; resizing or replacing the globe does not require retracing them. Reduced-motion mode hides only particles, retaining the static lines, and disables decorative animation. Linux visual baselines use reduced motion so animated decoration does not introduce pixel-diff noise.

## Restarts — the restart tracker and request gate

[`restartTracker.ts`](src/lib/restart/restartTracker.ts) is the one record of which clusters and instances are restarting, so a planned outage doesn't read as a failure. Read it before adding anything that takes an instance down.

- **Two sources.** Studio's own Harper `restart` runs mark and release their targets (`markRestarting`, released in `finally`) — central manager never hears about these. Container ops are central manager's: every `getClusterInfo` fetch mirrors its `RESTARTING`/`STARTING` statuses into the tracker — including a one-node cluster whose only member is restarting under an instance-only op, which leaves the cluster's own status `RUNNING`/`PARTIAL`. A new flow that takes an instance down must use one of the two, or its failures toast like before.
- **Reads are held; everything else is refused.** Every `getInstanceClient` client holds a read (`get_`/`search_`/`describe_`/`list_`/`read_`…) while its entity is `down` and sends it on recovery, but refuses a write at once with `ERR_TARGET_RESTARTING` — a write queued for minutes could land after the user gave up on it, or retried it ([`restartGate.ts`](src/lib/restart/restartGate.ts); the read rule is [`isReadOperation`](src/integrations/api/isReadOperation.ts), shared with the operations console). Token minting counts as a write on purpose, so a route guard's Fabric Connect attempt falls through to sign-in instead of stalling. Requests that drive or watch a restart must pass `skipRestartGate: true`, or they wait on themselves. A held read is cancelled if the entity's connection generation changes before release: credentials are read at send time, so it would otherwise go out as whoever connected meanwhile.
- **Central manager's operations proxy refuses a transitional target outright** — `400 "Cluster is not active"` / `"Instance is not active"` for any `INACTIVE_STATES` status, which includes a _rolling_ restart's `RESTARTING` cluster — and relays the host manager's connection errors as a `500` carrying the raw error text. That is why a proxied client holds for marks with `proxyRefuses`, and why `isConnectivityFailure` counts those two shapes. The set also covers ERROR, FAILED and the terminal states, which no restart releases: a poll through the proxy must be gated on [`isOperationsProxyRefused`](src/components/ui/utils/badgeStatus.tsx), not `isStoppedOrTransitioning`, or it 400s every tick for as long as the page is open (HarperFast/studio#1569).
- **Only query errors are muted, and only connectivity-class ones.** Mutations still toast; a 403 or a Harper 500 during a restart still toasts.
- **Detection is per tab.** A page learns of a container op started elsewhere only from a cluster-record fetch, and the in-cluster studio pages don't poll the cluster, so they don't notice one started in another tab.

## Cluster config updates — when an instance may skip its own `set_configuration`

[`useRollingConfigUpdate`](src/hooks/useRollingConfigUpdate.tsx) saves the config editor's change by restarting a cluster's RUNNING instances one at a time, and every instance it restarts must already have the new config on disk: `set_configuration` only writes the file, and nothing applies it until a restart.

- **Pre-5.2, mixed-version, or unknown-version clusters write each instance before restarting it.** `replicated: true` on `set_configuration` exists from Harper 5.2.0 ([`shouldFanOutSetConfiguration`](src/integrations/api/instance/status/setConfiguration.ts)); 5.0 and 5.1 apply the change locally and report no peers.
- **On 5.2+ the first instance is still written and restarted alone.** Only once it is back up on the new config is the write fanned out with `replicated: true` from that instance — even when it was the last instance to restart, because the fan-out also reaches live members Studio does not restart (not RUNNING, RUNNING without an address, or failed earlier), which the per-instance path leaves on the old config. Fanning out first would leave an unproven config pending on every node, which a Cancel could no longer contain.
- **A later instance skips its write only when the fan-out acknowledged that exact node** — its CM `replicationFqdn` (lower-cased) appears among the successful `replicated[]` entries. Fabric names each Harper node after that FQDN (host-manager sets `NODE_HOSTNAME` and `REPLICATION_HOSTNAME` to it). A count of acknowledgements is not proof: the origin's replication peers are not CM's restart targets, so a stale peer can stand in for a missing one. A target with no `replicationFqdn`, a fan-out call that fails outright, or a response with no usable `replicated[]` all keep the per-instance write. The fan-out sets `keepReplicationFailures`, so one failed peer no longer costs the peers that applied it their skip.
- **A peer that refused the change is told apart from one the fan-out could not reach.** harper-pro records both as `{ status: 'failed', reason, node }` (`replicateOperation`, `replication/replicator.ts`), with no way to tell them apart before 5.5. [`describePeerRefusal`](src/integrations/api/instance/status/setConfiguration.ts) reads a refusal from the entry's `statusCode` when there is one, which harper-pro 5.5 sets only from the peer's own answer. Only 400 and 409 count, as for Studio's own write: they are the only statuses harper's `set_configuration` refuses a change with (`setConfiguration` in `config/configUtils.ts`, and the 409 of `fenceMembershipChange` in `server/replicationMembership.ts`). Any other, such as a 408 or 429, says nothing about the setting, so it reads like an unreachable peer. With no `statusCode` the outcome is unknown, and only `set_configuration`'s own 400 and 409 messages behind an `HdbError:` or `ClientError:` prefix count. A class alone doesn't, since both also carry 5xx, and neither does a connection failure such as `ws`'s `Unexpected server response: 403`. Those patterns stay until every harper-pro Studio supports sends `statusCode`. Every refusing peer is named (`<node>: <reason>`) after Studio's own refusal, if any, in the toast (the Cancelled one too) and `onRefused`, and any one keeps the save from reading as a success, unless Studio's own write to that node landed. Anything else (unreachable, timed out, a 5xx, a reason Studio doesn't know) reads as it did before, so an unreachable peer never turns a save every target completed into a failure.
- **The note that members not restarted may already have the configuration leaves out the ones that refused it** ([`describePendingConfiguration`](src/hooks/describePendingConfiguration.ts)). A member refused when Studio's own write to it was refused, or, when Studio did not write it, the fan-out's refusal for it stands: a later write of Studio's that failed any other way may have saved it. Beside a refusal the note reads "…not restarted and did not refuse the change…", and it is dropped when every member not restarted refused: each listed instance not restarted and not leaving the cluster, and each node the fan-out reported on that central manager doesn't list. A fan-out with no answer, or one that leaves a node's name out, keeps the note, since it may have reached a node that applied the change.
- **A full `restart` is marked; `restart_service` is not.** `restart_service` restarts only the HTTP workers, so the operations API keeps answering. Settings Harper's main thread reads only at startup (the operations API's, `mcp`, `authentication`) apply only after a full `restart`, which the Overview editor always asks for. That takes each member down, so the loop marks the cluster for the whole save and each member in the [restart tracker](#restarts--the-restart-tracker-and-request-gate), the member only after its own `set_configuration`: a `down` mark refuses writes through that member's client. While no other member is answering, the cluster is marked `down` too, as the Restart button does.

## Instance clients replay only reads

Every `getInstanceClient` client replays a 502/503/504 up to three times (5s/10s/20s), but only for a request [`isReadRequest`](src/integrations/api/isReadOperation.ts) accepts: a GET, or a POST whose body's `operation` is a read by Harper's naming — the restart gate's rule, one predicate for both ([`retryGatewayErrors.ts`](src/integrations/api/retryGatewayErrors.ts)). A write is sent once and its first 5xx is final, because no gateway status proves the write was not applied: Harper itself answers 503 after handing an operation to a worker that exits or overruns. Do not add an exemption for a "usually safe" status or a write that looks idempotent; a caller whose write is safe to repeat retries it itself, where it can say why.

## Instance clients send a stored Basic Auth credential only to its own URL

A Basic sign-in stores the operations URL it was entered for beside the credential (HarperFast/studio#2167), and every
client [`getInstanceClient`](src/config/getInstanceClient.ts) builds, like the SSE streams'
[`resolveInstanceConnection`](src/integrations/api/sse/resolveInstanceConnection.ts), attaches the credential only when
its own base URL is that one ([`basicAuthFor`](src/features/auth/store/authStore.ts), the rule the sign-out logouts use
too; HarperFast/studio#2177). So once a cluster's or instance's address changes, or another tab signs in again at another
URL, a request to the other address carries no credential.

- **A client for another URL goes on that host's cookies**, as a cookie sign-in does, so with no cookie session there its
  requests fail as signed out and the sign-in page asks again. Signing in stores the new URL. The credential still
  outranks a held Fabric Connect token there, as it did before, so such a client sends neither; that keeps
  `connectsThroughProxy`, which reads only whether a credential is stored, in step. It costs nothing today: a finished
  connect sets the Fabric Connect flag with its token (`resolveFabricConnectAuth`), and with a credential stored, that
  flag sends the client through the proxy whatever the credential's URL.
- **"Its URL" is the same URL, not the same origin.** Both sides are compared parsed, so `https://h:9925` and
  `https://h:9925/`, or `https://h:443/` and `https://h/`, match, while another port, scheme or path does not. Today
  both sides come from the same place (the `getOperationsUrlFor…` helpers' `URL.toString()`, `getInstanceClient`'s port
  and scheme overrides, or Local Studio's configured URL) and agree anyway; parsing only keeps a caller that spells one
  differently from signing someone out of every request, where a mismatch used to cost one logout. A relative URL, such
  as the bundled Local Studio's `/`, matches only as written.
- **Decision: a credential stored before #2167 still goes to every URL a live client is built for**, as before
  (`basicAuthFor`'s `unscoped: 'send'`, `getInstanceClient.test.ts`). It has no URL to hold it to, and withholding it
  would sign every such user out once. The cost is that #2177 stays open for it until its user signs in with Basic again,
  which stores the URL, or signs out. A sign-out's logout sends it nowhere
  (`unscoped: 'withhold'`, below), so the two paths differ on purpose. To hold it to no URL instead, pass `'withhold'`
  in both clients: each such user signs in again once.

## A direct instance sign-in ends once the instance refuses it

A Basic Auth or cookie sign-in has no token to renew, and the route guards trust the user the store holds, so when a
password change or a deactivation ends one, only a request can find out (HarperFast/studio#2117). On a 401, a client on
such a sign-in calls [`recheckSignIn`](src/features/auth/store/authStore.ts), which asks `user_info` once and forgets the
sign-in when that is a 401 too. The guards then do what they do for anyone signed out: reconnect through Fabric Connect,
or go to the sign-in page.

- **One 401 is not proof.** On a live sign-in, Harper (read at v5.5.0-beta.1) also answers it to a `login` or
  `create_authentication_tokens` that names another credential (`findAndValidateUser`, `security/user.ts`), to an
  `impersonate` it can't apply (`authHandler`, `server/serverHelpers/serverHandlers.ts`), and to any operation, a
  component's included, that throws one. It answers the same for a fault in its own authentication
  (`settleAuthFailure`, `security/auth.ts`), so a fault that outlasts both requests does end the sign-in.
- **The recheck goes on the client that was refused**, and only when that client was built for this tab's sign-in, at its
  URL. A new client would send what storage holds now, which can be another tab's.
- **When another tab has replaced the sign-in, only this tab's copy ends** (`forgetReplacedSignIn`). The guard then checks
  the stored one, as on a page load; Local Studio shows the sign-in page. A cookie sign-in made at the same URL while the
  recheck is out can't be told apart, so it does end, at the cost of one more sign-in.
- **What is mounted goes with it.** `InstanceLayout` renders none of the instance while signed out, and mounts again for
  each new sign-in: its pages, nav bar and chat hold clients built with the old credential, and `removeEntityQueries`
  drops only reads nothing is showing.
- **Changing the password a sign-in sends keeps it.** `changePassword` stores the new one, every client sends what is
  stored for its user, and a recheck in this tab waits for the change to be answered, since Harper refuses the old one
  before that. Another tab doesn't know of the change, so its poll in that moment can still end it. A cookie
  session needs nothing: Harper resolves it by username, with no password. A password outside ASCII ends the sign-in
  all the same: Harper reads a Basic credential as Latin-1 (`atob`, `security/auth.ts`) and axios sends the password as
  UTF-8, so Edit User warns before saving one.

## A write with no verdict never reads as failed

The same rule decides what a failure says. [`isUnansweredWrite`](src/integrations/api/unansweredWrite.ts) is a request `isReadRequest` rejects, answered 502/503/504 or not at all (`ERR_NETWORK`, a timeout). [`describeError`](src/react-query/queryClient.ts) checks it before reading any body and returns "Outcome unknown … check whether it took effect before you try again", so the global mutation toast and every `describeError` caller say so with no copy of their own. Gate on status, never body (a gateway's body describes the gateway), and keep it to display: rewriting `error.message` would defeat `shouldKeepEvent`, which recognises timeouts and `Network Error` by message.

- **A caller that adds its own failure toast to a mutation** asks [`shouldToastOwnFailure`](src/react-query/queryClient.ts) first, so "Failed to …" never sits beside the global warning. A caller with no mutation behind it (rename, the chat tools), or one whose mutation opts out of the global toast (the deploy mutation behind import, redeploy and staged-release activation), shows `describeError`'s text itself, under a title from [`deployFailureTitle`](src/features/instance/applications/modals/reportDeployHealth.ts) for a deploy ("Couldn't confirm … was redeployed", never "Failed to …"), and a loop that tallies one write per target (cluster restart, rolling config, licenses) counts these apart from failures.
- **`PUT /VerifyEmail/` is repeated on purpose.** central-manager answers a verification it couldn't start or finish with 503 and "retry with the same link", and repeating one that landed answers `already_verified`, which the page explains. So [`useVerifyEmailMutation`](src/features/auth/hooks/useVerifyEmail.ts) retries a 503 three times, and the verify page offers Try again with the same link for any unanswered verify, in its own copy that still claims no outcome, and for one sent while offline.
- **A record write with no verdict is settled by reading it back** ([`settleByReadBack`](src/integrations/api/instance/database/readBackWrite.ts)), for the record editors and Add Record: Studio looks the written keys up with `search_by_id`, or a single BigInt key, which `search_by_id` refuses, with a `search_by_conditions` equality. Stored as sent, it succeeds. Unchanged after an answer Studio couldn't read, from an instance's own address (Local Studio talks to the node serving it), it fails as `WriteNotAppliedError` under its own title, because Harper answers a write only once it has finished it. Unchanged after no answer, or through a cluster's address, which can send the read to a node replication hasn't reached, it stays unknown (`ReadBackInconclusiveError`), as it does when the records couldn't have shown the change: they held it already, or the read leaves out an attribute it set (`judgeEdit`). A read that fails leaves the write's own error, and so does a connection replaced between the write and the end of its read (the client's connection generation moved): the read may run as another identity. Keys `search_by_id` can't take, and declared key types the grid holds as something else (`readBackByKeys`), get no read-back.
- **Every error that means an unknown outcome is listed once**, in `describeUnknownOutcome` ([`queryClient.ts`](src/react-query/queryClient.ts)): this one, a write Harper answered unreadably (`UnconfirmedWriteError`, including a read-back that settled nothing), an unconfirmed restart (below), an import job Studio stopped following ([databases DESIGN.md](src/features/instance/databases/DESIGN.md)), and a backup job Harper accepted without naming it ([backups DESIGN.md](src/features/instance/config/backups/DESIGN.md)). `describeError`, `shouldToastOwnFailure` and the toast's never-collapse rule (below) all read it, so a kind added there gets all three.
- **Do not re-wrap an AxiosError into a plain `Error`** for a write: the predicate needs its `config`. `secrets.ts` passes an unanswered one through as is.
- **A restart with no verdict stays marked until its target answers again or the watch gives up**, as an accepted one does, because a gateway can lose the answer to a restart that ran. The Restart button holds the mark while it watches, and the cluster loop waits on that member before restarting the next.
- **These toasts are never collapsed** onto a shared id: each warns about a different write, and a read timing out alongside one must not replace it through `request-timeout`.
- **A read that is costly to repeat** stays a read here and opts out of the replay instead (`package_component`, `skipGatewayRetry`).

## A restart Harper accepted never reads as failed

Harper's answer to the restart request is its only verdict on the restart: `restart` answers before it tears down (harper `bin/restart.ts` schedules the teardown 50ms out so the reply can go first) and `restart_service` once its job has started (`executeJob`). So [`restartInstance`](src/integrations/api/instance/status/restartInstance.ts) rejects with the request's own error only when that request failed; after a 2xx, a target Studio never sees answer the `user_info` watch successfully rejects with [`RestartUnconfirmedError`](src/integrations/api/instance/status/restartUnconfirmed.ts), which reads "Not back yet", never "Failed", and is never a reason to send the restart again.

- **The watch outlasts the usual recovery time** (one settle, then two probe schedules), and `onSlowToReturn` fires once between them so a caller can say it is still waiting. Every restart mark uses `RESTART_MARK_TTL_MS`, derived from the same constants, so no mark lapses while its watch still runs; the probes skip the gateway replay for the same reason.
- **Only a successful probe counts as back, never a 401/403.** Through central manager's operations proxy a 403 is CM refusing the caller before it contacts the instance (`notAllowed()` in its `HDBInstance.js`), so it says nothing about the target; reading it as "back" would report a restart Studio never saw finish. That is also why the copy says Studio "couldn't confirm it came back", not that the target never answered.
- **A one-at-a-time loop stops at a member that is not back** (cluster restart, rolling config update): restarting the next one could leave no member serving. Both loops also wait on a member whose restart got no verdict, and stop if that follow-up watch gives up too: it may have restarted and still be down, or, in a config update, restarted onto a configuration that broke it. Either report names the members it left alone, and it, like the no-verdict warning, outranks Cancel, which would otherwise hide the warning not to restart again; the report then says which members Cancel left. A Cancel clicked during a member's configuration write stops before its restart, and the report says the configuration may be pending there. On a 5.2+ cluster the config update never fans out from a canary that is not back, since it never proved it can run the configuration; a stop after the fan-out keeps the note that the members it left may already have the new configuration saved.
- **The chat tools return `success: true`** for it: their action was carried out, and `false` invites the agent to repeat it.

## Cluster upgrade picker — which versions an existing cluster is offered

[`buildUpgradeVersionOptions`](src/features/clusters/upsert/lib/buildUpgradeVersionOptions.ts) is the one place that decides, and its test file is the spec. Two rules, and they differ on purpose:

- A **global** entry is offered only above the cluster's `current` version and only if no instance already runs it — no downgrades, so a `next` v5 cluster is never handed `stable` v4.
- An entry central manager marked **`scoped`** (released to this organization by name, HarperFast/central-manager#862) is offered whatever its order, and hidden only when it _is_ `current`. Staff scope a build to pin a customer to it, and it is usually older than the fleet default; a mixed-version cluster with the pinned build on some instances still needs it selectable to converge. `dedupeHarperVersionsByTag` carries `scoped` across a tag collision because the flag belongs to the version string, not the tag.

Both rules read only the cluster's live instances (`liveReportedVersions`, shared with `detectPartialUpgrade`): a terminated instance still reporting a higher version must not become `current`, or the version every live instance runs would be offered back as a change.

Offering a lower pinned version changes what a mixed-version cluster means. Before, the highest reported version was always the intended target and the form let the user re-run it for the lagging instances. With a pin among the lagging versions that is no longer knowable — an upgrade off the pin that failed on one instance looks exactly like a downgrade to the pin that succeeded on one, and central manager records no target on the cluster. `detectPartialUpgrade` reports that case as `ambiguous`; the form then pre-selects nothing and withholds the re-run affordance, so the user names the target and either choice dirties the form.

Central manager only ever sends the boolean, never the other organizations' ids; a missing flag reads as global, so an older central manager leaves the picker exactly as it was.

## The notification banner floats over the page

[`NotificationBanner`](src/components/NotificationBanner.tsx) is fixed to the viewport bottom, so it covers whatever is pinned there. While it shows, it sets `--notification-banner-height` on `<html>` to its measured height (it wraps and stacks), and removes it when the last notice is dismissed, falling back to the `0px` default in `src/index.css`.

Anything sized or pinned to the viewport bottom subtracts that variable: every full-viewport height (the `.studio-shell` and sign-in shells, page `min-h`, the 404 page, the database, logs and API panes, the section rail), and every `bottom-0` that should stay visible (the applications panes, toasts, and the floating chat, whose bubble snaps within its container and is clamped back inside it when the banner shrinks it, without losing its stored position). The banner also renders a spacer of that height at the end of the page, so a long page can scroll clear of it. The spacer is why page `min-h` must subtract too: a layout exactly the viewport's height plus the spacer would make every page scroll by the banner's height. `NotificationBanner.layouts.test.ts` fails on a new full-viewport height that leaves it out.

## Repo conventions worth knowing

- **Data path to a Harper instance**: always via `instanceClient.post('/', { operation: ... })`. Never SQL, never new endpoints, never a separate transport.
- **Styling stack**: Tailwind 4 + Radix UI + design tokens in `src/index.css`. `cn()` from `src/lib/cn` is the canonical class-merge helper.
- **Routing**: TanStack Router, file-based, lazy-loaded. Build a link to another org/cluster/instance
  with `buildAbsoluteLinkToPage`, and give a `<Link>` or `<Navigate>` an absolute target too. A
  relative `../…` resolves against the location current when it renders, and a route's own page stays
  mounted while a navigation away from it loads. A row re-resolved its href too deep
  (HarperFast/studio#1710, #1711); Finish Setup's `<Navigate to="../sign-in">` rendered after its own
  `navigate('../')` had moved the location and sent the user to `/<org>/sign-in`, which reads
  `sign-in` as a cluster id. A page that changes the state its redirect guard reads must also hold
  that guard until its own navigation finishes (`FinishSetup`'s `isPending`/`isSuccess`).
  `EntityMenuItem.to` accepts only the helper's `AbsolutePath`, so a relative menu target fails `tsc`.
- **Remembered instance/cluster sign-ins are checked on demand**: the sign-in markers span every organization ever
  visited, so the root auth subscription checks only the app sign-in; an entity is checked by
  `useInstanceAuth`/`listenToEntity` or the instance-layout guard (`entityAuthCheckScope.test.ts`, HarperFast/studio#1329).
- **Each sign-in marker has its own key, `Studio:PotentiallyAuthenticated:<entityId>`, holding the URL signed into**
  (`signInMarkers.ts`, HarperFast/studio#1968). A tab writes only the entity it signs in or out, so tabs can't erase or
  restore each other's markers; app and full sign-outs act on every stored marker, at each URL an entity is marked at
  here or in storage. A check never undoes another tab's change: a passing one of a sign-in this tab already marked
  writes nothing, and a failing one removes only the marker it checked. So a marker removed elsewhere stays removed
  while this tab still holds that sign-in, until this tab signs into the entity again, which always writes; for the
  app sign-in, which every `/User/current` answer re-signs, those answers count as checks. A check's answer, or a
  `/User/current` answer, is dropped when this tab signed in again while it was out (`crossTabMarkers.test.ts`,
  `getCurrentUser.test.ts`). A sign-in storage refuses to record still signs in, and its next sign-in or check writes
  it; a marker storage won't remove is retried at every marker write, unless another tab has rewritten it since
  (`localSignOutStorageFailure.test.ts`).
- **The one record releases before v2.199.0 kept every marker in is moved into the keys and deleted at every load
  that finds it** (`migrateLegacySignInMarkers`, HarperFast/studio#1970). A marker already stored per entity wins, so a
  sign-in an older tab made at another URL of that entity gets no `logout`; entries that aren't markers are dropped.
  This release never writes `Studio:PotentiallyAuthenticated` and its sign-out sweeps don't read it; the full sign-out
  wipe deletes it with the rest. It is moved rather than dropped because a user who hasn't loaded Studio since before
  v2.199.0 has their sign-ins only there, and an app sign-out must still reach them. A tab still open on an older
  release can bring it back: one from before v2.199.0 writes its whole load-time copy at each sign-in or sign-out, and
  one from v2.199.0 on keeps mirroring its own changes into it. The next load moves it again. Until then a sign-out
  here misses only a pre-v2.199.0 tab's newer sign-ins, since the later releases write the per-entity keys too. A
  rewrite landing between a load's read and its delete goes with the record, as storage has no compare-and-delete;
  that tab writes its whole record again at its next sign-in or sign-out. The copy can bring back a marker this release
  signed out. That costs one more `logout` at the next sweep, and opening the entity checks the session, which removes
  the marker if the sign-out ended it; a session that outlived it is one that tab is still using. Not moving the copy
  would hide a pre-v2.199.0 tab's newer sign-ins from every sign-out here instead. Until storage accepts the copy, the
  record stays and also seeds this tab's markers (`legacySignInMarkers.test.ts`, `account-menu.anon.spec.ts`). The
  releases from v2.199.0 that kept the record in step also kept a `Studio:PotentiallyAuthenticatedMigrated` flag so
  they copied it only once; each load deletes it, since nothing reads it now, and without it one of those releases,
  rolled back to, copies a written-back record once, as this one does.
- **An instance's sign-in records the cluster it was made under, in `Studio:SignInCluster:<instanceId>` beside its
  marker** (`signInMarkers.ts`, HarperFast/studio#2200). A sign-in records it only when the cluster's details list the
  instance, since a link can pair any cluster id with any instance id. Only a cluster card's Direct Sign Out reads it,
  and only when it can't read the cluster's details: it then signs out the instances its cached details list, and also
  every remembered sign-in recorded under exactly that cluster, since those details can predate one. A read that
  answers still decides alone. Those additions never include a marker recorded without a cluster, as every marker
  before this release was, so such a sign-in goes only when the details, read or cached, list it: an instance id
  carries no cluster id, and a host under the cluster's name can belong to a torn-down cluster of the same name, or
  follow no pattern at all for a self-hosted one, so matching by host would send that host a `logout`.
  It is a key of its own, not part of the marker, because earlier releases read the marker's whole value as its URL,
  and a tab still open on one, or a rollback, must still read it. A sign-in writes it after the marker, only once the
  marker is stored, and if storage refuses it, writes it again at this tab's next sign-in, check or sign-out while the
  stored marker is still this sign-in's. A sign-out removes it before the marker, and only when it finds a marker, since
  with none another tab's sign-in can land before the removal does. So a sign-out racing another tab's sign-in can
  leave a cluster with no marker, which tags nothing, but never that tab's marker without its cluster. A failed check that
  keeps another tab's newer marker keeps its cluster too. An earlier release's sign-out leaves the cluster behind,
  which is still true of that instance: central manager gives every instance a new random id (central-manager
  `src/resources/cluster/addCluster.js:731`, `src/lib/sharedHelpers.js:62`) and never moves one to another cluster.
  This tab also keeps in memory the cluster of each sign-in it holds, as it keeps their markers, until each sign-in
  ends: the one the sign-in named, or, for a marker loaded at startup or a sign-in that names none, such as a reload
  whose cluster did not load, the one stored then. Such a sign-in never removes a stored cluster, which stays true,
  and never writes back one another tab removed (`signInClusters.test.ts`, `ClusterCard.signOut.test.tsx`).
- **`Dashboard` renders nothing under it without a signed-in user.** Route data loads in parallel with the page load's
  `/User/current` check (waiting for it costs +262/680 ms p75 on live org/cluster cold loads), and central manager
  answers a request with no session with 403, so a deep link on an expired session has its route data fail before the
  check says the session is gone. Rendering the outlet then would show that route's error page — "no access" for what is
  an expired session — and let still-mounted pages rebuild their queries after the sign-out's cache clear and fetch
  again on the dead session. The guard redirects every signed-out dashboard load, so the spinner only covers the moment
  before it does (`endedSessionRouteFailures.test.tsx`, HarperFast/studio#1546).
- **No sign-out posts `logout` through the Fabric Connect proxy.** `buildLogoutClient`, shared by the app sign-out
  sweep, `signOutEntities` (cluster removal, and the cluster card's Direct Sign Out for the cluster's members) and
  `logOutUnlessProxied` (the cluster overview's Disconnect and Direct sign out, an instance's Direct Sign Out), returns
  no client for a sign-in that `connectsThroughProxy`: the central manager hands a proxied operation to the host
  manager, which calls the instance over its socket with no cookie or token, so Harper's `logout` has no session of
  the user's to end and answers 500 (RUM: 16 of 24 proxied logouts at app sign-out in the 30 days to 2026-10-15, each
  a round trip `/Logout/` waited on). The Fabric Connect
  flag outlives the tab while the direct token does not, so a second tab sees another tab's direct sign-in as proxied
  and would post the same doomed logout. On app sign-out the central-manager `/Logout/` ends the only session that
  path has; on the others there was never one to end. An instance's Direct Sign Out uses that instance's own
  connection, never the page's: on the cluster's pages that is the cluster's, whose credential or proxy can't end the
  instance's session (HarperFast/studio#1974). Direct, basic-auth and cookie sign-ins still get their `logout` on every
  path (`signOutFromPotentiallyAuthenticatedInstances.test.ts`, `signOutEntities.test.ts`, `ClusterCard.signOut.test.tsx`,
  `ClusterHome.signIns.test.tsx`, `InstanceLogInCell.test.tsx`). The card must not only forget a member: that erases the
  marker app sign-out would log out, and nothing else reaches the member (HarperFast/studio#2185). A stored Basic
  Auth credential goes only to the URL it was entered for, which the sign-in stores with it; the logout to any other
  URL the entity is marked at carries that host's cookies instead (`crossTabMarkers.test.ts`, HarperFast/studio#1971).
  One stored before its URL was recorded rides on none of those logouts, since its URL can't be recovered: a sign-in
  that falls back to Fabric Connect moves the marker and leaves the credential. Live requests still send that one
  ([Instance clients send a stored Basic Auth credential only to its own URL](#instance-clients-send-a-stored-basic-auth-credential-only-to-its-own-url)).
- **Signing out in one tab signs out every tab.** `signOutAllLocally` rewrites `Studio:AppSignOut`, and each other tab
  holding the app sign-in runs `clearAuthStateAfterSignOutElsewhere` on that `storage` event (`installCrossTabSignOut`).
  Without it, a tab learns the session ended only from its next central-manager request, whose 403 toasts as a
  permission refusal. `signOutAllLocally` runs once the shared session has ended: after `/Logout/` succeeds, on a 401,
  after a password change. When a full store refuses the announcement, it is written once the sign-out's wipe has made
  room, then removed. If storage refuses that too, it is never sent: later, it could end a session the user has signed
  back into in another tab. The sign-out sweep does not announce, because it runs before `/Logout/`: a failed logout
  would sign the other tabs out of a live session, and one signed back in meanwhile would be ended by that `/Logout/`.
  The value names the user whose session ended: the tab's last app user, since the sweep and a sign-in check both blank
  the user first. A page load whose own check 401s never knew its user and announces nothing; the other tabs find out
  from their next request. A tab follows only when the name is its own app user: a late 401 or event from user U's session must not sign out a
  tab that has since signed in as V. A tab whose check is still out remembers the user, and if the check comes back as
  them, asks again: central manager may have confirmed them just before the session ended.
  Tabs follow that key, not the app sign-in's marker, because a tab also drops that marker when its own check merely
  fails (a timeout, a 5xx). A tab that follows writes no `localStorage`: the other tab already wiped it, and a write
  could undo that tab's next sign-in (`crossTabSignOut.test.tsx`).
- **Data fetching**: TanStack React Query 5. Query keys must be instance-scoped when the request targets a specific instance.
- **Polling**: every `refetchInterval` on a query that can reject against an instance or a cluster goes through [`pollUnlessForbidden`](src/react-query/pollUnlessForbidden.ts), which stops the timer on a 403 and backs off a sustained 400 or 5xx; a raw number polls a failing endpoint at full rate for as long as the page is open. When the interval depends on the data, compute it and hand it over per tick: `(query) => pollUnlessForbidden(base(query))(query)` (the back-off state is per query, not per wrapper).
- **Forms**: react-hook-form with a zod `zodResolver`. A form whose submit button waits on `formState.isValid` must not use the default `onSubmit` mode, which keeps `isValid` current but shows errors only after a submit the disabled button never allows, so the user is blocked with no reason given (HarperFast/studio#1550). Use `mode: 'onTouched'`: a field's error appears once it is first left and then follows each change, while `isValid` still tracks every keystroke (`onBlur` recomputes `isValid` only on blur, so the button lags the text). Enter neither submits past a disabled button nor leaves the field, so give the `<form>` `onKeyDown={revealFieldErrorOnEnter(form)}`, which treats Enter in a text input as leaving it. A refine that compares two fields reports on one of them; re-check that field from the other's `onChange` once it has been touched (`getFieldState(name).isTouched`, then `trigger(name)`), because `rules={{ deps }}` fires on the other field's first blur, before the user reaches it. react-hook-form only updates the `formState` fields a render has read, and `disabled={!isDirty || !isValid}` skips `isValid` while the form is pristine, so where one change can complete the form (a single field, a paste, a checkbox) the button stays disabled on a valid form. Read the fields before the JSX (`const { isDirty, isValid } = form.formState;`) and pin it with a test that makes one change and checks the button.
- **Cloud permission gates** ([`usePermissions.ts`](src/hooks/usePermissions.ts)) must mirror the check the central manager endpoint runs, not the nearest role flag. An org admin appears in `/User/current` as `roles[orgId].role === 'admin'`; central manager builds every org role with `permission.super_user: false`, so the member helpers' `super_user` short-circuits never identify one — an admin gets full access there from its all-true flags. Container lifecycle ops are where the two diverge: their endpoints admit only org admins and staff holding `instance:update`, so gate them on `useContainerOpsPermission`, never on cluster `update`.
- **Resizable sidebars** (applications file tray, databases, API explorer) all run on [`useResizableSidebar`](src/hooks/useResizableSidebar.ts); a new one should too. The hook is the only writer of the width's CSS variable — attach `sidebarRef` to every element that reads it rather than passing it through `style` — and it moves that variable during a drag without rendering. Each surface's `storageKey` holds users' saved widths, so renaming one resets them.
- **Unit tests never read `.env` files and never open a real WebSocket.** `vitest.config.ts` sets
  `envDir: false`, so a developer's `.env.local` (which points `VITE_CENTRAL_MANAGER_API_URL` at
  live stage) never reaches `import.meta.env` — only `VITE_*` exported in the shell does, as in CI,
  which exports none; and [`failOnRealWebSocket.ts`](src/testSetup/failOnRealWebSocket.ts)
  replaces `WebSocket` with an inert stand-in that fails any test constructing one. A test that
  needs a socket stubs it with `vi.stubGlobal('WebSocket', …)`. Under jsdom a real socket cannot
  work anyway — its `open` event throws an uncaught realm-mismatch `TypeError` that fails a run of
  green tests (HarperFast/studio#1689).

- [`src/features/search/DESIGN.md`](src/features/search/DESIGN.md) — global search loading, shared-query ownership, session isolation, and shortcut behavior.
