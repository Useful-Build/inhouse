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
  holds the workflows and scripts that call them, with each brand's names and ids. Steps below name the entry point; the
  ops repo's script name is a placeholder until it's rehearsed (see each Rehearsal record). The restore has one: the
  ops repo's hand-dispatched `house-restore-drill.yml` runs steps 2 to 5 on the house (see Restore).
- Never rehearse on the house deployment from an unapproved head, and never with real brand data.
- Write down who approved what, and when, before you act. The audit log records the action, not the reason.

## Pause a brand

**When.** A brand's agent is misbehaving, a key leaked, or an Admin asks. Pausing stops the agent, not the app.

**Steps.**
1. An Admin presses Pause in Settings (route 36, `POST /api/pause`). Any Admin can, and our people are Admins on the brand's own app.
   Every live turn is fenced, every queued one is cancelled and nothing new is admitted.
2. For a restore or a key leak, also stop scheduled work: switch off the brand's routines and tell the ops repo's
   scheduled jobs to skip the brand (person deletion, retention, the soak driver).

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

**Model key (Anthropic).**
1. Create the new key in the brand's Anthropic workspace. Keep payload logging off on it.
2. Put it on the product Worker through a secret card (`wrangler secret put`, which deploys a version). The secret's
   name is in the ops repo.
3. Revoke the old key in the Anthropic console only after step 4 passes.
4. Verify: send one chat message and one routine run. Both answer, and the run's usage shows on the new key.

**Hub key (`HUB_TOKEN_KEYS`).** Rotate the connector hub's token encryption keys without downtime:

1. Add the new key to `keys` in `HUB_TOKEN_KEYS`, keeping `current` unchanged. Set it with `wrangler secret put HUB_TOKEN_KEYS` (through a secret card; this deploys a new version).
2. Update `current` to the new `kid` and put again. New envelopes seal under the new key while old envelopes still decrypt.
3. Wait for scheduled refreshes to re-seal existing records (Shopify refreshes about every 12 h; reads also re-seal lazily), or call `ServerGateway.reencrypt(scope, accountId)` per account. Connections by address (`mcp:<slug>`) are never refreshed into a new key: call `ServerGateway.reencryptConnections(scope)`, which walks the connections index and answers each connection's `kid` (or its error code).
4. Once `ServerGateway.status` shows the new `kid` for every account, and `reencryptConnections` shows it for every connection, remove the old key from `keys` and put again.

Removing a key still in use marks that record `key_unavailable`: a client-credentials account discards it and re-grants (`signin_key_missing`); an OAuth account requires a reconnect.

