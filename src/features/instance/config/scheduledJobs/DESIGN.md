# Scheduled jobs — design notes

## What the page reads

Harper's scheduler (harper `resources/scheduler`, harper#951) has no operation that lists jobs, runs one or pauses one.
So the page reads three things Studio could already read:

- each app's config file, through `get_component_file`, for the jobs themselves
- `get_components`, for the apps, their files, whether a deploy owns them, and whether their scheduler failed to load
- `read_log`, filtered on `scheduler`, for what the jobs did

Harper reads an app's config from `harper-config.yaml`, then `harperdb-config.yaml`, then `config.yaml`
(`components/componentLoader.ts`), so the page does too. The version floor is `5.2.0-beta.2`, the first tag with the
scheduler. `5.2.0-beta.1` predates it.

## Last runs: `hdb_scheduler_state` from 5.4.0-beta.1, Harper's log before it

Each job's last run, and the leader's heartbeat, are in `system.hdb_scheduler_state`. Before harper#2122 (first tagged
in `v5.4.0-beta.1`, first on npm as `5.4.0-beta.2`) no caller could read it. A super user's system-table grants came from
the static `json/systemSchema.json` (`security/user.ts`), and this table is defined at runtime by `table()` in
`resources/scheduler/engine.ts`, so `verifyPerms` reported it as missing (harper#2120). On 5.3.5 `search_by_value`,
`search_by_id`, `sql` and `describe_table` all answered 403 `Table 'system.hdb_scheduler_state' does not exist`, even
after a restart, while `describe_database` listed the table with four rows. Each refusal also writes an error to the
customer's log. On 5.4.0-beta.2 the same `search_by_value` returns the rows.

So Studio reads the table only from `SCHEDULER_STATE_READABLE_FROM` (`5.4.0-beta.1`). A job's row is `job:<app>:<name>`,
and a row with only `firstSeenAt` hasn't run yet. A table that doesn't exist yet, because no app with jobs has loaded,
still answers that same 403, and the page reads it as no runs. On 5.4.0-beta.2 that refusal still logs two errors that
name the table, which the page's own `scheduler` log read then picks up, so the page reads the table only once a config
file declares a job. If the read fails any other way, the page says so and falls back to the log.

Below that version, and on that fallback, the page shows what Harper logs. These lines are worded the same from
5.2.0-beta.2 through 5.3.5:

- every failed run, at `warn`: `Job job:<app>:<name> failed after <n>ms: <error>`
- every takeover, at `info`: `Scheduler leader started on <node>`
- an app whose jobs stop it loading, at `error`: `… for application '<app>' due to: <reason>`

A successful run is logged only at `trace`, so the column is then "Last failure", and the page says why. A leader that
keeps leading logs nothing, so the leader line is the last takeover, which can be old. On a cluster the read is
replicated, because the leader can be any node. The log is read on every version, since load errors are only there.

`read_log` with `order: 'desc'` reads about the last 1,000 lines (Harper sizes its tail at 200 bytes a line) and keeps
the oldest 1,000 matches in it. Failure lines are shorter, so a job failing every minute fills that with the oldest and
hides the newest. When a node's read comes back full, the page reads on with `from` set to its newest line, up to four
reads in all. A read with `from` scans the whole file on every node, which is why it isn't the first read, and why the log
is read again on Refresh or a return to the page, not each time the tab regains focus.

## Harper's own load error, and where it goes missing

When a job stops an app loading, `get_components` only says `<app>.scheduler` failed, with the message
`Could not load component '<app>.scheduler'`. Harper's reason is in its log, from every worker after the first: the first
worker prints it to the console instead (`getWorkerIndex() === 0 ? console : harperLogger`). A Fabric node runs several
workers, so the reason is there. A one-thread instance never logs it, and the page says so and points at the problems
Studio found itself.

## Studio checks a job the way Harper does

`schedule.ts` ports Harper's cron parser and its interval and timezone checks, with Harper's messages. `jobsConfig.ts`
runs Harper's checks on each entry in Harper's order, and then flags duplicate names. `schedule.test.ts` holds Harper's
own verdicts on a set of cron expressions and intervals, captured from harper 5.3.5's code, so the port can't drift
without a test failing.

Studio can't check that a handler's export exists the way Harper does, by importing it. It lists the exports it can see
in the file's text and warns about a name it can't find, and it flags a handler file that isn't in the app.

## Edits keep the file

The `yaml` Document API edits the file in place, so comments, other keys and a value's own inline comment survive. New
keys go in the documented order. A cron expression is written in single quotes, since a bare `*` or `@daily` is YAML
syntax. A `jobs:` list written flush with its key stays that way. An edited job loses any key Harper refuses, such as a
misspelt `timeZone`: the form replaces the job, and keeping the key would keep the app from loading.

An app with no config file gets a new `config.yaml` that starts from Harper's defaults (`components/DEFAULT_CONFIG.ts`).
Without them the app would stop loading its REST, schema, resources and static files.

A dialog keeps the file's text from when it opened, and the save compares against that, not the latest the page holds.
A job is found by its position, so a refetch while the dialog is open could otherwise pair that position with a file
where someone inserted a job above it, and change or remove the wrong one.

Before writing, the save re-reads the components tree and the file, and refuses if either changed since that text, or
if a deploy has since made the app one Studio won't change. Nothing else stops two people's edits overwriting each
other. It writes with `set_component_file`, replicated on a cluster, as the editor does, and under the locks an
editor save takes, held from the re-read through the write, so a rename of the file in another tab can't land between
them (the Applications [`DESIGN.md`](../../applications/DESIGN.md), under "Saving a file").

Saving sets `restartRequired`, and Harper keeps running the old jobs until a restart (checked on 5.3.5). So the page
offers the same restart as the editor's menu. It offers it after a save whose answer was lost too, since that write may
have landed, and a restart that was already running when a save landed leaves the prompt up.

## What Studio won't edit

An app deployed from a package, a pull request preview, or a platform-managed component shows its jobs read-only, since
the next deploy replaces its config. So does an app whose config isn't valid YAML, can't be read as data (an alias to
an anchor that's never set parses cleanly and then throws), or whose `scheduler` isn't a set of keys or whose
`scheduler.jobs` isn't a list: Studio won't rewrite a file it can't read, or replace a value it doesn't understand.
