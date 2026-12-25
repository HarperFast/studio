# Activity in the notification center

Work that outlives a click (a restart, an import, an export) is listed as an activity instead of a toast that fades
(#1616): in the bell, on the notifications page, and in a strip on the page it was started from. `startActivity`
([`activityStore.ts`](activityStore.ts)) lists it and returns the handle that reports on it.
[`settleWithError`](settleWithError.ts) ends it with whatever its work threw. New `sonner` imports fail lint
(`.oxlintrc.toasts.json`), whose list of exempt files may only shrink (`toastAllowlist.test.ts`).

- **An activity ends once, in one of four ways, and "unknown" is not "failed".** A write nobody answered, a restart not
  seen back and an import Studio stopped following end `unknown`, under the copy from `describeError`. So a result that
  mixes both kinds ends `unknown`: a Cancel or a failure must not hide a write that may have landed. In the same way, a
  cancelled run in which something failed ends `failed`, which the bell counts and a reload keeps.
- **"Accepted" is not "done".** A container operation succeeds with the label "Request accepted", because central manager
  answers before the containers have changed.
- **Unknown outcomes are never dropped or cleared together.** They follow the person to every page until each is
  dismissed, `clearEndedActivities` leaves them, and `MAX_ENDED` doesn't count them.
- **Reporting never affects the work.** No handle method throws, and each does nothing after the end or a sign-out, so a
  loop that outlives its page can go on calling it. Work that can throw past its own `catch` ends `unknown` in a
  `finally` (`LOST_TRACK_DETAIL`), or it would run forever.
- **A reload ends whatever was running.** The loops that did the work die with the page, so `restoreActivities` turns it
  to `unknown`, or to "Stopped" if it was started `readOnly`. The same happens in a duplicated tab, which copies
  `sessionStorage`, so the copy may not claim that the work itself stopped.
- **`title`, `label` and `detail` are stored, so they must be Studio's own words.** What a server said goes in
  `serverMessage`, which stays in memory. Only running work, failures and unknown outcomes are stored, and never on a
  progress update.
- **The list belongs to one account in one tab.** `clearSessionStorage`, which every sign-out runs, empties it and asks
  the work that offers a Cancel to stop. The rest ends unseen, and an export checks `isListed` before it downloads. The
  stored owner covers a sign-out whose write was refused.
- **A failure ended here is still reported to RUM.** Its mutation opts out of the global toast, whose handler also does the
  reporting, so `settleWithError` calls `console.error`.
- **Screen readers hear it from one place**, [`ActivityAnnouncer`](../../components/activity/ActivityAnnouncer.tsx):
  failures and unknown outcomes interrupt, the rest waits. So the lists aren't live regions, and a dialog that repeats a
  failure must not be an alert.
- **Cancel and Dismiss are separate buttons in separate places.** A press meant for Cancel that lands as the work ends
  would otherwise throw away a result nobody has read.