**Tool tokens** (the steps for Shopify's reconnect and Slack are to confirm in the rehearsal; no code here defines them).
Shopify: a client credentials account refreshes its own token (about every 12 hours). To replace the
app's client secret, rotate it in the Dev Dashboard, update the stored credential through the connector's reconnect
flow, then check `ServerGateway.status`. Slack: reinstall the app or rotate the signing secret in the Slack app
settings, then put the new value through a secret card.

**Verify.** One read through each connector works. Nothing logs `key_unavailable` or `signin_key_missing`.

**Roll back.** Until the old key is revoked, put the old value back through a secret card. After revoking, create a
new key: a revoked key can't be restored.

**Rehearsal record.** Date: ___ Deployment: ___ Who: ___ Result: ___

## Remove a member

**When.** Someone leaves the brand, or an account is compromised.

**Steps.**
1. An Admin removes the member in Settings (route 6, `DELETE /api/members/:id`). Any Admin can remove any member.
   The last active Admin can't be removed (`last_admin`): make another Admin first (route 5).
2. Remove them from the brand's Cloudflare Access app policy, so they can't sign in at all.
3. If they asked for their data to go, run person deletion after: a plan (a dry run that counts), then a run that takes
   only that plan (`app/ops/delete/person.ts`). It pseudonymises the member row and keeps the id. The audit log stays.

**Verify.** The member list shows them removed. Their next request gets a refusal. The audit log has a
`member.removed` line. After deletion, the plan's counts and the run's counts match, and the deletion log has a `done`
entry.

**Roll back.** Removal isn't undone. Invite them again; they come back as a new membership. A deleted person can't be
restored (that's the point).

**Rehearsal record.** Date: ___ Deployment: ___ Who: ___ Result: ___

## Restore

**When.** The brand's database or stores are lost or damaged and an R2 backup is the way back. The restore never
writes to the live database: it builds a new one, and a switch at the end points the deployment at it.

Roles: the **operator** is an active Admin in the restored database who runs the steps. The **approver** is an active Admin who approves in writing. They may be the same person. Only when the restored database has no active Admin at all are both the service row `m_system`, and ops sends an Admin invite after the switch.

### 1. Freeze and approve
1. Pause the brand (above).
2. Stop the person-deletion job and the retention cron from the snapshot until the switch. Anything either does after
   the snapshot would be lost, and step 5 refuses if it happened.
3. Get an Admin's approval **in writing** (email, or a message from the brand to Inhouse support). Save the message. The
   confirm in step 4 names that Admin as `approvedBy`, so the approval must exist before it runs.
4. Pick the backup id and write down why.

**On the house: the drill.** After step 1, dispatch the ops repo's `house-restore-drill.yml` from `main`
(`backup_id`, `operator_id`, `approved_by`; both ids are active Admins of the restored database, or `m_system` for both when it has none). It runs steps 2 to 5 with app main's code into a new D1
`inhouse-house-restore-r<run>-<attempt>`, reads the live database only, writes R2 only under `restore/<restoreId>/`,
rewinds no Durable Object, stops instead of deleting a live R2 object when the deletion-log replay would (the stop names
the key; those deletions belong to the switch), and stops after `checkBeforeSwitch`; its summary says what the switch would do. It refuses to
start while an earlier `inhouse-house-restore-*` copy exists: delete that copy by hand first (it holds brand data that
later deletions don't reach). The switch is a separate, separately approved change.

### 2. Snapshot, write and prove (`app/ops/backup/restore.ts`)
Run the restore against a freshly migrated target database. Pass each Durable Object's recovery time from point-in-time
recovery. It runs, in order: snapshot the live audit log and the deletion log list to `restore/<restoreId>/snapshot/`;
check the backup (manifest, format, the same set of applied migrations as the target, the same schema, every part's rows
and sha256);
check the target is fresh; write each part; re-read and prove every table against the manifest; write the restore
record. The migration check compares names, not the order they were applied in: a backup taken before a later
migration, even an additive one, is refused on a target that has it, and the reason names each migration missing or
extra on the target. Migrate the target to exactly the backup's migrations.

`schema_mismatch` means the migration names agree and the tables, indexes or triggers don't: the refusal names the objects
(comments, spacing and creation order don't count). A migration file was edited after the brand applied it, the two
databases applied them in an order that gives another result, or a database was changed by hand. Compare the named
objects' `sql` in `sqlite_master` with the live database's, make the fresh target match, and run the restore again. A
backup without a schema fingerprint skips this check.

A backup without a migration list (`migrations` in its manifest) is refused as `manifest_invalid: migrations`. Use a
later backup, or take a new one if the live database is readable.

The result is `restored_unreconciled`. That is not done. If the live database can't be read, the snapshot records the
gap and the audit lines come from the daily copy, so lines after the last copied one are lost.

### 3. Reconcile (`app/ops/backup/reconcile/`)
Run it on the `restored_unreconciled` record. Each step is idempotent, so a refused or stopped run is finished by
running it again. In order:
1. **FTS rebuild** (`rebuildAfterRestore`, `app/ops/backup/fts/rebuild.ts`). It rebuilds both search indexes, runs
   FTS5's integrity check against the source and writes `restore/<restoreId>/fts.json`. The reconcile continues only if
   the call and that file both say `rebuilt`. **If it fails**, the search index isn't proven to match the data: don't
   confirm. Read `fts.json` for the failing index, fix the cause and run the reconcile again. Never switch with a
   failed rebuild.
2. **Audit re-append.** Audit lines newer than the backup come back with their own ids, so history never rewinds. A
   line whose actor has no member row in the restored database gets a placeholder row first, named "Former member",
   with no email, title or photo, and `removed` so it can't sign in. Each placeholder gets a
   `restore.member_placeholder` line.
3. **Member changes again.** Removals and role changes recorded in those lines are applied again, so a removed member
   doesn't come back with old access. Re-invites after a removal aren't replayed: invite them again.
4. **Outbox hold** (`app/server/outbox/restore-hold.ts`). The restored database is the backup's, so it can name
   actions the live brand sent after the backup, and grants it revoked since. The hold sets `outbox_gate.restore_hold`
   (no answer and no send while it's set) and `do_gen = -1` (so the first sync after the switch re-seats the gate at the
   recovered BrandAgent's generation). Every `approved` or `sending` action, and every `waiting` one the re-appended
   audit lines show was approved after the backup, becomes "Needs a check" with an `action.needs_check` line
   (`why: restore`). With an audit gap (lines read from the daily copy), every `waiting` action is held too. A
   `waiting` action the live brand denied, withdrew or let expire after the backup is closed again the same way. Every
   live permission is revoked with reason `restore`. The record's `reconcile.outbox` lists the held action ids, the
   revoked permission ids and the closed action ids. Once this restore is confirmed, the step changes nothing. Nothing held is ever sent by the system: after the switch, the approver (or an Admin) checks the tool
   and says whether it went out. A Resume never lifts the hold; only the confirm does.
5. **Deletion-log replay.** Apply each retention job at its logged cutoffs and repeat person deletions from each
   store's recovery point. If a person deletion stopped after pseudonymisation, replay the member update. Any
   later retry has its own log entries. Run reconcile in the recovered BrandAgent's context when replay reaches
   its retention data. Pass its SQLite storage as `retentionSql` and its `personData` through `brandAgentRunner`.

A refusal is stored on the record (`reconcile.refusal`) and returned. Read it by name. `record_changed` means another
run wrote the record: stop the other run, then run the reconcile again.

**Paths you may hit.**
- **Old team rows.** A backup from before the one-door release (decision 0032) may hold `kind='inhouse'` rows, and
  audit lines they wrote. A backup taken after Release 2 holds them as retired Admins with no sign-in. A backup from before it restores at its own migration level (above), so the rows are still `kind='inhouse'` until 0902 is applied to that database. Either way they are inert:
  they can't sign in and can't be the operator or the approver. A re-appended line whose actor has no row in the
  restored database gets the "Former member" placeholder, as for any other removed person.
- **The operator and the approver.** Each must be an active Admin in the restored database. The restored `members`
  table is the backup's, so an Admin who existed at the backup is already there. Before you pick the backup, run
  `SELECT id FROM members WHERE kind='person' AND role='admin' AND status='active'` on the target and use those ids.
  Never hand-INSERT a row into the target. If that query returns nothing, see the next item.
- **Replay stopped on `last_admin`.** The replay deletes a person the same way person deletion does, and person
  deletion refuses the last active Admin. If the replay stops on `last_admin`, the brand has no other Admin in the
  restored database. Don't skip it. Have the Admin make a second Admin (or invite one), run the reconcile again, then
  go on. If the restored database has no active Admin at all, the confirm in step 4 takes `m_system` as both the
  actor and `approvedBy`, but only then, and you record why in writing. Send the brand's owner an Admin invite once the
  switch is done.
- **Replay stopped** (`replay_stopped`: a store is `busy`, or `last_admin` above). Fix the cause, then run the
  reconcile again. Each step is idempotent.
- **Replay refused for a custom store with no runner** (`replay_custom_unrun`). The replay is planned before anything is
  written, so nothing was written. Don't skip it: the store's runner has to exist first. Stop and ask the orchestrator.

### 4. Confirm
Run the confirm (`confirmRestore`) with two ids: the actor is an active Admin in the restored database, and
`approvedBy` is the active Admin whose written approval you hold. They may be the same person. When the restored
database has no active Admin at all, both are `m_system`. The confirm refuses unless every step is done, and refuses if anything was
logged in the deletion log after the replay read it. It writes one `restore.confirmed` line, clears the outbox hold
in the same batch (and sets `do_gen` back to -1, so nothing is claimed until the live BrandAgent's first sync after the
switch), and the record becomes `restored`. A record from before the hold existed (`outbox: 'p8b_pending'`)
is refused: run the reconcile again first.

### 5. Hard gate: `checkBeforeSwitch`
Right before the switch, run `checkBeforeSwitch` against the live database. This is a **hard gate**: no switch on
anything but `{ ok: true }`. It refuses on `deletion_after_replay` (a deletion was logged after the replay read the
log) and `audit_after_snapshot` (the live database wrote an audit line after the snapshot). Either means the freeze
leaked. Start again from a new snapshot.

### 6. Switch
Point the deployment's D1 binding at the restored database through the ops repo's deploy (a new Worker version with the
new database id). Then resume the brand and re-enable person deletion and retention.

**Verify.** The record says `restored` and its confirm names both ids. A chat message, a Library search and the member
list work. A person deleted after the backup is still gone. The audit log runs unbroken: ids continue past the backup's
last line. The operator records the restore in the rehearsal record and the incident notes.

**Roll back.** Before the switch, nothing live changed: delete the target database, and keep the `restore/<restoreId>/`
prefix as the record. After the switch, redeploy the previous release's database binding. Then the old
database is live again but is missing whatever was written after the switch: pause first and plan the gap.

**Rehearsal record.** Date: ___ Deployment: ___ Who: ___ Backup id: ___ Result: ___

## Teardown

**When.** A brand leaves, or a test deployment is retired. Not for a restore.

**Don't do this by hand.** A teardown script (its own piece, owned by the ops repo) does it. Deleting a Worker leaves
its container applications behind, so the script must:
1. Require the brand id and an Admin's written approval, and refuse on the house deployment without Wasim's OK.
2. Pause the brand and take a final backup, and check that backup proves.
3. **Verify the account and list the container applications before** the teardown. Review and record their IDs.
4. Recheck the account and the reviewed ID set, then delete each container application **explicitly**, one by one.
   Before the hub goes, call `ServerGateway.teardownConnections(scope)`: it walks the connections index and removes
   each connection by address (revoking what it can), and answers one row per connection with its code.
5. Delete the Workers, the Durable Object classes, D1, R2 prefixes or buckets, queues and secrets, in the order the
   dependencies need.
6. Remove the Access applications, the DNS records and the custom domain.
7. **List the container applications after.** Fail loudly, with the leftover names, if any remain.
8. Write a record: what was removed, the before and after lists, who approved.

Steps for the operator: pause the brand, get the written approval, run the script in the ops repo, and read both lists.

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
on both Shopify apps, set `SHOPIFY_WEBHOOK_SECRETS` via a secret card and scope the Access bypass to
`/api/webhooks/shopify/*`. The three POST routes (91–93) authenticate deliveries with Shopify's HMAC.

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
tasks' chat records: export it for a data request, and erase those tasks' records for a redact, as for any stored copy
in the data map. For a `shop/redact`, do the same for every line. Closing the request clears the customer ID from the
log's lines. The lines stay, so the task still counts as one that read customer details.

Two more places hold what such a task wrote, in the agent's own words, from its first read on. Check both for a redact:

- **Files the task made.** They're kept out of the Library and stay the chat's own, so they go when the chat's records
  are erased. Confirm none is left: `SELECT id, name FROM chat_files WHERE chat_id = ? AND created_at_ms >= ?` (the
  chat, and the `at_ms` of its first line in the log).
- **Approval cards the task asked for.** A change to a connected tool, or one asked through `approval_request`, waits on
  a card that shows the agent's words, and the card outlives the chat: `outbox_actions.args_json`, `card_json` and
  `detail_json`, and a batch's `outbox_items`. List them with
  `SELECT id, state, operation FROM outbox_actions WHERE chat_id = ? AND created_at_ms >= ?`. Deny any that still waits
  (Approvals), then delete the finished rows as the retention job does; a batch's items go with its row.

For redaction, check backups against the data map. Record any copies that age out and make sure a restore cannot
reintroduce the erased data. Record completion in the private ops record using the internal request ID.

After the topic's work is complete, use the `release` service token through the private ops workflow to
`POST /api/ops/privacy-requests/:id/close` (route 94). Pass the internal privacy request ID. Confirm the response
is `closed` or `already_closed` and that the audit log has `privacy.closed`. Closing clears the request's customer,
order and data request IDs.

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

**Steps.** A brand's Worker and hub are released only from the private ops repo (`house-release.yml` for the house),
never by this repo's `deploy.yml`, which ships the demo site alone. No workflow rolls a brand back yet: through the ops
repo, note the current Worker and hub version ids, then run `wrangler rollback <version-id>` on the product Worker (and
on the hub only when the bad release changed it). A rollback doesn't undo a migration. If the bad release added one, check the
release notes before you roll back: an older Worker on a newer schema is only safe when the migration was additive.
If it wasn't, restore instead. A turn already running when the Worker rolls back to one from before `cold_why`
([runbook-tracing.md](runbook-tracing.md)) can fail at its end, since its start asked for that field; turns sent after it don't. The connector hub can't roll back across its `v2` migration (see "Release the connector
hub" above).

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
