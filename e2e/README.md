# studio integration tests

Playwright end-to-end tests that drive the real studio UI to catch regressions.

This is a **standalone project** — it is deliberately _not_ part of the app's pnpm
workspace, so its dependencies and browser downloads stay out of the app build. It
holds only the narrow, disposable credentials it needs, never the app's `.env.local`.

## The two lanes

This harness is designed around one rule: **never run untrusted PR code in the same
context that holds real credentials, email, and network egress.**

|           | **Trusted lane** (daily + merge-to-`stage`) | **PR lane** (allowlisted authors)      |
| --------- | ------------------------------------------- | -------------------------------------- |
| Target    | Deployed dev app (`PLAYWRIGHT_BASE_URL`)    | A sandboxed build of the PR            |
| LLM role  | Triages failures only                       | Reads diff, adapts/adds tests          |
| Creds     | Disposable test account                     | Burnable throwaway; **no live email**  |
| Isolation | Sandboxed (container + egress allowlist)    | Container + egress allowlist           |
| Output    | Failure → issue/PR you review               | Proposed test diffs → PR **you** merge |

The **control plane** that runs these lanes autonomously — the trusted-lane scheduler
(launchd: daily + merge-to-`stage`), the untrusted-PR sandbox + egress lock, and the LLM
triage/adapter prompts — lives in a separate repo,
[`studio-e2e-harness`](https://github.com/HarperFast/studio-e2e-harness), deliberately kept
out of this repo so a studio PR can't alter what decides whether or how its code is run. The
**specs stay here**, co-located with the app for local dev; both lanes exercise these same
files. Run them locally with the commands below.

A spec only means something against a deployment of **its own commit**. `dev` is an
integration branch that does not track `stage`, so `stage`'s specs against the dev site fail for
every feature dev lacks — all 36 failures in the 2026-09-25 trusted-lane run were that. The trusted
lane still runs exactly that pairing until the harness tests the commit each site serves, a change
that belongs in studio-e2e-harness; until it lands, its failures on features dev lacks are skew,
not regressions.

**Post-deploy check.** `deploy-dev.yaml` and `deploy-stage.yaml` also run these specs right after
each deploy, from the deployed commit, and a red suite fails that deploy run (`.github/deploying.md`, "Post-deploy
e2e"). It publishes no traces or screenshots — this repo is public — so debug a failure with the
repro command in the job summary.

## Running it

### 1. During local development — against your running UI (fastest feedback)

While developing studio (with `pnpm dev` running on :5173), point the tests at your local
UI so regressions surface as you edit:

```bash
cd e2e
pnpm install && pnpm install:browser   # one time
pnpm test:local:ui                      # UI mode: watch, pick tests, time-travel debug
pnpm test:local                         # headless, one-shot
```

`test:local*` target `http://localhost:5173` and reuse your running dev server (or start one
if none). The **anon** specs (sign-in, verification screens) need no credentials — ideal for
spotting UI regressions while you work. Note your local dev server talks to the **stage**
backend (per `.env.local`), so the **authed** + round-trip specs need a test account valid on
_that_ backend in `.env.e2e`; without it they skip cleanly. `pnpm test:local:ui` (Playwright
UI mode) is the tightest loop — live re-run + step-through.

### 2. Headless against the deployed dev app (what the trusted lane runs)

```bash
cd e2e
cp .env.e2e.example .env.e2e     # disposable test account + Mailosaur (optional for anon specs)
pnpm install && pnpm install:browser
pnpm test                        # runs against https://dev.studio.harperfabric.com by default
```

`pnpm test` runs the functional specs (green out of the box); it excludes the `@visual`
pixel-diff test, which needs a baseline first (see below).

Useful:

- `pnpm test:visual` — visual regression only (needs baselines)
- `pnpm test:all` — functional + visual
- `pnpm test:ui` / `pnpm test:headed` — interactive / headed (deployed target)
- `pnpm report` — open the last HTML report
- `pnpm codegen` — record selectors against a running target

### 3. In the container (canonical / for baselines)

```bash
cd e2e
docker compose run --rm e2e
```

Use this whenever screenshots are involved — see below. From the **repo root**, these are also
exposed as scripts so you don't have to remember the compose invocation:

```bash
npm run test:e2e:docker      # run the suite in the canonical Linux container
npm run test:e2e:snapshots   # (re)generate the *-linux screenshot baselines
```

## Screenshot baselines

Visual assertions (`toHaveScreenshot`) are pixel-compared, so font antialiasing must
match. **Generate and commit baselines only from the Linux container** — host-generated
`*-darwin` / `*-win32` snapshots are gitignored on purpose.

```bash
docker compose run --rm e2e pnpm update-snapshots   # regenerate, then review the diff before committing
```

## Layout

```
e2e/
  playwright.config.ts   projects: setup (login) → authed; anon (no session); unit (no browser)
  tests/
    auth.setup.ts            logs in via UI once, saves cookie storageState
    <feature>.anon.spec.ts   one page or flow each, signed out or on a mocked API
    signup-verification.anon.spec.ts  full signup → email → verify → login round-trip, on the real API
    org-users.authed.spec.ts app shell + org users list (needs a test account)
    mockStudio.ts            a mocked signed-in Studio, and a mocked cluster to connect to
    mockCentralManager.ts    a mocked account and its session: signed out, a member's role, or staff
    mockStripe.ts            a mocked Stripe, for a card that its bank must authorize
    mockClusterHosts.ts      a cluster at its own addresses, how each lets you in, and Fabric's proxy to it
    mockNodes.ts             a cluster on two nodes, which can differ and go down
    mockTables.ts            Harper's answers for tables that a spec holds in memory
    mockApplications.ts      Harper's answers for applications that a spec holds in memory
    monaco.ts                finds a Monaco editor and replaces its text
    mail.ts                  Mailosaur wrapper (controlled inbox)
    accountCleanup.ts        self-deletes the round-trip's throwaway account
    *.unit.spec.ts           tests of those helpers against in-process fakes
    testData.ts              shared fixtures
  Dockerfile / docker-compose.yml / .dockerignore
  .env.e2e.example         copy to .env.e2e (gitignored)
```

Naming drives which project runs a spec: `*.anon.spec.ts` = no session,
`*.authed.spec.ts` = logged-in, `*.unit.spec.ts` = no browser, target, or credentials
(`pnpm test:unit`, which also keeps a localhost `PLAYWRIGHT_BASE_URL` from starting the dev server).

## Conventions worth knowing

- **Hash routing.** Routes are `/#/sign-in`, `/#/verifying`, `/#/<orgId>/users`.
- **No test-ids** in these flows — drive by role/label/text (`getByRole`, `getByLabel`).
  The only `data-testid`s in the app are in instance analytics.
- **Auth is a cookie** (`POST /Login/`); the `Studio:PotentiallyAuthenticated:<entity>`
  localStorage flag is only a hint. `storageState` captures the cookie.
- **Sign-in, sign-up and forgot-password render every submit failure inline**
  (`p[role="alert"][data-slot="form-message"]`). Don't write a case that expects forgot-password to
  reveal whether an account exists — that page deliberately answers the same way either way. Errors
  elsewhere are Sonner toasts, which `toast(page, text)` in `mockStudio.ts` finds.
- **Mock the API with `mockStudio.ts`** unless the flow needs the real one. `mockSignedInStudio` answers
  central manager for the owner of one organization with one running cluster.
  `connectToCluster(page, answers)` answers that cluster's operations, records as CBOR like the real
  one, and returns what the page sent.
- **Use `mockCentralManager.ts` where the account matters**: signing in, what a role may do, what staff
  see. `mockAccount(page, answers, user)` opens Studio signed in as `user` and returns what the page
  asked central manager to do. `centralManager()` starts signed out, and can serve several tabs that
  share its session.
- **Copy a mock's answers from the real server**, not from what Studio expects: a mock that shares
  Studio's mistake hides it. For a cluster, post the operation to a local Harper.
- **Look for what stays before what is gone.** An open dialog hides the page behind it from
  `getByRole`, so a check that a row has disappeared passes at once. Expect a row that stays first.
- **Make a new spec fail once.** Break the behavior it covers and see it go red before you trust it.
- **Verification is link/token-based** (`/#/verify-email?token=`) — no numeric code.

## Email round-trip (Mailosaur)

`signup-verification.anon.spec.ts` does the full loop: sign up with a fresh controlled
address → fetch the email via Mailosaur → follow the `?token=` link → confirm the account
is verified by signing in without bouncing to `/#/verifying`. Config: set
`MAILOSAUR_API_KEY` and `MAILOSAUR_SERVER_ID` in `.env.e2e` (see `mail.ts`). Afterwards it deletes
only the mail sent to the address it signed up with: the Mailosaur server is shared by every lane and
developer, so purging the whole server would delete another run's verification email mid-wait.

Three operational gotchas:

- **Signup is domain-allowlisted.** central-manager `User.allowCreate` rejects signup (403)
  unless the email domain matches the `ALLOWLIST_EMAIL_DOMAINS` Configuration record. The
  Mailosaur server domain (or a Mailosaur custom domain under an already-allowlisted domain)
  must be in that list; otherwise the round-trip **fails** with a pointer to this, unless the
  explicit escape hatch `E2E_ALLOW_SIGNUP_403_SKIP=1` is set (a 403 is at least as likely to be an
  authz/WAF regression as a misconfigured allowlist, so failing is the safe default).
- **Stage enforces reCAPTCHA.** After the allowlist, a stage (or prod) central-manager scores the
  signup's reCAPTCHA token and refuses a low score with 403 `Verification failed`; a headless
  browser on a CI runner scores low. On a test environment, set the `RECAPTCHA_MIN_SCORE`
  Configuration row to `0`. The failure message says which check refused the signup and whether
  the page sent a token at all.
- **Account churn.** Each run creates a real account on the backend; the spec self-deletes it in a
  `finally` (see `accountCleanup.ts`). The delete goes to the API the signup request actually
  reached, not to `PLAYWRIGHT_BASE_URL`: on a localhost target the dev server serves only the UI and
  the API is wherever its `VITE_CENTRAL_MANAGER_API_URL` points (stage, per `.env.local`). A cleanup
  that cannot delete the account **fails the test** and names the leaked address — including after a
  failure before login, which has no session to delete with. Sweep any address it names.

## Roadmap

**Automation + PR-lane isolation are built** — they live in the
[`studio-e2e-harness`](https://github.com/HarperFast/studio-e2e-harness) control plane: a
launchd trusted lane (daily + merge-to-`stage` poll, LLM triage into issues) and a hardened,
egress-locked sandbox that builds + tests untrusted PR code, with proposed spec changes landing
as review PRs (never auto-merged — a malicious PR must not be able to neuter the very test that
would catch it).

## Skips are deliberate, and narrow

A monitor that skips is a monitor that lies. These specs **fail rather than skip whenever a
prerequisite they were _given_ stops working** — the disposition is decided here, in the specs, so
it does not depend on what any runner happens to check:

- **Unresolvable organization** → failure (a broken post-login redirect or org picker looks exactly
  like "no org"). Opt out with `E2E_ALLOW_NO_ORG=1` for an account that genuinely has none.
- **Signup 403** → failure (as likely an authz/WAF regression as the email-domain gate). Opt out
  with `E2E_ALLOW_SIGNUP_403_SKIP=1` once you've confirmed it's `ALLOWLIST_EMAIL_DOMAINS`; the
  opt-out covers only a `Forbidden` refusal, never reCAPTCHA's `Verification failed`.
- **Org-users 403** → failure (as likely an authz regression as a provisioning gap). Opt out with
  `E2E_ALLOW_ORG_USERS_403_SKIP=1` once you've confirmed the account simply lacks users-view.

None of those variables is set by the automated lanes.

What remains a skip is only the case where the environment genuinely cannot run a spec at all — no
test account (`PLAYWRIGHT_USER_*`), no Mailosaur config, or a local dev server that lacks what every
deployed build has: files named by their hash, or a Stripe key (`VITE_PUBLIC_STRIPE_KEY`). Those are
absence-of-configuration, not ambiguity, and they are visible as `skipped` in the report.

Neither credentialed lane reports such a run as passing, so a deleted or renamed credential fails
the lane instead of leaving the authed specs quietly skipped (a wrong password already fails
`auth.setup.ts` at login):

- **Post-deploy check** — `judge()` in `.github/actions/studio-e2e/postDeploy.ts` counts every
  skipped spec as a failure (`.github/deploying.md`, "Post-deploy e2e").
- **Harness trusted lane** — `trusted/run-trusted.sh` in
  [`studio-e2e-harness`](https://github.com/HarperFast/studio-e2e-harness) refuses to start
  without `PLAYWRIGHT_USER_EMAIL` / `PLAYWRIGHT_USER_PASSWORD`, and fails a run whose skipped count
  exceeds `STUDIO_E2E_MAX_SKIPPED` (default 0).

Two runs still pass with skipped specs. The harness's PR lane injects no credentials, so its authed
specs always skip; it is experimental and off unless `PR_LANE_EXPERIMENTAL=1`, and its green
verifies almost nothing. A local `pnpm test` also exits 0 with skipped specs, which is what lets
the anon specs run without a test account.
