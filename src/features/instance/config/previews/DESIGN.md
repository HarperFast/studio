# PR previews — design notes

## The cluster owns them

Harper's `enable_previews`, `disable_previews` and `get_preview_policy` hold the names, the reconcile rules and the
teardown order, so Studio only collects the inputs and shows the answers (harper `security/DESIGN.md`, "PR previews are
enabled by the cluster"). Central Manager has no part in the operations. The panel uses the same instance client as the
rest of the page, so a connection that falls back to the Fabric Connect proxy carries these calls too, unchanged. The
one Central Manager call here is the existing secrets key lookup for a managed cluster, which the Secrets page makes too.

`audience` never comes from the client's `baseURL`, which is the proxy's on that fallback. It comes from the cluster's
own record, then the auth store, and `actionsAudience` (`config/githubActions/`, shared with Deploy from GitHub)
refuses a proxy URL. On an instance page it is still the cluster's URL, because previews belong to the cluster.

## The version floor is 5.4.0-alpha.2, not 5.4.0-alpha.1

`5.4.0-alpha.1` was tagged at `e942ebef8`, before harper#3617 merged as `4ed1155ed`, and the package npm serves as that
version has no `enable_previews`. Harper `main` still called itself `5.4.0-alpha.1` when this was built, so a local build
of `main` reads as too old until its version moves. Any later prerelease, or `5.4.0`, passes. Both the catalog's `addedIn`
and `supportsPreviews` use this floor.

## `previewSetupState` has three states, because `enabled: false` means two things

`get_preview_policy` reports each record it can't find in `problems`, so an application that never had previews answers
`enabled: false` with four problems. Showing those would alarm someone who hasn't done anything. `off` is that case
exactly: no grant, no policies, and every problem a missing record. Anything else with `enabled: false` is `incomplete`,
which is a damaged setup or a disable that stopped, and the page shows its problems and offers the disable that resumes.

## Failures render beside what failed

A 409 from enable is an answer meant for a person, and it spans several lines, so all three mutations opt out of the
global toast and render inline. A 4xx is not reported to RUM. A 5xx or a network failure still is, with
`reportUnlessOffline` at mutation level, because skipping the toast also skips `errorHandler`'s report (`AGENTS.md`, "Dropping `errorHandler`
from an `onError` also drops the RUM report").

An unanswered `disable_previews` is safe to repeat: it resumes. So the panel always offers the rerun, even though the
global copy for an unanswered write warns against repeating one.

`drop_component` shows each peer's result, which is why it sets `keepReplicationFailures`: the shared interceptor
otherwise turns a failed peer into a rejected string, and the peers that did drop it are lost.

## The private repository credential is sealed here, not sent to the CLI

The epic's goal is one toggle and one workflow file, and the CLI needs a checkout of the repository. Studio already
seals secrets in the browser, so `PreviewCredential` does what `harper preview setup credential=true` does: `set_secret`
without grants, then `grant_secret` to `<app>-pr-*`, under the name harper's `deriveGitSecretName` gives that pattern.
The two calls matter, because `set_secret` with `grants` replaces the row's grants and would drop one someone added.

GitHub answers an anonymous lookup of a private repository with a 404, so the panel can't tell private from mistyped. It
asks for the token whenever the lookup didn't find the repository, and says so in those words. The same 404 hides the
repository's spelling, which `workflow_ref` needs exactly, so the form takes the id and the name together from one
`gh api` line rather than trusting what was typed, and refuses a line for another repository.

Whether a token is sealed decides whether the workflow passes `credential: true`, so the workflow is held back until
the secrets are read, and says it may be missing the flag when they can't be. Showing it earlier would hand out a file
that leaves out a sealed token.

## A preview's Application menu opens its application's previews

A preview has no previews of its own, so its menu item leads to the page of the application it previews, which lists
and deletes it.

## The repository lookup is shared

`integrations/github/lookUpGitHubRepository.ts` belongs to neither panel. Deploy from GitHub (studio#1788) needs the same
id, and the same parse of what people paste. The id has to be GitHub's, and so does the spelling: `workflow_ref` is
compared byte for byte, so `harperfast/studio` would never match `HarperFast/studio`.

## The workflow runs deploy-action

The file the panel hands out is `HarperFast/deploy-action`'s `examples/preview.yaml` (harper#3055), with this policy's
application, branch and environments. The action holds the lifecycle that harper's `starterPreviewWorkflow` spells out
in shell: deploy only while the PR is open at that commit, drop on close once a running deploy lets go, keep a reopened
PR's preview. It also keeps a PR comment and a GitHub Deployment, which is why both jobs get `pull-requests: write` and
`deployments: write`. Its default CLI range, `>=5.4.0-alpha.1 <6`, takes 5.4's prereleases, so the panel no longer
writes the cluster's version into the file.

Only the deploy names `domain`, `credential` and `branched_databases`, and only when they differ from the action's
defaults: the drop reads none of them. Every value from the policy is written as a quoted string, so a host suffix or an
environment name holding a newline can't add a step to a job that holds `id-token: write`. The file names `@v1`, which exists once deploy-action#1 merges and is tagged, so
this ships after it.

## The workflow stays on `pull_request_target`; GitHub's block is answered with a step

From 2026-12-02 GitHub blocks `pull_request_target` in public repositories unless an Actions event policy allows it.
The trigger can't move to `pull_request`: the cluster's trust policies pin `event_name` to `pull_request_target`
(harper `components/previewOperations.ts`), and the identity is safe only because GitHub runs the workflow definition
from the base repository's default branch, never from the PR.

The allow is a repository or organization setting (Settings → Actions → Policies, a Restrict events rule scoped to the
workflow file), not something a workflow file can opt into, and Studio holds no GitHub credential to create it. So
`PreviewWorkflowInstructions` hands it over as a step, targeted at the same `workflowPath` as the commit step: a policy
permits only the events it lists, so one aimed at every workflow would block the repository's other events. An
organization policy also targets the repository, because GitHub treats repository and file path as separate conditions
and a path alone matches that file in every repository. The step
shows for every repository, because the anonymous lookup answers 404 for a private repository and a mistyped one alike,
and hiding it on "not found" would hide it from a public repository whose lookup failed.

## A drop replicates from any page of a cluster

A preview is on every node, so a drop from one instance's page has to reach the rest. It replicates whenever the route
has a cluster, not only when the entity is one. Local Studio has no cluster, and `replicated: true` fails there.
