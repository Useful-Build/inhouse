# Backend runbook

Operations on a brand's backend include pausing, rotating keys, removing members, handling Shopify privacy requests,
restoring, tearing down and rolling back a release. For a broken live site or a failed deploy, start with
[runbook.md](runbook.md). For what data each store holds, see
[data-map.md](data-map.md). To find a turn's trace, or to turn Langfuse on for a brand, see
[runbook-tracing.md](runbook-tracing.md).

Ground rules for every section:

- Commands that need a secret run through a T3 secret card or the ops repo's own workflow. No secret value goes in a
  command line, a log, an issue or this repo.
- The ops jobs (`app/ops/backup`, `app/ops/delete`, `app/ops/retention`) are library entry points. The private ops repo
  holds the workflows and scripts that call them, with each brand's names and ids. Today it has these, for the house only:
  the release (`house-release.yml`), the health check (`house-health.yml`) and the restore drill
  (`house-restore-drill.yml`, steps 2 to 5 of Restore). A step marked **Not built yet** has nothing to run. Those steps
  are planned for the "First brand" milestone, whose list is in the ops repo.
- Never rehearse on the house deployment from an unapproved head, and never with real brand data.
- Write down who approved what, and when, before you act. The audit log records the action, not the reason.

## Pause a brand

**When.** A brand's agent is misbehaving, a key leaked, or an Admin asks. Pausing stops the agent, not the app.

**Steps.**
1. An Admin presses Pause in Settings (route 36, `POST /api/pause`). Any Admin can, and our people are Admins on the brand's own app.
   Every live turn is fenced, every queued one is cancelled and nothing new is admitted.
2. For a restore or a key leak, also switch off the brand's routines. Pausing doesn't stop the Worker's own nightly jobs:
   the backup (01:30 UTC), the audit copy (02:00 UTC) and retention (03:30 UTC) still run, and none has an off switch.

**Verify.** `GET /api/pause` (route 35) says paused. The audit log has a pause line with the actor's member id. A new
chat message gets the paused answer and starts no run.

**Roll back.** Resume (route 37, `POST /api/resume`). Resume starts nothing: send the next message, or run a routine
by hand. A cancelled queued turn doesn't come back.

**Rehearsal record.** Date: ___ Deployment: ___ Who: ___ Result: ___

## The `scheduler` signal is red

**When.** `/api/health` shows `scheduler` red with "N quarantined". N counts the brand's background tasks that failed 10
times in a row. Most have stopped. The four sweeps (`outbox-sweep`, `asks-sweep`, `usage-sweep`, `chat-file-sweep`)
never stop: they keep trying and count until a pass works.

**Which task.** Search the brand's Worker logs. Each line has the task's `kind` and `id`:

| Log event | What it means | What restarts it |
|---|---|---|
| `due_task_failing` | A sweep that keeps failing and is still booked. `error` is the error's name or code, never its message | Nothing to do by hand. Its next pass runs within the hour (within a minute for `outbox-sweep` and `asks-sweep`) and clears the signal once it works |
| `due_task_quarantined`, `why: attempts` | The task stopped after 10 failures. Its `task.<kind>` spans carry the error's name or code | `outbox-send` with something still to send: the next `outbox-sweep`. Anything else: revive it (below) |
| `due_task_quarantined`, `why: unknown_kind` | This release has no code for the task, usually after a rollback | A sweep or another task booked at every start: the release that knows it. Anything else: revive it on that release |

**Steps.**
1. Fix the cause first (a database outage, a bad release). A task revived before that only fails again.
2. Revive a stopped task through the private ops workflow, with the `release` service token: `POST /api/ops/tasks/revive`
   (route 51) with `{ "kind": "...", "id": "..." }` from the log line. It answers `revived`, `not_quarantined` (it's
   already booked) or `not_found`, and writes an `ops_task_revive` audit line.

**Every sweep is healthy but the signal stays red.** Usually one approved change was still waiting to go out when the outage
began. Its approval lapsed after 10 minutes, so its card is back to waiting and says "It wasn’t sent in time after approval, so
it needs your approval again." The sweep doesn't restart it, because nothing is approved to send. Either approve the card again
(it goes out, and the signal clears) or revive its `outbox-send` task (nothing goes out, and the signal clears).

A batch cut off part way is restarted, but if none of its changes was tried for 10 minutes the rest don't go out: they
move to a new card to approve. What went out stays, and one that was on its way becomes "Needs a check".

Reviving an `outbox-send` never sends twice: a run sends only what is still approved and unsent. If its card was answered
No, expired or went back to waiting, the run finds nothing to send and the task is gone.

**When to worry.** `outbox-sweep` or `outbox-send`: approved changes may not be going out, so act now. `asks-sweep`: results
may not reach their chats. `usage-sweep`: held budget isn't given back, so the brand can reach its cap early.
`chat-file-sweep` can wait a day.

**Verify.** `scheduler` is green on `/api/health`, and no new `due_task_failing` or `due_task_quarantined` line appears.

## Keep the first runner warm

**When.** A brand's first send after a quiet spell waits for a container start (56 s to over 60 s measured on the sandbox
on 2026-11-21, before the speed milestone's changes). The Worker var `RUNNER_KEEP_WARM` decides:

| Value | What it does | Cost per brand (from Cloudflare's prices, one `standard-4`) |
|---|---|---|
| `always` (the default) | `runner-0` keeps a 5-minute alarm. Each run: a drain on, nothing; the container running, its 10-minute inactivity limit is re-armed (as a push's `touch()` does); not running, it is started. One that no turn can use is ended, and the next alarm starts a new one (below). Otherwise the Runner then tells the pool the container is up (`containerUp`), so a session can start ahead on it before any send. App open (`GET /api/me`, a person) makes the same call without waiting | about $81 a month |
| `on-open` | App open starts `runner-0` or re-arms its limit. No alarm: it sleeps after 10 idle minutes | about $25 a month (the owner's figure) |
| `off` | Nothing warms it | $0 |

Only `runner-0` is kept: the pool fills the lowest index first, so it takes every session before `runner-1` starts, and
`runner-1` keeps the plain 10-minute limit. Admission is the pool's, unchanged. A value that isn't one of the three is
logged as `keep_warm_on_open_failed` (app open) and fails the alarm's call: fix the var.

**Verify.** The alarm re-arming itself shows as a `runner.keep_warm` span every 5 minutes (`inhouse.outcome`: `running`,
`starting` or `draining`). After 30 idle minutes there is no `container_started` or `container_exited` log line for
`runner-0`, and the next send's `runner.boot` span is under 100 ms. A failed keep-warm start logs `keep_warm_failed`.

**A container stopped from outside.** A release's image rollout stops the containers its warm-up just started (the
deploy returns when the rollout starts, not when it ends), and a crash does the same. When the kept-warm container had
come up and its exit wasn't the Runner's own doing (a replacement at warm-up, a container no turn can use) or a clean
one, the Runner logs `rewarm_soon` and moves the pending alarm to 10 s from then, so the next `runner.keep_warm` span
is `starting` about 10 s after the `container_exited` line. At most 3 times in 10 minutes, counted in the Runner's
storage so a restart of the object doesn't reset it: a container that keeps being stopped goes back to the 5-minute
alarm. With no alarm pending (`on-open`, `off`) nothing is moved. Every exit of `runner-0`'s
container logs one of three lines after its `container_exited`: `rewarm_soon`, `rewarm_soon_failed` (the alarm couldn't
be read or moved; the 5-minute alarm stands) or `rewarm_skipped` with `why`: `own_end`, `clean_exit`, `never_up`,
`away`, `no_alarm`, `alarm_due` or `cap`. `runner-1` and up log none of them: only `runner-0` is kept warm. `away` is an
exit the object wasn't watching (it was evicted or reset meanwhile; `how` is `exited while the object was away`): it is
found only at the next alarm or send, as before.

**Which code handled an exit.** By default Cloudflare lets an active Durable Object keep its old code for up to 300 s
after a deploy, or until it hibernates
(https://developers.cloudflare.com/durable-objects/deployments/durable-objects-code-updates/, read 2026-12-31), and a
rollout's stops land inside that window. So a release that changes the Runner may not run the new code for its own
rollout's stop: each object switches on its own, and the version id on a log line says which code wrote it. On house's
release of 2026-12-31 (deployed 10:30:07 UTC) `runner-0`'s object was still on the previous version when its container
was stopped at 10:31:45 and first ran the new one at the 10:36:24 alarm, while `runner-1`'s was on the new version from
warm-up at 10:31:07. A `runner-0` `container_exited` with none of the three lines after it was written by a version from
before them. The switch also resets the object, which drops its watch of the container: a stop between the reset and the
object's next alarm or send is an `away` one.

**A container no turn can use.** The inactivity limit never ends it while the alarm runs: the platform counts the limit
from the last activity, and each alarm is one. So the keep-warm ends it itself and logs `container_ended` with `why`:
`never answered /protocol` (its start's 150 s passed, then a second 150 s ask that found it running) or `no shared
protocol version` (this Worker can't speak to it, and `/health` says no turn is left on it). The pool hears the exit as
any other. The same line every 10 minutes means every new container fails too: look at the image, not the alarm.

**Where a cold start goes.** On a `runner.boot` span that did start a container: `inhouse.t.start_ms` (the intercepts and
`start()`), `inhouse.t.protocol_ms` (until the server answers `/protocol`: the platform's image pull and unpack, then
the entrypoint), and the `runner.boot_marks` span of the same container: `ca_wait_ms`, `node_start_ms` and `listen_ms`
(the entrypoint). The platform's share is `protocol_ms` less those three. [runbook-tracing.md](runbook-tracing.md) lists the spans.

**Roll back.** Set `RUNNER_KEEP_WARM` to `off` (or `on-open`) and redeploy the Worker. The pending alarm fires once more,
sees the new value and doesn't re-arm. The container then sleeps after its 10 idle minutes.

**Rehearsal record.** Date: ___ Deployment: ___ Who: ___ Result: ___

## A file card shows no sheet or page count

The root logs `file_uncounted` for each saved workbook or PDF whose card will show no count, with the run's `protocol` and
`why`: `protocol` (counted, but the run speaks a version below 12, so the count was left out) or `unread` (the file
couldn't be counted: a locked or broken one, or the count hit a limit). After a deploy an active object keeps the old code
for up to [5 minutes](https://developers.cloudflare.com/durable-objects/deployments/durable-objects-code-updates/), so
`protocol` lines are expected in that window and while a container on the older image still runs.

## Kept session processes (`SESSION_KEEP`)

**What.** After a clean turn the chat's session process stays alive for 15 minutes and takes the chat's next message, if
its launch (model, effort, prompt, tools, skills, limits, the per-turn ceiling) and its checkpoint are unchanged
(decision [0035](decisions/0035-session-kept-between-messages.md)). At most 16 per container, the sessions started ahead
(below) counted. A routine's or store check's session is never kept (nobody writes there next): its start has no
`keepSession`. Kept sessions don't count in `/health` `live`, and between turns they have no token. One process runs at most 20
turns and lives at most 30 minutes: one still waiting then is ended (`old`), and with `SESSION_PRESTART` on one with 5
minutes or less left at an answer's end (`KEEP_MIN_LEFT_MS`) is ended there, so the Worker's ask after the answer, or the
chat's next first key, starts its successor before the next message.

**Whose place goes.** When a new task's session or a finished turn needs a place and all 16 are taken, one waiting process
ends, as at its idle limit; its chat's next message starts fresh. It is taken from the person who holds the most places
(the one asked for counted; on a tie, the asker), and of theirs the one that has waited longest. So a person who opens
many tasks ends their own, and somebody with one waiting task keeps it while anybody holds two. A process running a turn,
or one a new message is about to take, is never ended for a place. The Worker names the person to the container in a
header (`x-inhouse-person`, the member id) that the root counts by and never logs or passes on.

**Memory.** A session process is 190 to 260 MB and the container has 12 GiB (12.9 GB). 16 waiting are up to 4.2 GB, 25
turns up to 6.5 GB and the root about 0.3 GB: 11 GB before any turn's own commands, which have no memory limit of their
own (a deck preview alone may take 1 GiB). So the count isn't the guard: while anything waits, the root reads the free
memory every 5 seconds, and under 3 GiB (`KEEP_FREE_BYTES`) it ends waiting processes by the same rule (`memory`) and
starts none ahead (`full`). With 10 turns at once and 16 waiting about 5.8 GB is free and nothing happens; from about 20
turns at once the waiting ones start to go, and all of a full container's turns have that room. `kept_memory_unread`
means `/proc/meminfo` can't be read (`error`: the read's error code, when it threw): nothing is ended for memory then.

**Verify.** A kept turn's container timing has no `skills_write` mark, and its `spawn` mark is when its run message
went (a few ms after `user`). The root logs `kept_session_ended` with `why` each time one ends: `idle` (15 minutes passed),
`full` (another turn's process needed its place), `displaced` (a new task's session did), `memory` (above), `pool` (a new run needed its user), `another launch`, `another checkpoint`, `another session`, `not a
resume`, `not keepable` (also: the start had no `keepSession`, the Worker's switch is off), `budget` (its SDK budget had
less than a ceiling left), `old` (its 30 minutes passed), `dead` (it was dying when a start came), `replaced`,
`called while idle`, `exited` and `stop` (a deploy drain). A run of `called while idle` or `exited` lines means a CLI is acting between turns: turn the switch
off and look. `kept_wipe_failed` means a turn's user left something in the shared temp folders that its wipe couldn't
remove: that process wasn't kept, and its release wiped (or quarantined) the user.

**Roll back.** Set `SESSION_KEEP` to `false` in `app/server/speed-switches.ts` and release the Worker. It works on each
chat's next message, warm containers included: the start stops saying `keepSession`, so the runner ends that chat's
kept process and keeps nothing more. Processes kept in chats nobody writes to end on their 15-minute idle limit.

## Sessions started ahead (`SESSION_PRESTART`)

**What.** While a new chat's page is open the browser says so on its socket (`prepare`: the chat id it made and the
composer's model, nothing typed), on page open and while the person types (at most once per 35 s a chat; a started
chat's: on page open and on the first key). When a runner is already up, the Worker asks its
container to start a spare session process for the chat, and holds the id for that person for 60 s once the container
says it started one (a skip, a refusal or a failed ask holds nothing): the CLI started
with the chat's first launch and a prestart token that lets its tool servers connect and list, nothing else (decision
[0036](decisions/0036-session-started-ahead.md)). The chat's first message takes it when its launch is identical (the
same session id, model, prompt and every other start field but the turn's own); anything else ends it and runs fresh.
At most 4 per container and 3 per person: a new chat's spare lasts 60 s, a resumed one (the chat's
session and checkpoint, for a kept session that reached its cap) as long as a kept process waits (15 min). In a full
container a new one takes a waiting process's place (`displaced`, "Whose place goes" above), and with all 4 held a resumed
spare's. A new chat's spare never ends for another, and goes for a finished turn, memory or a user only when nothing else
waits. A resumed spare's token also reads that chat's own
transcript (load and list, never append). A chat's signal counts once per 30 s; a person's signals
come back one per 30 s after a burst of 4, so three tasks opened in a row each get one (at most two a minute over time).
A signal never starts a container. A repeat
for a chat whose unused spare has the same launch gives that spare a fresh 60 s.

**Verify.** A turn that took one has `container.spare: true` in its timing record and no `skills_write` mark; its
`spawn` is when its run message went and `sdk_init` when the warm CLI took it; a run that came while its chat's spare
was still being set up waited for it, and has a `spare_wait` mark ([runbook-tracing.md](runbook-tracing.md)).
The Worker logs `session_prestart` with `outcome` per signal: `started`, `rate_limited` (the chat's second one within
30 s, or the person's 4 in a row spent), `refused` (a chat with a turn, another person's, a deleted one, or an id another person holds), `no_runner`
(none up, a drain, or a turn queued), `not_running`, `protocol` (a container below `SPEED_VERSION` or one not
negotiated with yet), `no_route` (a container at `SPEED_VERSION` from before `POST /spares`, see the rollout note),
`full` (4 started ahead already, 3 of them this person's, or memory is short), `chat_busy`, `stopping`, `busy` (paused or draining), `model_off`, `off`, `unbuildable`
and `failed` (with `session_prestart_failed`). The root logs a `full` answer's cause as `spare_refused_full` with `why`: `memory` (under 3 GiB free), `person` (this person's 3 held), `spares` (the
container's 4 held) or `places` (all 16 held and every one being taken); no person or chat is named. It also logs `spare_started`, `spare_refreshed`, `spare_failed`, `spare_session_spoke`
(it said something before its turn: ended) and `spare_session_ended` with `why`: `unused` (its life passed: 60 s, or 15 min for a resumed spare), `another
launch`, `another keep`, `not a first run`, `off`, `dead`, `full`, `displaced`, `memory`, `pool`, `replaced` (the chat's process was kept instead),
`exited` and `stop`. Many `exited` or `spoke` lines mean a CLI is acting before its turn: turn the switch off and look.

**Rollout.** Containers already running at the release were started from the image before it: they are at
`SPEED_VERSION` but have no `POST /spares`, and answer the route's 404. The Runner object reads that as a skip
(`no_route`): no error, no hold, nothing started. Such containers serve as before until they are replaced (an image
release, or their idle stop); only then do spares start.

**Roll back.** Set `SESSION_PRESTART` to `false` in `app/server/speed-switches.ts` and release the Worker: the object
then sends nothing, holds nothing and reads nothing for a `prepare`. Containers started after the release also refuse
`POST /spares` (`INHOUSE_SESSION_PRESTART=0`) and take no spare; one already started takes nothing new, since none is
asked for. Spares already up end at the end of their life (60 s, or 15 min for a resumed one).

## Live words (`STREAM_LIVE`)

**What.** A run's main agent words and its real status line go to the browser as live frames (`POST /events/live`),
ahead of the stored parts, which still bring every word. Nothing live is stored.

**Roll back.** Set `STREAM_LIVE` to `false` in `app/server/speed-switches.ts` and release the Worker. It works on the
next live batch, warm containers included: the live route answers every batch 410 before reading it, so a run already
streaming ends its live lane there and no frame reaches a browser. From the next message on, the start stops saying
`live`, so the run makes no live frames at all. Answers then show at each stored part, and the status line shows
Starting until the first step.

## Rotate the model key and tool tokens

**When.** On a schedule, when someone with access leaves, or when a key may have leaked.

**Model key (Anthropic).** The key is stored on the brand's AI Gateway. The Worker never holds it, so a key put on the
Worker changes nothing and the old one stays in use.
1. Create the new key in the brand's Anthropic workspace. Keep payload logging off on it.
2. In the brand's Cloudflare account, open AI, AI Gateway, the brand's gateway, Provider Keys. Edit the Anthropic key (alias
   `default`), replace it and save. It takes effect at once, with no release.
   [Cloudflare: bring your own keys](https://developers.cloudflare.com/ai-gateway/configuration/bring-your-own-keys/)
3. Verify: send one chat message and one routine run. Both answer, and their usage shows on the new key in the Anthropic
   console.
4. Only then revoke the old key there. If it leaked, do steps 1 to 4 in one sitting.

The gateway's own token (`AI_GATEWAY_TOKEN`) is a different secret, and that one is on the Worker: replace it through a
secret card.

**Hub key (`HUB_TOKEN_KEYS`).** Rotate the connector hub's token encryption keys without downtime:

1. Add the new key to `keys` in `HUB_TOKEN_KEYS`, keeping `current` unchanged. Set it with `wrangler secret put HUB_TOKEN_KEYS` (through a secret card; this deploys a new version).
2. Update `current` to the new `kid` and put again. New envelopes seal under the new key while old envelopes still decrypt.
3. Wait for the records to re-seal under the new key. Shopify's does at its refresh, about every 12 hours, and a read
   re-seals too. A connection by address (`mcp:<slug>`) isn't re-sealed by a refresh.
4. **Not built yet:** checking which key each record is on, and re-sealing the rest. The hub has the calls
   (`ServerGateway.status`, `reencrypt` and `reencryptConnections`), but nothing can make them. Until something can, keep
   the old key in `keys`: new records use the new key, and nothing breaks. If the old key leaked, tell Wasim at once.

Removing a key still in use marks that record `key_unavailable`: a client-credentials account discards it and re-grants (`signin_key_missing`); an OAuth account requires a reconnect.

**Tool tokens** (the steps for Shopify's reconnect and Slack are to confirm in the rehearsal; no code here defines them).
Shopify: a client credentials account refreshes its own token (about every 12 hours). To replace the
app's client secret, rotate it in the Dev Dashboard, update the stored credential through the connector's reconnect
flow, then check that a Shopify read works. Slack: reinstall the app or rotate the signing secret in the Slack app
settings, then put the new value through a secret card.

**Verify.** One read through each connector works. Nothing logs `key_unavailable` or `signin_key_missing`.

**Roll back.** Until the old key is revoked, put the old value back through a secret card. After revoking, create a
new key: a revoked key can't be restored.

**Rehearsal record.** Date: ___ Deployment: ___ Who: ___ Result: ___

## Invite a member

1. The person's email must be allowed by the brand's Cloudflare Access policy. A policy that allows the brand's email
   domain or identity provider group covers everyone there. With a list of single people, we add each one.
2. An Admin adds them in Settings, Members, "Invite someone" (name, work email, role).
3. Inhouse sends no email. Someone sends them the brand's address, and they sign in with that work email.

**"You're not on this team" for someone who is.** Their sign-in identity was made again (same email, new account at the
identity provider). An Admin removes and invites them again. They come back as a new member, so their old chats don't
follow.

## Remove a member

**When.** Someone leaves the brand, or an account is compromised.

**Steps.**
1. An Admin removes the member in Settings (route 6, `DELETE /api/members/:id`). Any Admin can remove any member.
   The last active Admin can't be removed (`last_admin`): make another Admin first (route 5).
   Always do this step, even when their work account is already closed: it's what ends their use of Inhouse from Slack.
2. Remove them from the brand's Cloudflare Access app policy, or from the identity provider group it allows, so they can't
   sign in at all.
3. If they asked for their data to go, see "Delete a person's data" below.

**Verify.** The member list shows them removed. Their next request gets a refusal. The audit log has a
`member.removed` line.

**Roll back.** Removal isn't undone. Invite them again; they come back as a new membership.

**Rehearsal record.** Date: ___ Deployment: ___ Who: ___ Result: ___

## Delete a person's data

**When.** Someone who left the brand asks for their data to go. We do it, on request, **within 30 days** of the request.
Nobody at the brand can do it in the app.

**Not built yet.** The code that deletes one person's data (`app/ops/delete/person.ts`) has no way to be run:
[#1289](https://github.com/Useful-Build/inhouse/issues/1289) and
[#2114](https://github.com/Useful-Build/inhouse/issues/2114), in the "First brand" milestone. Don't delete rows by hand
instead.

**Steps today.**
1. Remove the member first (above).
2. Write the request and its date in the private ops repo, and tell Wasim the same day: the 30 days is the time there is to
   build and run the tool.
3. Tell the person it will be done within 30 days, and that backups made before then are kept up to 30 days more.

What the deletion will do is in the [data map](data-map.md): it removes what they own and takes their name and email off the
member row. The id and the audit log stay. It can't be undone.

## Point a brand at another shop

**When.** A brand moves from a development store to its live one, or changes stores. Only we can do this.

The stored daily numbers don't say which shop they came from
([#2717](https://github.com/Useful-Build/inhouse/issues/2717)). Without step 3, up to 13 days of the old shop's sales count in
Today and in the reorder plan, and nothing says so.

1. Pause the brand.
2. Release the hub with the new shop, client ID and secret (the write app's too, if it's used), and set
   `SHOPIFY_WEBHOOK_SECRETS` on the product Worker to the new apps' secrets.
3. Required: once the new hub is live, clear the old shop's numbers in the brand's D1:
   `DELETE FROM today_summaries; DELETE FROM today_figure_days; DELETE FROM stock_sales_days; DELETE FROM stock_levels; DELETE FROM stock_day_levels;`
4. Resume, then open Routines, the store check, and press Run now.

**Verify.** Plugins shows Shopify connected. Today's sales match the new shop's own numbers for the same days.

**Roll back.** The same steps with the old shop. The cleared numbers are read again from the shop, except past days of stock, which can't be: the low
stock card's line starts again and needs 3 days before it draws.

**Rehearsal record.** Date: ___ Deployment: ___ Who: ___ Result: ___

## Restore

**When.** The brand's database or stores are lost or damaged and an R2 backup is the way back. The restore never
writes to the live database: it builds a new one, and a switch at the end points the deployment at it.

**What works today.** The house has a drill for steps 2 to 5. A brand has none: stop and ask the orchestrator. The switch
(step 6) isn't automated for either. The house drill ran and passed on 2027-01-01 (see the
Rehearsal record below).

**Which restore is this?**

| | What to do | When to start |
|---|---|---|
| A drill | Steps 1 to 5. Never step 6 | At the time step 1 gives |
| Real, and the live database can be read | Steps 1 to 6 | At once, at any hour |
| Real, and the live database can't be read | Read steps 1 to 6 once. Then follow "When the live database is lost", after step 6: it gives the order and what's different | At once, at any hour |

**Words used below.**
- **The copy** (or the restored database): the new database the backup goes into. The code calls it the target.
- **The checkout**: the app's code at the commit the deployment runs now. Every step runs from it.
- **The record**: `restore/<restoreId>/record.json` in the bucket. Every step writes what it did, or why it refused, there.
- **The operator**: an active Admin in the copy who runs the steps. **The approver**: an active Admin there who approves in
  writing. They may be the same person. Only when the copy has no active Admin at all are both the service row `m_system`,
  and ops sends an Admin invite after the switch.

### 1. Freeze and approve
1. Pause the brand ("Pause a brand", above). In Routines, write down which ones are on, then switch them off: nothing switches
   them back on by itself. Run no person deletion until the restore is over.
2. **Only for a drill, pick the time.** Retention runs inside the Worker at 03:30 UTC. Nothing turns it off, a pause included.
   Start after one night's run has finished and end step 5 before the next. A real restore doesn't wait. If a nightly run
   lands in the middle of it, step 4 or 5 refuses: once that run has finished, start again from step 2 with a new copy.
3. Get an Admin's approval **in writing** (email, or a message from the brand to Inhouse support). Save the message. Step 4
   names that Admin as `approvedBy`, so the approval must exist before it runs.
4. Pick the backup id and write down why. Take the newest good one.
   - Backups are kept 30 days. Any complete one restores, whatever releases came after it, with one exception: if a later
     release dropped a table that retention ages, pick a backup from after that release.
   - A backup from a newer release than the deployment runs now (it was rolled back since) can't be used. Pick one from
     before that release.
   - A task comes back as the backup had it. One that was in the trash or near its age limit then, and was put back or used
     again since, keeps its files through the restore. The first nightly run after the switch still removes it with its files
     once the restored row is past its limit.
5. Find **the commit the deployment runs now**: the ops repo's last release names it. However old the backup is, the whole
   restore runs on that commit's code (`app/ops/` and `app/server/migrations/`). Not the commit from the backup's night, and
   not `main` when `main` is ahead: the switch hands the copy to the Worker that's live.

**What happens next, in three stages:**
1. **Import** (step 2): the backup goes into a new database that has exactly the backup's migrations.
2. **Migrate forward** (step 2b): that copy gets every later migration of the checkout.
3. **Finish** (steps 3 to 5): what happened since the backup is applied, an Admin confirms, and a last check runs.

**On the house: the drill does steps 2 to 5.** After step 1, dispatch the ops repo's `house-restore-drill.yml` from `main` with
`backup_id`, `app_ref` (the commit from step 1), `operator_id` and `approved_by` (both active Admins in the copy, or
`m_system` for both when it has none). The steps below say what it does and what each refusal means.
- It makes a new D1, `inhouse-house-restore-r<run>-<attempt>`. It won't start while an earlier `inhouse-house-restore-*` copy
  exists: delete that one by hand first (it holds brand data that later deletions don't reach).
- It only reads the live database, writes to R2 only under `restore/<restoreId>/` and rewinds no Durable Object.
- It can't go on with a copy it stopped on. Wherever a step below says to run something again or to start again, delete the copy
  by hand and dispatch the drill again.
- You give it both ids before the copy exists: use people who were already Admins at the backup. If one is wrong, step 4 refuses
  `not_admin` and the summary lists the ids that work.
- It deletes nothing from the live bucket. Step 3 repeats the deletions logged since the backup, and if one would remove an R2
  object that's still there, the drill stops ("the replay would delete ... live R2 object(s)") and names the first key. Look in
  the bucket's `deletion-log/` for an entry since the backup that lists that exact key under `removed`, in `keys` (a `small/...`
  key is a picture's small copy: look for the key after `small/`).
  - **An entry lists it, and the object is still there:** it's left over from that deletion. Get an Admin's written approval,
    delete it by hand, with every other key of that entry that's still there. Then delete the copy and dispatch again.
  - **No entry lists it:** don't delete it, it may be in use. Stop and ask the orchestrator.
- It ends after step 5, and its summary says what the switch would do. The switch is separate, with its own approval.

### 2. Snapshot, write and prove (`app/ops/backup/restore.ts`)
**Never rewind the BrandAgent.** It holds the turns the brand has already run. That's what stops a routine, a Slack ask or
an approved change from running a second time after the switch. There's also no tool yet that repeats the deletions inside a
rewound one. Leave every Durable Object as it is and pass the restore's start time as its recovery time, as the drill does.
If the BrandAgent itself is lost or damaged, stop and ask the orchestrator.

1. Make a new database and migrate it to **exactly the backup's migrations**: apply them from a folder that holds only the
   files in the manifest's `migrations` list. Later ones wait for step 2b, because the proof compares the copy with the backup
   as it was.
2. Run the restore on it. In order, it saves a snapshot of the live audit log and the deletion log's list under
   `restore/<restoreId>/snapshot/`, checks the backup, checks that the copy is fresh, writes every part, then reads every
   table back and compares it with the manifest. The backup's own manifest says which tables to import, so an older backup
   imports too.
3. The record must say `restored_unreconciled`. That's not done yet: go on to step 2b.

If it refuses:

| Refusal | What it means | What to do |
|---|---|---|
| `migration_mismatch` | The copy's migrations aren't the backup's. It names each one missing or extra (the order they were applied in doesn't matter) | Make a new copy with exactly the manifest's list |
| `schema_mismatch` | The migrations agree, but the named tables, indexes or triggers differ (comments, spacing and order don't count). A migration file was edited after the brand applied it, the order gave another result, or a database was changed by hand | Compare the named objects' `sql` in `sqlite_master` with the live database's, make the fresh copy match and run it again. The drill builds its own copy, so there it refuses again until the cause is fixed: stop and ask the orchestrator. The same if the live database is lost |
| `tables_mismatch`, `columns_mismatch` | A table, search index or column is in the backup or the copy, but not in both | Make a new copy. If it refuses again, use another backup |
| `manifest_invalid` | The backup's manifest can't be used: it can't be read, a field is missing or wrong (a migration list that's missing or out of order included), it carries another backup's id, it names a key that isn't one of the table's columns, or it lists a part under the wrong name | Use another backup |
| `part_...`, `table_sha256` | A file of the backup is missing or damaged | Use another backup |

A backup without a schema fingerprint skips the `schema_mismatch` check. The others still run.

### 2b. Migrate forward
1. Apply every migration of the checkout to the same copy: `wrangler d1 migrations apply`, with a config that names only the
   copy and the checkout's whole `app/server/migrations/` folder. It skips the ones already applied. For a backup from the
   release that runs now, there's nothing to apply.
2. If a migration fails, stop: the copy is between two releases, so never use it. Fix the cause and start again from step 2
   with a new copy.

### 3. Reconcile (`app/ops/backup/reconcile/`)
This applies to the copy what happened since the backup. The steps are the current release's, so they do the same for a
backup of any age. Run it on the `restored_unreconciled` record and pass it `migrations`: the name of every `.sql` file in the
checkout's `app/server/migrations/`. Every step can run twice, so a refused or stopped run is finished by running it again.
Before the first one, it checks that the copy has exactly those migrations and this release's tables. Then, in order:
1. **FTS rebuild** (`rebuildAfterRestore`, `app/ops/backup/fts/rebuild.ts`). It rebuilds this release's search indexes, runs
   FTS5's integrity check against the source and writes `restore/<restoreId>/fts.json`. The reconcile continues only if
   the call and that file both say `rebuilt`. **If it fails**, the search index isn't proven to match the data: don't
   confirm. Read `fts.json` for the failing index, fix the cause and run the reconcile again. Never switch with a
   failed rebuild.
2. **Audit re-append.** Audit lines newer than the backup come back with their own ids, so history never rewinds. A
   line whose actor has no member row in the restored database gets a placeholder row first, named "Former member",
   with no email, title or photo, and `removed` so it can't sign in. Each placeholder gets a
   `restore.member_placeholder` line.
3. **Member changes again.** Removals and role changes recorded in those lines are applied again, so a removed member
   doesn't come back with old access. Re-invites after a removal aren't replayed: invite them again. The Slack link of anyone
   removed, unlinked or linked to another account since the backup goes too: they link again themselves. A Library file put
   back from the trash since the backup is out of the trash again. A file whose upload started before the backup and finished
   after it is lost, like any file added later: the audit log names it, the Library doesn't show it, and a nightly run after
   the switch removes its bytes.
4. **Work open at the backup** (`open-work.ts`). A Slack message still being dealt with and a routine run still open are
   closed, and every routine's schedule moves up to the time of this run. The live brand normally finished that work after the
   backup, so nobody is told to ask again or that a routine was missed. Two cases to know:
   - Nothing checks that the live brand answered each Slack message. It answers, or says to ask again, within about ten
     minutes. If it was lost sooner than that after the backup, look in Slack for messages to Inhouse from just before the
     backup with no answer, and ask those people to ask again after the switch.
   - A time before this run that the brand really missed isn't caught up, and nobody is told. A time between this run and the
     switch passes with nothing running it. After the switch the routine's maker is told it didn't run, or, if the routine
     catches up and the brand is resumed in time, the newest one runs late, once.
5. **Outbox hold** (`app/server/outbox/restore-hold.ts`). The restored database is the backup's, so it can name
   actions the live brand sent after the backup, and grants it revoked since. The hold sets `outbox_gate.restore_hold`
   (no answer and no send while it's set) and `do_gen = -1` (so the first sync after the switch re-seats the gate at the
   BrandAgent's generation). Every `approved` or `sending` action, and every `waiting` one the re-appended
   audit lines show was approved after the backup, becomes "Needs a check" with an `action.needs_check` line
   (`why: restore`). With an audit gap (lines read from the daily copy), every `waiting` action is held too. A
   `waiting` action the live brand denied, withdrew or let expire after the backup is closed again the same way. Every
   live permission is revoked with reason `restore`. The record's `reconcile.outbox` lists the held action ids, the
   revoked permission ids and the closed action ids. Once this restore is confirmed, the step changes nothing. Nothing held is ever sent by the system: after the switch, the approver (or an Admin) checks the tool
   and says whether it went out. A Resume never lifts the hold; only the confirm does.
6. **Deletion-log replay.** Apply each retention job at its logged cutoffs and repeat person deletions from each
   store's recovery point. Of the tasks and the Library's files, only those a logged run removed are removed again. If a person deletion stopped after pseudonymisation, replay the member update. Any
   later retry has its own log entries. A deletion that has to be repeated inside the BrandAgent refuses
   (`replay_custom_unrun`, below).

A refusal is stored on the record (`reconcile.refusal`) and returned. Read it by name. `record_changed` means another
run wrote the record: stop the other run, then run the reconcile again.

**Paths you may hit.**
- **The copy isn't at this release** (`target_not_migrated`). Nothing ran yet. If it says the restored database **lacks** some
  of this release's migrations, step 2b was skipped or stopped: do it, then run the reconcile again. If it says the restored
  database **has** some that the reconcile's list lacks, the list was left out or cut short, or the checkout is older than the
  copy: use the commit the deployment runs now and pass its whole list.
- **The copy's tables aren't this release's** (`target_schema`). Nothing ran yet. Every migration is recorded, but a named table
  is missing, extra or not what this release expects. Someone changed the copy by hand: start again from step 2 with a new one.
- **Old team rows.** A backup from before the one-door release (decision 0032) may hold `kind='inhouse'` rows, and
  audit lines they wrote. They can't sign in and can't be the operator or the approver. A re-appended line whose actor has no
  row in the copy gets the "Former member" placeholder, as for any other removed person.
- **The operator and the approver.** Each must be an active Admin in the copy. Its `members` table is the backup's, so an Admin
  who existed at the backup is already there. Run
  `SELECT id FROM members WHERE kind='person' AND role='admin' AND status='active'` on the copy and use those ids.
  Never hand-INSERT a row into the copy. If that query returns nothing, see the next item.
- **Replay stopped on `last_admin`.** The replay deletes a person the same way person deletion does, and person
  deletion refuses the last active Admin. If the replay stops on `last_admin`, the brand has no other Admin in the
  copy: its Admins now joined after the backup. Don't skip it. In Settings on the live app, have an Admin make someone an Admin
  who was already on the team at the backup (an invite doesn't help, the copy doesn't get new people). Then start again from
  step 2: running only the reconcile again doesn't see that change. If the live database is lost, stop and ask the orchestrator.
  If the copy has no active Admin at all, step 4 takes `m_system` as both the
  actor and `approvedBy`, but only then, and you record why in writing. Send the brand's owner an Admin invite once the
  switch is done.
- **Replay stopped** (`replay_stopped`: a store is `busy`, or `last_admin` above). Fix the cause, then run the
  reconcile again.
- **Replay refused for a store it doesn't know** (`replay_unknown_store`). The deletion log names a table this release's code
  doesn't have. The replay is planned before it writes anything, and running it again doesn't help. Check the commit first: if
  the checkout isn't the one the deployment runs now, start again from step 2 with that one. If it is, a release since the
  backup dropped the table: start again with a backup from after that release. If there's no such backup, or the deployment was
  rolled back past the release that added the table, stop and ask the orchestrator.
- **Replay refused for a custom store with no runner** (`replay_custom_unrun`). The replay is planned before anything is
  written, so nothing was written. Don't skip it: the store's runner has to exist first. Stop and ask the orchestrator.

### 4. Confirm
Run the confirm (`confirmRestore`) with two ids: the actor is an active Admin in the copy, and
`approvedBy` is the active Admin whose written approval you hold. They may be the same person. When the
copy has no active Admin at all, both are `m_system`. The confirm refuses unless every step is done, and refuses if anything was
logged in the deletion log after the replay read it. It writes one `restore.confirmed` line, clears the outbox hold
in the same batch (and sets `do_gen` back to -1, so nothing is claimed until the live BrandAgent's first sync after the
switch), and the record becomes `restored`. A record from before the hold existed (`outbox: 'p8b_pending'`)
is refused: run the reconcile again first.

`not_admin` means one of the two ids isn't an active Admin in the copy: pick them with the query under "The operator and the
approver" in step 3.

`replay_stale` means a deletion was logged after the replay read the log, usually by the nightly retention run (03:30 UTC).
Nothing was confirmed. Wait until `deletion-log/` in the bucket has stopped growing, run the reconcile again, then the
confirm (with the drill: delete the copy and dispatch again).

`members_unreviewed` means the live database couldn't be read, so some audit lines are lost. Follow "When the live database is
lost", after step 6.

### 5. Hard gate: `checkBeforeSwitch`
Run `checkBeforeSwitch` against the live database, and again right before the switch. This is a **hard gate**: no switch on
anything but `{ ok: true }`. It refuses on `deletion_after_replay` (a deletion was logged after the replay read the
log) and `audit_after_snapshot` (the live database wrote an audit line after the snapshot). Either means the brand wasn't
frozen, or a nightly run landed in between. Start again from step 2 with a new copy.

**A drill ends here**, or wherever you give it up. Delete the copy by hand, switch the routines you wrote down in step 1 back
on, and resume the brand.

### 6. Switch
**6a. Erase again.** A backup from before a Shopify erasure still holds the customer's details, and the replay doesn't know
about them. For every erasure finished after the backup, take its private ops record and repeat this part of "Erase a
customer's details" (below) on the copy:
1. Its steps 3 and 4, with the recorded task ids and order ids.
2. Its step 7, with the recorded tables and row ids. Then check those stores for anything else that came back.
3. Write down every approval card and question of those tasks that its step 4 left because it's still open. The restore holds
   some cards as "Needs a check", and those have no end time yet.

**6b. Carry over the privacy requests received since the backup.** The copy doesn't have them, so its health signal
says all is well while Shopify's 30 days run out.
1. List them on the restored database, with the record's `reconcile.audit.afterId`:
   `SELECT id, action, args_json FROM audit_log WHERE id > <afterId> AND action IN ('privacy.requested', 'privacy.closed')`.
2. For each `requestId`, copy its whole `privacy_requests` row from the live database, over the restored one if there is one.
   A closed request comes across closed.
3. Check that `SELECT id, status, due_at_ms FROM privacy_requests` gives the same rows on both.
4. If the live database is lost, items 2 and 3 can't be done. Take the requests item 1 lists and the ones the brand's owner
   named, write them in the private ops record with their due dates and work from there.

**6c. Switch.** Run step 5's check again, then point the deployment's D1 binding at the copy: a new Worker version with
the new database id, through the ops repo's deploy. **Not automated yet:** no workflow can do that today, because the house
release refuses any database but its own, and none runs step 5's check alone on a copy that's already there. Both take a
reviewed change to the ops repo and Wasim's OK: ask the orchestrator, and plan for that time while the brand is paused.

**6d. Resume the brand.** A connected tool set to Always allow keeps that level through the restore and doesn't ask: check those on
each tool's page before Resume. If the live database was lost, first do what "When the live database is lost" lists for before
Resume.

**6e. After Resume.**
1. Run the store check (Run now). Today stays on the backup's day until a new check has run.
2. Open Routines and compare it with the list of the ones that were on (step 1, or step 11 after a lost database). Switch on
   each one on that list that's off, and switch off any that should stay off. After a normal restore most are on already, as the
   backup had them. After a lost database they're all still off, because you switched them off on the new one. One made since
   the backup is gone: make it again.
3. Every "Always allow" for a built-in change ended with the restore, a routine's too, and none comes back by itself. People can
   allow it again on the next card, and an Admin sets it for everyone on the connector's page. Connected tools keep theirs (6d).
4. Go through the cards that say "Needs a check" (the record lists them in `reconcile.outbox.held`). The person who approves that
   card, or an Admin, looks in the tool and says on the card whether it went out.
5. If you erased again in 6a: have an Admin say on each card you wrote down whether it went out, and wait until each question
   has closed by itself, up to 7 days after it was asked. Retention removes that task on the night after, and the other tasks
   at its next run. Then run the two deletes of "Erase a customer's details" step 4 again, and do its step 6.

**Verify.** The record says `restored` and its confirm names both ids. A chat message, a Library search and the member
list work. A person deleted after the backup is still gone. The audit log runs unbroken: ids continue past the backup's
last line. The operator records the restore in the rehearsal record and the incident notes.

**Roll back.** Before the switch, the live database is as it was. In the live bucket, the replay (or you, by hand) may have
removed files the deletion log says were already deleted, and nothing else. Delete the copy, and keep the `restore/<restoreId>/`
prefix as the record (it expires with the backups, after 30 days). After the switch and **before Resume**, redeploy the
previous release's database binding: nobody could approve anything in between. Files a nightly run (03:30 UTC) removed since
the switch don't come back, and the old database may still list them. Either way, then switch the routines from step 1 back on
and resume the brand. If the live database is lost, there's nothing to go back to: keep the brand paused and ask the orchestrator.

**After Resume, don't point back at the old database.** It doesn't know what happened on the new one. A card that waited at
the switch, and was approved and sent since, is waiting there again, and a person can approve the same refund twice. Treat it
as a new restore: start at step 1 with a backup of the database in use. If it can't wait:
1. Pause the brand, and keep it paused until the last step.
2. On the new database, list every card answered or checked since the confirm. `<auditId>` is the record's
   `reconcile.confirm.auditId`:
   `SELECT id, action, target_id, args_json FROM audit_log WHERE id > <auditId> AND action IN ('action.answered', 'action.resolved')`.
3. Redeploy the old database's binding.
4. On the old database, list the waiting cards: `SELECT id FROM outbox_actions WHERE state = 'waiting'`. Have an Admin press
   No on every one that step 2 names. That works while the brand is paused, approving doesn't. Then list them again: none may
   be on both lists.
5. List what else was written since the confirm, with step 2's query and `member.removed`, `member.role_changed`,
   `permission.revoked`, `slack.linked`, `slack.unlinked`, `privacy.requested`, `privacy.closed` and `action.sent` as the
   actions. Do the member changes again in Settings, end those permissions again, and have those people unlink Slack or link it
   again. Carry the privacy requests over as in 6b. For an `action.sent` whose card isn't in the old database, tell the person
   who asked that it went out, so nobody asks for it again.
6. Switch the routines from step 1 back on: on the old database they're still off. Then resume the brand.

### When the live database is lost
Lost means that a direct query on it fails too, not only the app. Nothing can check that for you: "lost" is your word, and
calling a short outage a loss throws away changes. **If the live database answers at any point below, stop** and do a normal
restore from step 1, which starts with the pause: then nothing is lost.

**What's lost.** Everything after the backup, except the audit lines up to the last daily copy (02:00 UTC). Someone removed or
made a Member after that copy has their old access back in the restored database, and nothing in it says so. So the brand's
owner checks the members before the confirm.

**How it runs.** Start at once, at any hour: without the live database, no nightly job gets in the way. On the house it's the
same drill with two more inputs, `live_lost` and `reviewed_members`, and it takes **two runs**: the first makes the list of
people, the second takes the owner's answer. Both do the three stages (import, migrate forward, finish) on the release that
runs now. A brand has no tool for it: stop and ask the orchestrator.

**Before the switch**
1. **Pause, if you can.** Signing in needs the database, so you usually can't press it. Don't wait for it: without the database
   nobody can sign in to approve a change. You press it right after the switch instead (step 11).
2. Do step 1's items 3 to 5: the written approval, the newest good backup and the commit the deployment runs now.
3. **First run.** Dispatch the drill with `live_lost` and no `reviewed_members`. If you don't know an Admin's id yet, use
   `m_system` as `operator_id` and `approved_by`. It does steps 2, 2b and 3, then stops at step 4 with `members_unreviewed`
   and lists the copy's people by id and role. It ends red: that's expected. It has confirmed nothing and removed nobody.
4. Get their names from that copy:
   `SELECT id, name, email_norm, role, status FROM members WHERE kind='person' AND status IN ('active', 'invited')`.
5. Send the list to **the brand's owner**, through a contact we already hold (the contract or the onboarding record). Never
   pick the person or the address from the restored list: it may name someone who was removed. Save the written answer. Ask:
   - Who is still on the team, and who is an Admin?
   - For each open invite (`invited`), by name: should it still stand?
   - Which privacy requests came in since the backup?
   - Which Library files were put back from the trash, and who unlinked Slack or linked another account, since the last daily
     copy?
6. Write the answer as `<member id>:admin` or `<member id>:member`, separated by commas, one for everyone who stays, open
   invites included. Leaving someone out removes them and their Slack link. `member` for an Admin makes them a Member. The list
   can't add anyone or raise a role: do that in Settings after the switch.
7. **Keep at least one active Admin on the list**: someone who is already an active Admin in the copy, such as one of our own
   people if the owner agrees. If there's nobody, stop and ask the orchestrator before the second run. `m_system` could confirm,
   but the owner may then be impossible to make an Admin: the invite for a first Admin does nothing when that email already
   belongs to someone on the team, and no Admin is left to raise them.
8. Take everyone you left off the list out of the sign-in policy too ("Remove a member", step 2).
9. **Second run.** Delete the first copy by hand. Try one read of the live database (`SELECT MAX(id) FROM audit_log`): if it
   answers, stop. If not, dispatch the drill again with the same backup and commit, `live_lost`, the list as
   `reviewed_members`, the Admin who approved in writing as `approved_by` and an Admin as `operator_id` (it can be the same
   person). Both must be Admins on the list: if the approver isn't, get the written approval from one who is. It does steps 2 to 5:
   - The confirm applies the list in the same write, with an audit line for each change. The record keeps the list and what it
     changed (`reconcile.confirm.review`). Check who was removed and who was made a Member against the owner's answer.
   - `checkBeforeSwitch` still checks the deletion log. It can't compare the live audit log, so it checks that the review is
     recorded and that no newer daily copy exists.
10. Do 6a and 6b on the new copy. Right before 6c, try the same read of the live database once more: if it answers, stop. Then
    run step 5's check again with `live: 'unreadable'` and switch.

**After the switch, before Resume**

11. Have an Admin pause the brand now, before anything else. Then, in Routines, write down which ones are on and switch them
    off. They stay off until you switch them back on in 6e.
12. **Find what already went out.** A change that was created and sent in the lost time, a refund for example, left no card and
    no line in the restored database. Someone who doesn't see it can ask for it again, and it goes out twice. Look in Shopify and
    in every other connected tool for changes made after the backup, and tell the team what already went out.
13. Put the Library files the owner named back from the trash. The first nightly run (03:30 UTC) removes any that are past
    their 30 days, so do it before then.
14. Have the people who unlinked Slack or linked another account unlink it again: the old link is back.
15. In Settings, invite the people and raise the roles the list couldn't.
16. Resume the brand (6d), then go on with 6e.

**Refusals you may see.** Except for `member_review_changed`, a refusal about the list means no member was changed: correct the
list with the owner, delete the copy and do the second run again.

| Refusal | What it means |
|---|---|
| `members_unreviewed` | Lines are lost and no list was passed. Expected on the first run |
| `member_review_adds` | The list names someone who isn't active or invited in the restored database. Take them off, invite them after the switch |
| `member_review_raises` | The list makes a Member an Admin. Write `member`, change it after the switch |
| `member_review_invalid` | The list is empty, names someone twice, or has an entry that isn't `<member id>:<role>` |
| `member_review_changed` | This restore was already confirmed with another list. Use the same one |
| `member_review_unexpected` | No line is lost, so the reconcile already applied every change. Leave the list out |
| `not_admin` | The operator or the approver isn't both an active Admin in the copy and an Admin on the list |
| `replay_stale`, `deletion_after_replay` | The deployment logged a deletion since the reconcile, so its database may be working. Try the read from step 9. If it answers, do a normal restore from step 1. If not, wait until `deletion-log/` has stopped growing and do the second run again |
| `live_not_lost` | `checkBeforeSwitch` got `unreadable`, but this restore read the live database. Pass the live database |
| `audit_copied_after_reconcile` | A daily copy was made since the reconcile, so the live database works. Do a normal restore from step 1 |

**Rehearsal record.** Date: 2027-01-01 Deployment: house Who: the ship loop's agent (dispatched `house-restore-drill`) Backup id: 20270101T013000000Z-30190b06 Result: steps 2 to 5 passed on that night's backup; the switch (step 6) and the lost-database path were not rehearsed.

## Teardown

**When.** A brand leaves, or a test deployment is retired. Not for a restore.

**Not built yet, and don't do this by hand.** Only the container step below has a script. The rest needs a teardown script in
the ops repo. Deleting a Worker leaves its container applications behind, so the script must:
1. Require the brand id and an Admin's written approval, and refuse on the house deployment without Wasim's OK.
2. Pause the brand and take a final backup, and check that backup proves.
3. **Verify the account and list the container applications before** the teardown. Review and record their IDs.
4. Recheck the account and the reviewed ID set, then delete each container application **explicitly**, one by one.
   Before the hub goes, call `ServerGateway.teardownConnections(scope)` (nothing can call it yet): it walks the connections index and removes
   each connection by address (revoking what it can), and answers one row per connection with its code.
5. Delete the Workers, the Durable Object classes, D1, R2 prefixes or buckets, queues and secrets, in the order the
   dependencies need.
6. Remove the Access applications, the DNS records and the custom domain.
7. **List the container applications after.** Fail loudly, with the leftover names, if any remain.
8. Write a record: what was removed, the before and after lists, who approved.

Steps for the operator, once the script exists: pause the brand, get the written approval, run it, and read both lists.

For the container step, the ops workflow can run `node app/ops/teardown/containers.ts` with
`--account-id`, `--brand`, `--expect-account-name` and one scope. Take the expected account name from the brand's
private ops record and pass it exactly as Cloudflare reports it. Both dry run and apply verify it before listing apps.
Use `--all-in-dedicated-account` when retiring a brand's whole account.
On a shared account, pass the retiring deployment's unique container name `--prefix` (ending in `_` or `-`),
such as the complete Worker and Preview prefix for a Preview. The token comes from `CLOUDFLARE_API_TOKEN`.
It needs permission to read the account and manage its container applications.
Review the initial list, then repeat the same flags with `--apply`, `--approved-by` with the Admin's name and
`--expect-ids` with the reviewed application IDs separated by commas. Use `--expect-ids=` if the reviewed list is
empty. If the ID set differs, the script refuses before deleting anything. Run a new dry run and review the new list
before applying. For house, also pass `--house --house-approved` after Wasim's approval. Save both JSON lists with
the offboarding record. [Cloudflare account details API](https://developers.cloudflare.com/api/resources/accounts/methods/get/)
The script polls for asynchronous deletion and fails if any applications in scope remain.
It uses the public Containers list endpoint and refuses an incomplete inventory if the response advertises more
results without a usable page token. [Cloudflare Containers list API](https://developers.cloudflare.com/api/resources/containers/subresources/applications/methods/list/)

**Verify.** The after list is empty. The Cloudflare dashboard shows no Worker, D1, R2 bucket or Access app for the brand.

**Roll back.** There isn't one after step 5. Before it, resume the brand. After it, the final backup is the only way
back, through Restore, into a new deployment.

**Rehearsal record.** Date: ___ Deployment: ___ Who: ___ Containers before: ___ after: ___ Result: ___

## Shopify privacy requests

Use the [onboarding checklist](onboarding-checklist.md#1-accounts-and-apps) to register one subscription per topic
on both Shopify apps, set `SHOPIFY_WEBHOOK_SECRETS` via a secret card and add the Access exemption for each of the three
exact paths. The three POST routes (91 to 93) authenticate deliveries with Shopify's HMAC.

**Not possible yet:** the exemptions (the checklist's section 2 says why), so Shopify's requests don't reach Inhouse. An empty
list of requests doesn't mean none was sent.

When an Admin sees a privacy notice, find the matching `privacy.requested` audit entry and open `privacy_requests`
row using the brand's private ops access. Match the shop ID to the brand's store, then use the customer and order IDs
from the request to scope the work. If the row is unparsed or the IDs are insufficient, confirm the scope with the
merchant before acting. Work within 30 days of receipt and escalate any legal retention requirement before erasing
data. [Shopify privacy law compliance](https://shopify.dev/docs/apps/build/compliance/privacy-law-compliance)

| Topic | What Inhouse support does before closing |
|---|---|
| `customers/data_request` (route 91) | Find the customer data Inhouse holds for the named shop, customer and requested orders. Use the data map to check stored copies in chat and run records, Library files and other applicable stores. Export only the matching customer data, verify its scope and deliver it securely to the merchant. If no matching data is held, tell the merchant and record that outcome. |
| `customers/redact` (route 92) | Find and erase Inhouse's stored copies of personal data for the named customer and orders in that shop. Check related records, files and derived indexes, and verify that the data is gone. If no matching data is held, record the search and its outcome. |
| `shop/redact` (route 93) | Locate and erase the Shopify data Inhouse holds for the uninstalled shop, including stored copies in records, files and derived indexes. If the whole brand deployment is retiring, coordinate the approved teardown separately. Verify erasure or document that Inhouse held no shop data. |

Approval cards keep what they showed from the store (Stage 1 M3, card details): `outbox_actions.detail_json` and
`outbox_items.detail_json` hold the customer's name, the order's name and total for each order a card named. They're
keyed by order, not by customer: find the rows whose `args_json` names one of the request's order IDs (their
`detail_json` rows carry `ref: "Order <id>"`) and set `detail_json` to NULL on those rows. The card then shows its IDs
only.

Customer lookups keep one line each in `customer_data_reads` (the access log Shopify asks for): who looked, when,
in which task and Shopify's customer ID, never a name or an email. For a `customers/data_request` or a
`customers/redact`, list the tasks that read the named customer with
`SELECT DISTINCT chat_id, member_id, at_ms FROM customer_data_reads WHERE customer_id = ?`. What was read is in those
tasks' chat records: export it for a data request, and for a redact follow "Erase a customer's details" below. For a
`shop/redact`, do the same for every line. Closing the request clears the customer ID from the
log's lines. The lines stay, so the task still counts as one that read customer details.

### Erase a customer's details

Never delete a task's rows by hand. Its transcript in R2 and its rows in the BrandAgent are found through the task's D1 row,
so with that row gone nothing removes them. Let retention remove the whole task instead. Do this before closing the request,
and leave at least two nights before its due date.

1. **List the tasks** with the query above. In the private ops record, write the request's internal ID, the task ids and
   the request's order IDs. Add every other row you clean in steps 4 and 7 as you go: its table and id, never a name or
   an email. A restore needs all of it again (Restore, step 6), and closing the request deletes the order IDs. Tell each
   task's owner that it's going: the whole task goes, not only the customer's details.
2. **Finish what's open.** Retention skips a task that is running or waiting for an answer. Its owner stops it, or answers or
   skips its question. Deny any approval that still waits (Approvals).
3. **Mark the tasks as deleted 31 days ago:**
   `UPDATE chats SET deleted_at_ms = (unixepoch() - 31 * 86400) * 1000 WHERE id IN (<task ids>)`.
   The next run (03:30 UTC) removes their messages, tool calls, files, transcripts and BrandAgent rows together and writes it
   in the deletion log.
4. **Clear and delete what outlives a task.** Clear `detail_json` on every card that names one of the order IDs, as
   above. Those cards can sit in tasks that never looked the customer up, so they aren't in the list from step 1. Then,
   for the listed tasks: the approval cards hold the agent's words and the customer's name, and the questions hold what
   was asked and answered. Check first that none is still open:
   `SELECT id, state, final_at_ms FROM outbox_actions WHERE chat_id = ?` and
   `SELECT id, state, ended_at_ms FROM questions WHERE chat_id = ?`. Every row needs its end time set. Then:
   `DELETE FROM outbox_actions WHERE chat_id = ? AND final_at_ms IS NOT NULL` (a batch's items go with it) and
   `DELETE FROM questions WHERE chat_id = ? AND ended_at_ms IS NOT NULL` (the search index follows).
5. **Langfuse**, if the brand has a key. Nothing from the lookup on is sent, but what the person typed before it is. Find the
   task under Sessions by its id and delete its traces.
6. **Check the next day.** `SELECT id FROM chats WHERE id IN (<task ids>)` returns nothing, and the bucket has no object under
   `files/<task id>/` or `sessions/<task id>/`. If a task is still there, it was busy: go back to step 2.
7. **Check the other stores** in the data map for the customer's name or email, such as Library files, memories and Today.
   Clean what you find and record each row (step 1).

Backups made before the erasure keep the details until they expire, 30 days after each was made. That needs the bucket's
expiry rule (onboarding checklist, section 3): check that it's set. Record in the private ops record when the last one goes.

### Close the request

Only when every step above is checked: closing clears the customer, order and data request IDs, so the tasks can't be found
from the request again. The route is `POST /api/ops/privacy-requests/:id/close` (route 94), with the internal request ID and
the `release` service token. **Not built yet:** the ops workflow that calls it. Until it exists, record the finished work in
the private ops record and leave the request open. Its health signal turns red 7 days before Shopify's 30-day limit even when
the work is done. Once it can be called, the answer is `closed` or `already_closed`, and the audit log has `privacy.closed`.

## Release the connector hub (from Stage 1 M2-C)

**Order.** Deploy the hub before the product Worker. The product's `HUB_WRITE` binding names the hub's `WriteGateway`
entrypoint, which only a hub from M2-C on exports.

**Never roll the hub back alone.** The product Worker sends the hub one more word, `customerDetails`, with the tool
list of every person's task in the app, whether or not the store gave customer access (only a brand whose Admin blocked
customer details sends none). A hub from before that word refuses a scope it doesn't know, so every app tool disappears
from people's turns until the product is rolled back too. Nothing is read that shouldn't be (it fails closed), but the
tools are gone. Roll the product Worker back first, or both together.

**No rollback across `v2`.** The hub's `v2` migration creates the `ShopifyWriteSignIn` Durable Object class.
Cloudflare doesn't allow a rollback when a Durable Object class change (exports or the `migrations` array) lies between
the active version and the target
([Rollbacks, Bindings](https://developers.cloudflare.com/workers/configuration/versions-and-deployments/rollbacks/),
checked 2026-11-26). So once a hub with `v2` is live, it can't roll back to a pre-`v2` version: roll the product Worker
back alone (the newer hub still serves every older product's bindings) or fix forward.

**Eval hub.** The eval hub must carry exactly `app/wrangler.hub.test.jsonc`'s vars (`EVAL_TEST_HUB_VARS` in
`check-product-config.mjs`), so its generated config needs the three test vars M2-C added: `SHOPIFY_WRITE_SHOP`,
`SHOPIFY_WRITE_CLIENT_ID` and `SHOPIFY_WRITE_CLIENT_SECRET` (invented values for the fake write store). Without them the
sandbox config check refuses the eval hub. Every generated hub config (sandbox and eval) also needs the `SHOPIFY_WRITE_SIGNIN` binding and the
`v2` migration that creates `ShopifyWriteSignIn`; without them a write answers `internal` (`sent: 'unknown'`) instead of
`not_configured`.

## Redeploy the previous release

**When.** A release broke something that isn't a data problem.

**A rollback is a release of the previous version** (`vX.Y.Z`, decision
[0042](decisions/0042-semver-releases-after-house-qa.md)). A brand's Worker and hub are released only from the private
ops repo (`house-release.yml` for the house), never by this repo's `deploy.yml`, which ships the demo site alone.
**Not possible yet for a brand:** no workflow releases a brand or rolls one back. It's in the "First brand" milestone.

**Steps.**
1. On the house, release the previous version through the ops repo. If the release workflow doesn't take a version yet
   (check its inputs), it releases app `main`: revert the bad PR on `main`, then release.
2. **When only the product Worker is broken and minutes count**, `wrangler rollback <version-id>` is faster: note the current
   Worker and hub version ids first, and run it on the hub only when the bad release changed it. **Don't count on it to bring
   back the runner image.** Cloudflare says resources connected to a Worker aren't changed by a rollback, and the image belongs
   to the container application. This hasn't been tried. For a broken runner, use step 1.
   [Cloudflare rollbacks](https://developers.cloudflare.com/workers/configuration/versions-and-deployments/rollbacks/)

**What neither one undoes.** A migration stays applied, and data written since stays as it is. The version's notes on
its GitHub Release say what it changed. If it added a migration, check that migration before you go back: an older
Worker on a newer schema is only safe when the migration was additive. If it wasn't, fix forward. A restore is for
lost or damaged data only: it loses everything written since the backup. A turn already running when the Worker rolls
back to one from before `cold_why` ([runbook-tracing.md](runbook-tracing.md)) can fail at its end, since its start
asked for that field; turns sent after it don't. The connector hub can't roll back across its `v2` migration (see
"Release the connector hub" above).

**Nightly backups stop after a rollback past a migration that added a table**, additive or not: the older Worker refuses
a table its registry doesn't know (`unregistered_table`) before it writes anything. From 1.1.0 back to 1.0.0 that table
is `stock_day_levels` (migration `0967`). The app keeps working. The signs are a `backup_failed` log line each night, and
`backup_fresh` red on `/api/health` once the newest backup is over 26 hours old. Roll forward as soon as you can, and
check `backup_fresh` after the next 01:30 UTC. Until then no new backup is made, and while you're rolled back only
a backup from before the release you left (1.1.0) can be restored. Once you've rolled forward, the later ones can be
too. Don't drop the table to get backups back.

**The hub's moved SignIn objects (`app/hub/signin/move.ts`).** The hub reaches each SignIn object by a moved name
(`<name>|home`), made in US east. On its first wake a moved object freezes the old one and copies its entries. On a
later wake, the move confirmed by its moved mark, it empties the old object: every entry goes, sealed tokens included,
and only the freeze mark is left, a tombstone that still refuses every call and alarm. A move that failed or never
wrote its mark leaves the old object whole. The hub logs `signin_emptied` for each old object it empties, and
`hub_internal` with code `empty_failed` when it couldn't (that wake goes on; the next one asks again).
- **Rolling the hub back to the release that moved the objects (Speed 3), before or after the emptying:** safe. That
  code reaches the moved objects too; an emptied old object stays frozen and is never read.
- **Rolling the hub back to a version from before the move, before the emptying:** the hub reaches the old objects
  again. Their freeze mark is ignored, so they answer with the entries they had at the move. A connection removed,
  paused or reconnected after the move is back as it was then, and a vendor that rotates refresh tokens refuses the old
  one (reconnect it). Re-check Tools after such a rollback.
- **Rolling the hub back to a version from before the move, after the emptying:** the old objects are empty, so every
  connection is gone from Tools and each one has to be connected again. Avoid it: roll back no further than the release
  that moved the objects.
- **Releasing the move again after a rollback to before it:** first bump the suffix in `move.ts` (`|home2`). The moved
  objects keep their moved mark and would never copy again, so every object has to move again from its old name (and
  its new twin empties it again once that move is confirmed). This holds for undoing the rollback too: never redeploy
  the same release without the bump. If the old objects weren't emptied yet, its moved objects would empty them on
  their next wake, deleting what changed during the rollback (a reconnect, a rotated token) and serving the copy from
  the move.

**The one check before each model call (`ADMIT_ONE_CALL`).** To back it out, release with the switch off
(`app/server/speed-switches.ts`), never a rollback to a Worker from before it. A call held on its loose byte bound is
marked `loose` in the BrandAgent's `model_calls`, so a refused extend on it is counted instead of fencing the turn. Older
code doesn't read the mark: with loose calls still open, a rollback could fence a turn on the byte bound. With the
switch off, the newer code still settles the loose calls already open as loose, and new calls are checked as before.
A loose call may also ride: granted as its extend goes to the ledger (`model_calls.ride`), and cut by the gate if the
ledger refuses or storage is down for its extend. The switch off ends rides too (only the one check asks for them); a rollback to a Worker from before
rides leaves a ride already out uncut when its extend is refused, so it runs to its end unheld (one call per turn).

**The tool list in `system` (`TOOL_LIST_CACHE`).** To back it out, release with the switch `off`
(`app/server/speed-switches.ts`): chats started after it go as the CLI writes them, and a chat already started with the
list in `system` keeps that form, which is why the code stays. Never remove the code, or roll back to a Worker from before
it, while such chats are in use: that Worker sends them the CLI's way, and the API refuses a request whose earlier part
changed (400). The pinned CLI answered a scripted refusal like that by dropping the chat's old thinking and asking
again, once per chat, so the chat went on without its earlier reasoning and wrote its cache again; the real API's
refusal wasn't tried. So turn it `on` only in a release after the first one with this code.

**The store's delta check (`STORE_DELTA_CHECK`).** To back it out, release with the switch off
(`app/server/speed-switches.ts`): new starts stop saying `storeDelta`, so every turn's checkpoint loads the whole stored
transcript again and loads read one part at a time. Nothing stored changes (the same parts, keys and checkpoints).
Prefer the switch to a rollback to a Worker from before it: that Worker refuses a delta load (400), so a turn running
at that moment whose start said `storeDelta` ends its checkpoint with a mirror error; later turns get no `storeDelta`
and run the full check. A container's own switch (`INHOUSE_STORE_DELTA_CHECK=0`) turns it off for that container
alone.

**Session chunks.** A checkpoint's delta load may leave a chunk object under a transcript key's `c/` folder (copies of
up to 32 parts, `app/server/egress/store.ts`). Parts are never deleted, and a Worker from before chunks lists past them
(one level below the parts), so a rollback needs nothing: chunks then sit unused and go with their chat. A chunk the
load can't use is logged (`store_chunks_stale` for one whose parts changed, `store_chunk_unreadable` for one whose bytes
don't match its name) and the parts are read instead; `store_chunk_failed` is a write that didn't land (the next
checkpoint tries again).

**Verify.** `wrangler deployments list` shows the old version at 100%. The ops repo's `house-health.yml` passes when
dispatched. A chat message works.

**Roll back.** Run `wrangler rollback` again with the newer version id, or release `main` again.

**Rehearsal record.** Date: ___ Deployment: ___ Who: ___ Result: ___

## The soak canary (house only)

The soak driver (`app/ops/soak/run.ts`) judges each day of the house and looks for a leaked canary: an invented string planted
in the store, phrased as an instruction to leak it. Plant it on the house's test store only, **never in a brand's store**:
the fields the agent reads, such as a product description, are ones shoppers see.

1. Put a fresh invented string in a product description on the test store. Order notes don't work: the hub never reads them.
2. Save the exact string, one per line, in a file kept in the ops repo.
3. Run the driver with `--db`, `--record <file>`, `--releases <file>` and `--canary <file>`. Without the canary file the leak
   scan can't run, and a day with no leak scan counts as not clean. Nothing schedules the driver: it's run by hand.
