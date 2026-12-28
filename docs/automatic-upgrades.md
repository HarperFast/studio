# Automatic upgrades in Studio — screens and routes

Central Manager (CM) upgrades Fabric clusters automatically each month
([central-manager#1177](https://github.com/HarperFast/central-manager/issues/1177)). This document lists the Studio
screens that go with it: where each one sits, which CM routes it calls, who can see and change what, and how it stays
hidden until CM turns the feature on. It covers the customer screens
([#2092](https://github.com/HarperFast/studio/issues/2092), [#2093](https://github.com/HarperFast/studio/issues/2093))
and the staff pages ([#2094](https://github.com/HarperFast/studio/issues/2094)).

Routes are as CM's code documents them at
[`4b0ee8b1`](https://github.com/HarperFast/central-manager/commit/4b0ee8b1c1a41bc2e8fc38f0833a825bfb0afa80), the
head of `live-upgrade-scheduler` ([central-manager#1280](https://github.com/HarperFast/central-manager/pull/1280)).
Where this list differs from the issue text, the code wins; the differences are at the end.

## Hidden until CM turns it on

Studio has no feature flags. CM ships the feature off and turns it on per upgrade track with `AUTO_UPGRADE_MODE`
(`off`, `dry-run`, then `free`, `standard`, `all`). So the signal has to come from CM, per organization.

**The gate.** `GET /UpgradeSchedule/?organizationId=<org>` answers 404 until a live mode covers that organization's
track, and also on a CM that predates the route. Studio reads a 200 as "upgrades are on for this organization", and a
404 or 403 as "off". The off answer is ordinary data, not an error: no toast, no retry. Studio reads it again every five
minutes; a "yes" older than fifteen minutes (three missed reads) stops counting, and the page says it couldn't check
when the read failed. Every upgrade screen, menu
item and control below waits for that answer, and Studio calls none of the routes behind it until the answer is 200.

That matters because several of those routes do not answer 404 when the mode is off. They are already on CM's main
branch, so a deployed CM serves them before upgrades start:

| Route                                                           | Answers while the mode is off | Studio waits for the gate |
| --------------------------------------------------------------- | ----------------------------- | ------------------------- |
| `GET /UpgradeSchedule/`, `PATCH /UpgradeSchedule/:org`          | 404                           | it is the gate            |
| `GET /UpgradeCycle/?organizationId=`, `PATCH /UpgradeCycle/:id` | 404                           | yes                       |
| `GET /Cluster/:id/upgrades`                                     | 404                           | yes                       |
| `GET`/`PUT /NotificationSettings/:org`                          | 200                           | yes                       |
| `GET`/`PUT /NotificationPreference/:org`                        | 200                           | yes                       |
| `GET /Cluster/:id/linkedClusters`, `/linkableClusters`          | 200                           | yes                       |
| `PUT /Cluster/:id` with `upgradeBeforeClusterId`                | 200                           | yes                       |
| `GET /OrganizationLink/?organizationId=`                        | 200                           | yes                       |
| `GET /OrganizationNotification/?organizationId=` + its socket   | 200 (an empty list)           | no, see below             |

**Organization notices are the one exception.** Studio reads an organization's notices whatever the gate says: staff
can post one to an organization independently of upgrades (#2094), and an empty list shows nothing new. A 404 (an
older CM) stops Studio asking for that organization's notices. Only monthly-cycle notices follow the gate in the bell
and the banner (below).

A page opened by URL while the gate is off shows a plain "not available" message instead of its content.

## Types

`pnpm update-sdk` reads Harper's generated `/openapi` from a deployed CM, and no deployed CM serves these routes yet.
`src/integrations/api/api.unreleased.gen.d.ts` is generated instead from the `openapi.json` committed in CM at the
commit above, with the same openapi-typescript flags as `update-sdk`. `src/config/typedAxios.ts` adds its paths under
the deployed ones, so a path in both keeps its deployed type. Once a deployed CM serves these routes, `update-sdk`
picks them up and the second file can go.

That spec types each route's flat fields. The nested objects (a schedule's `slot`, `hold`, `nextCycle`; a cycle's
`moved`, `pins`, `clusters`; a notice's `timeline`; a link's `production` and `stage`) come out untyped, so each
feature narrows them in its own view types, written from the CM doc blocks.

## Customer screens

"Admin" means an organization admin (`role` is `admin`), or the core super user. CM also lets staff holding a staff
permission do some of these; that permission is named where it applies.

| Screen                | Where                                                                               | CM routes                                                                                                                                         | Who sees it                        | Who can change it                                                                        |
| --------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------------- |
| Notices               | The bell, the banner and `/notifications`                                           | `GET /OrganizationNotification/?organizationId=` and its WebSocket                                                                                | Every member                       | Nobody: read-only; dismissing is local                                                   |
| Your email preference | `/notifications`, one switch per organization                                       | `GET`/`PUT /NotificationPreference/:org`                                                                                                          | Every member, where the gate is on | Each member, for themself only                                                           |
| Notification settings | Organization menu: Settings › Notifications                                         | `GET`/`PUT /NotificationSettings/:org`                                                                                                            | Admins, where the gate is on       | Admins                                                                                   |
| Upgrades              | Organization menu: Upgrades                                                         | `GET /UpgradeSchedule/`, `GET /UpgradeCycle/?organizationId=`, `PATCH /UpgradeCycle/:id`, `PATCH /UpgradeSchedule/:org`, `GET /OrganizationLink/` | Every member, where the gate is on | Admins, or staff with `upgradePolicy:manage`: move a date earlier, the conservative hold |
| Upgrade history       | Cluster menu, next to Version                                                       | `GET /Cluster/:id/upgrades`                                                                                                                       | Members who can view the cluster   | Nobody: read-only                                                                        |
| Stage link            | Cluster menu, with the cluster's settings (Scaling, Version, Domains, Record Locks) | `GET /Cluster/:id/linkedClusters`, `GET /Cluster/:id/linkableClusters`, `PUT /Cluster/:id`                                                        | Members who can update the cluster | Admins, or staff with `cluster:update`                                                   |
| Linked organizations  | The Upgrades page, read-only                                                        | `GET /OrganizationLink/?organizationId=`                                                                                                          | Every member, where the gate is on | Nobody here: staff link organizations (#2094)                                            |

Upgrade history and the stage link follow Version's rules too: they show only for a cluster that is not deleted and
not self-hosted, since CM upgrades only the clusters it hosts.

Server refusals are shown as CM words them, next to the control that caused them. CM writes them for customers
("A date can move earlier only, never later than the slot's …", "The stage upgrade has started"), so Studio adds no
second wording.

### Notices

The bell, the banner and the notifications page show global `SystemStatus` notices, as before, together with each
organization's notices. Studio reads the organizations the user is a member of from `GET /User/current`, skipping
memberships that need an OAuth sign-in first. It reads every one, not only the organization in the URL, because CM's
notice email links to `/#/notifications`, which names none.

- **Live updates.** Each organization whose list answered gets an authenticated WebSocket to
  `/OrganizationNotification/?organizationId=<org>` (CM refuses API tokens there; Studio uses the session). A message
  only tells Studio to read the list again; the REST list stays the one source of truth, since the socket never
  reports deletions. The 60-second poll stays as a backstop, as for `SystemStatus`.
- **How many organizations.** The bell, the banner and the sockets cover ten memberships: the organization in the URL, then the first by name. The
  notifications page reads every membership while it is open. The bell says when it covers only some of them and
  points to the notifications page.
- **Saying there is nothing.** The bell and the notifications page say "all caught up" or "no notifications" only
  once every read answered empty. Until then they say they are loading; a failed read says so with a retry, and a
  failed refresh keeps what was read before and says that too.
- **An upgrade cycle is one notice.** CM updates it at each step and appends to its `timeline`. The notifications page
  shows the whole timeline; the bell and the banner show the latest step. Upgrade notices (`type: 'upgrade'`) show as
  warnings, like maintenance, and link to the organization's Upgrades page (a cluster's upgrade history, for a notice
  about one cluster) when they carry no `url` of their own and the gate is on. A step carries no severity, so Studio
  reads its key (an end step's as the key it names: `ended:skipped` is a skip). The most serious step since the notice
  last ended or was reopened gives the notice its severity and a counted label ("1 cluster did not upgrade") in the
  bell, the banner and the notifications page, beside the latest step: CM writes one step per cluster result, so a
  routine step can follow a failure. `cluster-failed:`, `stuck:`, `missed` and `cluster-missed:` are critical; skipped
  steps are warnings. CM's notice email links to the notifications page, and its text sends readers on to the
  Upgrades page.
- **Cycle notices follow the mode.** CM stops delivering a monthly-cycle notice (`source: 'upgrade-cycle'`) when the
  mode stops covering its cycle. Studio does the same in the bell and the banner: such a notice shows there only while
  its organization's gate is on. The notifications page keeps it as history. Notices of other producers (staff, an
  urgent fix, a rollback) are not gated.
- **Dismissing a notice that grows (decision).** A dismissal is stored on the device (`AckedNotificationIds`), as for
  global notices. For an organization notice it records the notice and its number of steps, so the notice shows
  again when it gains a step: a later failed step must not hide behind a dismissed "scheduled" one. Every change CM
  shows members appends a step, a reopened notice included.

### Notification settings and the email preference

The settings page holds what CM sends beyond Studio: up to ten extra email addresses, and one webhook URL with its
signing secret. CM returns the secret only in the response that created it (the first URL, or a rotation), so Studio
shows it once and never stores it. Saving sends the whole form, since CM's `PUT` replaces both lists; the last save
wins. Removing the webhook (which deletes its secret) or replacing the secret asks first, naming the URL.

Each member chooses for themself whether the organization's notices reach them by email. Admins get them unless they
turn them off; other members only if they turn them on. The switch sits on the notifications page, which is where the
email links.

### Upgrades

For the organization: its track and monthly slot (week, weekday and hour in UTC, off-hours), the next cycle (status,
notice, stage and production dates, any date an admin moved, the build chosen per Harper major once it is chosen, the
hold as the cycle applied it), each cluster's upgrade in that cycle (role, versions, status, reason), the next twelve
months' dates with blackouts and skipped months, and the linked organizations. An organization with only free
clusters has no slot: it shows its next round instead.

The schedule states the notice lead and the stage-to-production gap only from CM's `noticeLeadBusinessDays` and
`productionGapDays` (added in [`108f3095`](https://github.com/HarperFast/central-manager/commit/108f309519b4107605f28b43df31cf91ad630175));
a CM without them gets no statement of either, and no upgrade hours are stated. A skipped, missed or failed row shows
its target and the version it stayed on, never a version arrow, and a skip reason a CM before `108f3095` stored in
staff wording is shown in CM's customer wording.

- **Each cluster's part** comes from the organization's cycle list, not the cycle by id: a free-tier round is one
  cycle shared by many organizations, and CM answers the by-id read for whichever of the user's organizations it tries
  first. The list gives each cycle with only that organization's clusters.
- **Move a date earlier.** For the stage or the production date of this cycle only, never later than the slot, until
  the day before it. Times are entered and shown in UTC, as CM's window is defined. The move is confirmed with the
  current and the proposed time; setting, replacing or clearing a stage link is confirmed the same way.
- **The conservative hold.** On the conservative track only. CM keeps the standing hold on the schedule
  (`PATCH /UpgradeSchedule/:org`), and each cycle applies it as it stands when it chooses its build, at its stage
  upgrade. So the hold never refuses a change once a cycle has started: the cycle keeps the build it chose, and the
  change applies from the next one. Studio says so beside the switch rather than showing it as locked.

## Manual version changes (decision)

A version change a customer starts goes through the cluster editor (`/edit/version`), and `/scaling` follows its
progress. Studio hides lower versions with a client-side filter (`buildUpgradeVersionOptions`), and CM refuses a
version below the oldest supported build of its major. The product proposal
([central-manager#707](https://github.com/HarperFast/central-manager/issues/707)) asks for a confirmation dialog
before a manual change. That dialog is **out of scope** for these screens: none of them changes a version.

## Staff pages (#2094)

Under `/admin`, in `AdminShell`. Menu items are filtered with `hasStaffPermission`, which reads the combined
permission list from `GET /User/current`; there are no router guards. CM's four upgrade permissions are
`upgrade:read`, `upgradePolicy:manage`, `upgrade:run` and `staffGrant:manage`; the core super user passes every check.

| Page                                                           | CM routes                                                                                                                                                                                                                                                                                     | CM permission                                                                                 |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Releases                                                       | `GET`/`POST /Admin/HarperRelease/`, `PATCH /Admin/HarperRelease/:version`                                                                                                                                                                                                                     | read `upgrade:read`; change `upgradePolicy:manage`, plus `upgrade:run` to roll stages back    |
| Blackouts                                                      | `GET`/`POST /Admin/UpgradeBlackout/`, `PATCH /Admin/UpgradeBlackout/:id`                                                                                                                                                                                                                      | read `upgrade:read`; change `upgradePolicy:manage`                                            |
| Exceptions                                                     | `GET`/`POST /Admin/UpgradeException/`, `PATCH /Admin/UpgradeException/:id`                                                                                                                                                                                                                    | read `upgrade:read`; change `upgradePolicy:manage`                                            |
| Organization (new): track, slot, off-hours, organization links | `GET /Admin/Organization/`, `GET /Admin/UpgradeSchedule/`, `PATCH /Admin/UpgradeSchedule/:org` (slot, off-hours, and `track` to move tracks with the slot), `PATCH /Admin/Organization/:id/` (`upgradeTrack` before a slot exists), `POST /OrganizationLink/`, `DELETE /OrganizationLink/:id` | read `org:read` and `upgrade:read`; track and slot `upgradePolicy:manage`; links `org:update` |
| Mode, plan and status                                          | `GET`/`PATCH /Admin/UpgradeSettings/`, `GET /Admin/Upgrade/plan`, `GET /Admin/Upgrade/status`                                                                                                                                                                                                 | read `upgrade:read`; change `upgradePolicy:manage`                                            |
| Scoped notice form                                             | `POST /Admin/OrganizationNotification/`, on the existing notifications admin page                                                                                                                                                                                                             | `systemStatus:write`                                                                          |
| Permission grants (new)                                        | `GET`/`POST /Admin/StaffPermissionGrant/`, `DELETE /Admin/StaffPermissionGrant/:id`                                                                                                                                                                                                           | `staffGrant:manage`                                                                           |

Emergency, rollback and catch-up upgrades are staff routes (`POST /Admin/Upgrade/:action`, `upgrade:run`) with no
screen.

## Where the code differs from the issues

Checked against CM at `4b0ee8b1`:

- The conservative hold is set with `PATCH /UpgradeSchedule/:organizationId`, not on `UpgradeCycle`.
- The member preference is `/NotificationPreference/:organizationId`, not `/NotificationPreference/`.
- There is no `/Admin/HarperReleaseDefaults` route; release settings are on `/Admin/HarperRelease`.
- Moving an organization between tracks ([central-manager#1265](https://github.com/HarperFast/central-manager/issues/1265))
  is built on the branch: `track` on `PATCH /Admin/UpgradeSchedule/:organizationId`.
- `NotificationSettings` does not yet report unsubscribed addresses
  ([central-manager#1263](https://github.com/HarperFast/central-manager/issues/1263)), so the settings page cannot
  show them.
