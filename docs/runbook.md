# Incident and rollback runbook

Use this when the live demo site is broken or looks wrong. It covers the demo Worker, `inhouse-app`, which `deploy.yml`
ships on every merge into `main`. A brand's backend (the product Worker, the hub and their data) is released from the
private ops repo, and its operations are in [runbook-backend.md](runbook-backend.md). Read this top to bottom. Roll back
first, find the cause later.

## What alerts exist

| Alert | Where it arrives | What it means |
|---|---|---|
| `Production check failing` issue, label `monitor`, assigned to the owner | GitHub issues, with the usual issue email | The hourly check (workflow `monitor`, `monitor.yml`) failed: the live page didn't answer 200, isn't the app's page, a deep link or its entry script didn't load. A `deploy` run that fails at or after the promote also opens or comments on this issue. |
| Failed `deploy` run | GitHub Actions, with the failed-run email | A push to `main` didn't fully ship (see "What a failed deploy leaves live"). |
| `House health alert` issue, label `house-health`, assigned to the owner, in the private `inhouse-ops` repo | GitHub issues, with the usual issue email | The ops repo's `house-health.yml` (every 6 hours, on the ops runner) read the house's `/api/health` and found a red signal, amber on `privacy_requests`, `shopify_webhook_secrets` or `egress_record_failed`, a backup or retention signal that isn't ok, a signal the house's release doesn't report (named), or no usable answer. It comments only when the alerts change (a signal, its status or its counts) and closes the issue when health is clean. Silent while the Mac or its runner is off. |
| `client_error` lines | Workers Logs | Browsers reported a crash or an unhandled error (`POST /api/client-error`). Nobody is paged on these. Look at them in triage. |

The monitor comments on the open issue instead of opening a second one. A passing check comments and closes it.

A red `routines` signal (`server/routines/signal.ts`) names counts only. `N last run failed`: a routine's latest finished
run failed (ended with a failure, lost, or refused after thrown submits) in the last 24 hours, and no later run of it
succeeded yet. `N failed 2+ times in 24h`: a routine failed at least twice in the last 24 hours, even if a later run
succeeded. One failure the next run recovered from stays green. A run that ended with a valid result but couldn't
read a tool (`incomplete`: a vendor refused a read, a login ended) counts as a success here, as `not_connected` does:
it says nothing about the build, and Today and the bell already show it. The other parts (`behind`, `system missed`,
`past deadline`, `alarms`) mean what they say; open Routines to find the routine.

### What a failed deploy leaves live

The `deploy` workflow (`deploy.yml`) uploads a new Worker version, smokes its Version URL, then promotes it to 100%.

- Failed before "Promote the version to 100%" (build, upload or the Version URL smoke): the old version is still live.
- The promote retries only Cloudflare's "version not found" (code 100146) answer, which the API can give for a few
  seconds after an upload: after 3, 6, 9 and 12 s. A promote that failed with 100146 on every try left the old version
  live; re-run the job.
- The active-deployment check reads again, after 3, 6, 9 and 12 s, only while Cloudflare still names the old version
  (the status read can lag a promote that succeeded). After that it fails; the new version is probably live, so check
  before re-running.
- Failed at or after the promote (custom domain, active-deployment check or live smoke): the new version may be live.
  Check `npx wrangler deployments list --name inhouse-app` (in `app/`) before you decide.

## Triage in the first 10 minutes

1. **Is it real?** Open the live site in a private window. Hard reload.
2. **Check the monitor issue.** Open issues with the `monitor` label. Note the time of the first failure and what failed
   (page, entry script or deep link).
3. **Check the last deploy.** In Actions, open the latest `deploy` run on `main`. Note its commit, its result and when
   it finished. Its summary names the commit and the Worker version id. A merge makes no GitHub Release
   ([0042](decisions/0042-semver-releases-after-house-qa.md)).
4. **Line up the times.** A failure that starts right after a deploy points at that deploy. A failure with no deploy
   nearby points at Cloudflare or the network. Check the Cloudflare status page.
5. **Read Workers Logs.** Filter for `event` = `client_error`. Each line carries `kind` (`error`, `rejection`,
   `boundary`, `route` or `unknown`), `message`, `stack`, `url`, `release` and `country`. Reports from the `?demo&crash=`
   switches carry `demo: true`: leave those out. The flag is sent by the browser, so anyone posting a
   report can set it; it's a filter for convenience, not proof. Look for one message repeated many times,
   and the first time it appeared. Errors only from old tabs after a deploy are usually a stale lazy route, not an outage.
6. **Decide.** If a deploy caused it, or you can't tell, roll back (next section). Don't debug on the live site.

## Roll back

Rollback moves the live site to an earlier Worker version. It takes seconds and needs no build.

1. **Find the last good version id.** Pick one of:
   - The summary of the last good `deploy` run on `main`: it names the commit and the Worker version id.
   - `npx wrangler deployments list --name inhouse-app`, run in `app/`. It shows only the 10 most recent
     deployments, each with its version id and time. Take the one before the bad deploy. For an older one, use that
     deploy run's summary, or `npx wrangler versions list --name inhouse-app`.
2. **Run the rollback.** Pick one of:
   - Actions, then `deploy`, then Run workflow on `main`, with `rollback_to` set to the version id (a UUID).
   - `gh workflow run deploy -f rollback_to=<version-id>`
3. With `rollback_to` set, the `deploy` workflow skips the build, runs `wrangler rollback`, checks the active
   deployment is that version at 100% and smokes the live site. A rollback and a deploy share one concurrency
   group (`production`), so they queue and never run at the same time. A push that lands while a
   rollback waits cancels the waiting rollback (its run shows cancelled): run it again after that deploy. A rollback run can't be re-run; dispatch a new one.

If the workflow itself is broken, run this by hand in `app/`, with the Cloudflare login:
`npx wrangler rollback <version-id> --name inhouse-app -y -m "<reason>"`

### What rollback can't undo

- **Stored data.** Rollback swaps the Worker version (code, config and static assets), not stored data. The demo Worker
  stores none; the demo keeps its state in the browser.
- **Bindings and migrations.** Cloudflare may refuse a rollback across a change to bindings or migrations (see
  [Cloudflare's rollback docs](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)). If it
  does, fix forward.
- **Pushes to `main`.** The next push deploys again. If the bad commit is still on `main`, revert it before anything
  else merges.

## Confirm recovery

- The rollback run's "Smoke the live hostname" step passes.
- Open the live site and click through Today and one other route.
- Run the monitor by hand (`gh workflow run monitor`) and see it pass. A passing run closes the `monitor` issue.
- Watch Workers Logs for a few minutes. `client_error` lines should drop to their usual rate.
- Comment on the `monitor` issue with the version id you rolled back to and the time. Do it before the monitor passes,
  or the issue closes first and you comment on a closed one.

## Follow-up

**A security weakness or a live leak never goes in this repo**, not in an issue, a PR, a commit or a doc: this repo is public.
Write it in the private ops repo and tell Wasim at once. That holds after it's fixed too.

For anything else, within a day, open an issue that holds:

- The timeline: first bad deploy, first alert, rollback, recovery (times and run links).
- The cause, in a sentence or two.
- The test or check that would have caught it before it shipped. Write that test, or file it as its own issue.

Then revert or fix the bad commit on a branch and let the normal change loop ship it.
