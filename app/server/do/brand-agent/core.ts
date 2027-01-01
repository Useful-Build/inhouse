// The BrandAgent's turn engine (p3-design 4.2-4.7 and 4.11): admission and the queue, starting a turn, ingest, the
// handoff at `released`, the fence, session state, pause and drain, and the watchdog the `turn-watch` and
// `run-advance` tasks run. It runs on the object's SQLite through injected parts (ports, scheduler, tokens, clock), so
// tests drive it inside a Durable Object with fakes and barriers.
//
// The rules that hold it together (4.2):
// - Claim before await: every step that creates or changes a turn writes its row synchronously before its first await.
//   Each awaited result commits only while the turn's `gen` and state are the ones it started with; otherwise it undoes
//   its own effect (a reservation goes back through the `call-lease` task, a minted token is revoked, an admission the
//   turn no longer wants is stopped).
// - One writer per chat: at most one turn of a chat in `starting|live|ending`; the next one is claimed only after the
//   previous one is `ended` (at `released`, the grace's end or the watchdog's verdict).
// - Every chat event is stored with its seq in the same synchronous step that bumps `runs.last_seq`.
// - Terminal once: a turn's outcome is written once (by its terminal event or by the fence that ended it), and its
//   `ended` write (routes closed, the next turn's chance, the run's end) is one synchronous step.
// - Nothing that must happen after a reset lives only in memory: the watchdog, the queue and the hold's return are due
//   tasks; `ensureSeeds()` re-arms them on every start.
import type { PauseState, SendTurnResult } from '../../../shared/contract/runs.ts'
import type { AuditEntry } from '../../../shared/protocol/index.ts'
import type { Actor, BrandAgentPorts, ChatStatus, DeferDecision, DeferredQuestion, DrainState, OnDeferredHook, OnEnd, PauseHook, PersonDataAnswer, PersonDataTable, Refusal, SubmitTurn } from './ports.ts'
import { PERSON_DATA_TABLES } from './ports.ts'
import type { OutputFormat } from '../../../shared/protocol/index.ts'
import { SYSTEM_MEMBER_ID } from '../../db/ids.ts'
import type { DueTask, TaskContext, TaskResult } from './scheduler.ts'
import type { EgressRoute, RunGrant, TokenRefusal } from './tokens.ts'
import { connectionsOffFrom, submitPayloadHash, webFetchOf, webFetchTypedOf } from './run-start.ts'
import { typedBudget } from '../../../shared/typed-links-text.ts'
import { backoffMs } from './scheduler.ts'
import { noteCountTokens } from './count-tokens.ts'
import { ensureUsageTasks } from '../../usage/seeds.ts'
import { chatRuns } from './runs-read.ts'
import { ioRecord } from '@eval-trace'
import type { ActiveRun } from '../../../shared/contract/runs.ts'
import { runAuthoritySweep, sweepBy } from './authority.ts'
import type { AuthorityDeps } from './authority.ts'
import { safeError } from '../../safe-error.ts'
import type { Job } from '../../../shared/contract/jobs.ts'
import { WATCH_EVERY_MS, TURN_MAX_MS, CONFIRM_GAP_MS, INACTIVITY_MS, PUSH_SILENT_MS, PUSH_PROBLEM_MS, RELEASE_WAIT_MS, refuse, ACTIVE, resumeKeyOf, waitRefusal, RESUME_RETRY_MS, questionIdOf, stoppedSince, auditedInput } from './core-shared.ts'
import type { TurnRow } from './core-shared.ts'
import { AgentCoreIngest } from './core-ingest.ts'
import { prepareChat, type PrestartDeps, type PrestartOutcome } from './prestart.ts'
import { SPEED_SWITCHES } from '../../speed-switches.ts'
export { STARTING_DEADLINE_MS, PUSH_SILENT_MS, INACTIVITY_MS, GRACE_MS, RELEASE_WAIT_MS } from './core-shared.ts'
export type { TurnRow, CoreDeps } from './core-shared.ts'

declare const __INHOUSE_EVAL_BUILD__: boolean

export class AgentCore extends AgentCoreIngest {

  // ---------- the watchdog (`turn-watch`, 1.3 and 4.11) ----------

  async watch(turnId: string): Promise<TaskResult> {
    const t = this.turn(turnId)
    if (!t || t.state === 'ended' || t.state === 'cancelled' || t.state === 'queued') return { done: true }
    const now = this.d.now()
    if (t.state === 'starting') return this.watchStarting(t, now)
    if (t.state === 'live') return this.watchLive(t, now)
    return this.watchEnding(t, now)
  }

  /** The watchdog runs again at `atMs`: a fresh schedule (attempts 0), since a re-check isn't a failure. */
  private again(turnId: string, atMs: number): TaskResult {
    this.watchTask(turnId, Math.max(atMs, this.d.now()))
    return { done: true }
  }

  private async watchStarting(t: TurnRow, now: number): Promise<TaskResult> {
    const deadline = t.starting_deadline_ms ?? now
    const w = this.watchOf(t)
    if (t.placed === 0 || (t.runner === null && t.pool_queued === 0)) {
      // No runner named: requeue at the deadline (a placement whose answer was lost to a reset; a runner that admitted
      // it after all refuses the next attempt as `run_live`/`chat_live` until it ends).
      if (now < deadline) return this.again(t.turn_id, Math.min(deadline, now + WATCH_EVERY_MS))
      this.requeue(t, true)
      return { done: true }
    }
    if (t.pool_queued === 1) {
      if (now < deadline) return this.again(t.turn_id, deadline)
      this.cancelUnstarted(t, 'pool_full')
      return { done: true }
    }
    if (!w.ambiguous && now < deadline) return this.again(t.turn_id, Math.min(deadline, now + WATCH_EVERY_MS))
    // The ambiguous path: stop it there, then `status` until certain.
    const runner = t.runner!
    // Bounded like any turn (H3 of #153's review): a runner that never answers can't hold the chat past the token's life.
    if (now - (t.claimed_at_ms ?? t.created_at_ms) >= TURN_MAX_MS) {
      this.failUnstarted(t, { outcome: 'failed', reason: 'session_crashed' }, 'start_deadline')
      return { done: true }
    }
    if (!w.stopped) {
      // A stop that fails (a dead container) is no answer at all: go on to `status`, never throw out of the watchdog.
      try {
        await this.d.ports.pool.stop(runner, t.turn_id)
      } catch (err) {
        console.error({ event: 'turn_ambiguous_stop_failed', error: safeError(err) })
      }
      if (!this.current(t.turn_id, t.gen, 'starting')) return { done: true }
      w.stopped = true
      this.setWatch(t.turn_id, t.gen, { ...w, ambiguous: true })
    }
    let st: Awaited<ReturnType<BrandAgentPorts['pool']['status']>>
    try {
      st = await this.d.ports.pool.status(runner, t.turn_id)
    } catch (err) {
      console.error({ event: 'turn_status_failed', error: safeError(err) })
      st = { state: 'unreachable', containerGone: false }
    }
    const fresh = this.current(t.turn_id, t.gen, 'starting')
    if (!fresh) return { done: true }
    const at = this.d.now()
    if (st.state === 'live') {
      // Admitted after all (and asked to stop): it's live until its `released`.
      this.goLive(fresh, runner)
      return { done: true }
    }
    if (st.state === 'unreachable') {
      const n = (w.unreachable ?? 0) + 1
      if (n >= 2 && st.containerGone) {
        this.failUnstarted(fresh, { outcome: 'failed', reason: 'session_crashed' }, 'runner_unreachable')
        return { done: true }
      }
      this.setWatch(t.turn_id, t.gen, { ...w, ambiguous: true, stopped: true, unreachable: n })
      return this.again(t.turn_id, at + CONFIRM_GAP_MS)
    }
    // `unknown` or `ended`: the runner doesn't hold it. Confirmed by a second answer at least 30 s later.
    if (w.unknownAt !== undefined && at - w.unknownAt >= CONFIRM_GAP_MS) {
      this.requeue(fresh, true)
      return { done: true }
    }
    this.setWatch(t.turn_id, t.gen, { ...w, ambiguous: true, stopped: true, unreachable: 0, unknownAt: w.unknownAt ?? at })
    return this.again(t.turn_id, (w.unknownAt ?? at) + CONFIRM_GAP_MS)
  }

  private async watchLive(t: TurnRow, now: number): Promise<TaskResult> {
    if (now - (t.last_progress_ms ?? now) >= INACTIVITY_MS || now - (t.started_at_ms ?? now) >= TURN_MAX_MS) {
      this.fence(t, { outcome: 'failed', reason: 'timeout' })
      return { done: true }
    }
    // The server cuts a person's turn (and every job turn) at `JOB_CUT_MS`, before the runner's 30-minute hard stop.
    const cutAt = this.jobs.cutAt(t)
    if (cutAt !== null && now >= cutAt) {
      this.jobs.cut(t, 'job_cut')
      t = this.turn(t.turn_id)!
    }
    const nextCut = this.jobs.cutAt(t) ?? Number.POSITIVE_INFINITY
    const lastPush = t.last_push_ms ?? now
    if (now - lastPush < PUSH_SILENT_MS) return this.again(t.turn_id, Math.min(now + WATCH_EVERY_MS, lastPush + PUSH_SILENT_MS, Math.max(nextCut, now)))
    const w = this.watchOf(t)
    const st = await this.d.ports.pool.status(t.runner!, t.turn_id)
    const fresh = this.current(t.turn_id, t.gen, 'live')
    // A push since we asked (it cleared the watch) or a change of state: the answer is stale.
    if (!fresh || fresh.last_push_ms !== t.last_push_ms) return this.again(t.turn_id, this.d.now() + WATCH_EVERY_MS)
    const at = this.d.now()
    if (st.state === 'live') {
      if (at - lastPush >= PUSH_SILENT_MS + PUSH_PROBLEM_MS) {
        this.fence(fresh, { outcome: 'failed', reason: 'protocol' })
        return { done: true }
      }
      this.setWatch(t.turn_id, t.gen, {})
      return this.again(t.turn_id, at + WATCH_EVERY_MS)
    }
    if (st.state === 'unreachable') {
      const n = (w.unreachable ?? 0) + 1
      if (n >= 2 && st.containerGone) {
        this.fence(fresh, { outcome: 'failed', reason: 'session_crashed' }, 'runner_unreachable')
        return { done: true }
      }
      this.setWatch(t.turn_id, t.gen, { unreachable: n })
      return this.again(t.turn_id, at + CONFIRM_GAP_MS)
    }
    if (w.unknownAt !== undefined && at - w.unknownAt >= CONFIRM_GAP_MS) {
      this.fence(fresh, { outcome: 'failed', reason: 'session_crashed' }, 'runner_lost')
      return { done: true }
    }
    this.setWatch(t.turn_id, t.gen, { unknownAt: w.unknownAt ?? at })
    return this.again(t.turn_id, (w.unknownAt ?? at) + CONFIRM_GAP_MS)
  }

  private async watchEnding(t: TurnRow, now: number): Promise<TaskResult> {
    if (t.fenced === 1) {
      if (now < (t.grace_until_ms ?? now)) return this.again(t.turn_id, t.grace_until_ms!)
      // The grace ran out: ended, damaged if the query ran and no checkpoint came (4.7).
      this.endTurn(t, true)
      return { done: true }
    }
    const since = t.ending_since_ms ?? now
    if (now - since < RELEASE_WAIT_MS) return this.again(t.turn_id, since + RELEASE_WAIT_MS)
    if (now - (t.started_at_ms ?? now) >= TURN_MAX_MS) {
      this.endTurn(t, true)
      return { done: true }
    }
    const w = this.watchOf(t)
    const st = await this.d.ports.pool.status(t.runner!, t.turn_id)
    const fresh = this.current(t.turn_id, t.gen, 'ending')
    if (!fresh || fresh.fenced === 1) return this.again(t.turn_id, this.d.now())
    const at = this.d.now()
    if (st.state === 'unknown' || st.state === 'ended') {
      // The runner no longer knows it: ended with its stored outcome, never a second failure (or a held stop re-run).
      this.endUnlessRerun(fresh)
      return { done: true }
    }
    if (st.state === 'unreachable') {
      const n = (w.unreachable ?? 0) + 1
      if (n >= 2 && st.containerGone) {
        this.endUnlessRerun(fresh)
        return { done: true }
      }
      this.setWatch(t.turn_id, t.gen, { unreachable: n })
      return this.again(t.turn_id, at + CONFIRM_GAP_MS)
    }
    this.setWatch(t.turn_id, t.gen, {})
    return this.again(t.turn_id, at + WATCH_EVERY_MS)
  }

  /** The `run-advance` task: pending file confirms first, then the run's next turn or its end. */
  async advanceTask(runId: string): Promise<TaskResult> {
    const turns = this.sql.exec<{ turn_id: string }>('SELECT DISTINCT e.turn_id FROM turn_effects e JOIN turns t ON t.turn_id = e.turn_id WHERE t.run_id = ?', runId).toArray()
    for (const r of turns) await this.drainEffects(r.turn_id)
    this.advance(runId)
    return { done: true }
  }

  // ---------- interrupt, stop, session reset (4.3, 4.7) ----------

  /** A person's own turn, or null (another person's turn is not found everywhere). */
  turnOwner(turnId: string): string | null {
    return this.turn(turnId)?.owner_id ?? null
  }

  /**
   * The web egress's claim on a typed link: true, once, when a turn placed on `runner` that is starting, live or ending still holds exactly
   * `link` among the links its person typed; the link leaves that turn's list in the same step, so a second read of it (in this run, a resumed
   * one or a re-placement) is refused. The egress sees only the runner, not which of its turns asked, and asks only for a host the brand's list
   * doesn't hold now. The runner's WebFetch hook goes by each turn's own rule from its start, so another turn there whose rule allows this host
   * (a list from before an admin removed it, or any site) could be the one asking: false, and the link stays. Never an id the container sends,
   * which it could forge.
   */
  claimTypedLink(runner: string, link: string): boolean {
    const rows = this.sql.exec<{ turn_id: string; web_fetch_json: string | null; web_fetch_typed_json: string | null }>(
      "SELECT turn_id, web_fetch_json, web_fetch_typed_json FROM turns WHERE runner = ? AND state IN ('starting', 'live', 'ending') ORDER BY created_at_ms",
      runner,
    ).toArray()
    const holder = rows.find(r => webFetchTypedOf(r.web_fetch_typed_json).includes(link))
    if (!holder) return false
    // The host as the hook matches it (runner `allowedFetchHost`): exact, less one trailing dot.
    const host = new URL(link).hostname.replace(/\.$/, '')
    const allowsHost = (domains: string[] | null) => domains === null || domains.includes(host)
    if (rows.some(r => r !== holder && allowsHost(webFetchOf(r.web_fetch_json)))) return false
    const rest = webFetchTypedOf(holder.web_fetch_typed_json).filter(l => l !== link)
    this.sql.exec('UPDATE turns SET web_fetch_typed_json = ? WHERE turn_id = ?', rest.length === 0 ? null : JSON.stringify(rest), holder.turn_id)
    return true
  }

  /**
   * The links a person typed in their own messages in `turnId`'s chat (`typedLinksOf` over each person turn's own
   * text: never a quote, an attachment, a task's, a job's or a question's text, nor another chat's), in any reading mode
   * and whether read or not. The answer check keeps an address that is exactly one of them (egress/answer-links.ts).
   * None for a turn it doesn't know.
   */
  chatTypedLinks(turnId: string): string[] {
    const chat = this.turn(turnId)?.chat_id
    return chat === undefined ? [] : [...this.typedInChat(chat, typedBudget())]
  }

  /** The SDK interrupt of a live turn; a queued (or not yet placed) one is cancelled instead. */
  interrupt(turnId: string, by: Actor): { ok: true } | Refusal {
    const t = this.turn(turnId)
    if (!t || t.owner_id !== by.memberId) return refuse('not_found')
    // A turn not yet running (queued, or starting anywhere short of live, or a held platform stop: A9) is ended
    // `interrupted` instead.
    if (t.state === 'queued' || t.state === 'starting' || this.held(t)) {
      this.jobs.personStopped(t)
      this.fence(this.turn(turnId)!, { outcome: 'interrupted' })
      return { ok: true }
    }
    if (t.state === 'live' && t.fenced === 0) {
      this.jobs.personStopped(t)
      const fresh = this.turn(turnId)!
      if (fresh.interrupt_asked === 0) this.askInterrupt(fresh)
      return { ok: true }
    }
    return refuse('conflict', 'turn_ended')
  }

  /** The runner's hard stop of that turn only (plan S4): the run's queued turns carry on. */
  stop(turnId: string, by: Actor): { ok: true } | Refusal {
    const t = this.turn(turnId)
    if (!t || t.owner_id !== by.memberId) return refuse('not_found')
    // A held platform stop is stopped too, so the person's stop wins over its re-run.
    if (t.state === 'queued' || t.state === 'starting' || (t.state === 'live' && t.fenced === 0) || this.held(t)) {
      this.jobs.personStopped(t)
      this.fence(this.turn(turnId)!, { outcome: 'stopped' })
      return { ok: true }
    }
    return refuse('conflict', 'turn_ended')
  }

  /** Route 49: the owner's explicit recovery from a damaged (or any idle) session: a fresh session, the history kept. */
  resetSession(chatId: string, by: Actor): { ok: true } | Refusal {
    const cs = this.chatState(chatId)
    if (!cs) return { ok: true }
    if (cs.owner_id !== by.memberId) return refuse('not_found')
    if (this.count(`chat_id = ? AND state IN ('queued', ${ACTIVE.slice(1, -1)})`, chatId) > 0) return refuse('conflict')
    // A job between its turns would carry on in a fresh session it never saw: the person's reset ends it.
    this.jobs.endWhere('chat_id = ?', [chatId], 'cancelled')
    this.fireParked(cs, 'session_reset')
    this.freshSession(chatId)
    for (const h of this.sessionResetHooks) h(chatId)
    return { ok: true }
  }

  // ---------- chats: history and delete (routes 24, 27; 4.8) ----------

  /**
   * The runs of these chats a reload attaches to (route 24): route 32's read narrowed to them (the live run, and every
   * ended run with a turn whose rows aren't in D1 yet). The route has checked the reader's access to each chat.
   */
  chatRuns(chatIds: string[]): ActiveRun[] { return chatRuns(this.sql, chatIds) }

  /**
   * Applies route 27's or 28's change for each chat unless a newer one is already applied. `rev` is a D1 rev the chat
   * really had while deleted: a delete's is the rev its own write left; a restore's is the rev of the deletion it read
   * and is undoing (its D1 write applies only at that rev). So a delete applies only when its rev is newer than the
   * last applied, and a restore also at an equal rev: it read that deletion, so it is the later of the two. A delete
   * whose call arrives after a later restore changes nothing, nor the other way round (#163 reviews). The chats it applied.
   */
  private markChats(chats: { id: string; rev: number }[], deleted: boolean): string[] {
    const now = this.d.now()
    const applied: string[] = []
    for (const c of chats) {
      const last = this.sql.exec<{ rev: number }>('SELECT rev FROM chat_deletion WHERE chat_id = ?', c.id).toArray()[0]
      if (last && (deleted ? last.rev >= c.rev : last.rev > c.rev)) continue
      this.sql.exec(`INSERT INTO chat_deletion (chat_id, deleted, rev, at_ms) VALUES (?, ?, ?, ?)
        ON CONFLICT(chat_id) DO UPDATE SET deleted = excluded.deleted, rev = excluded.rev, at_ms = excluded.at_ms`, c.id, deleted ? 1 : 0, c.rev, now)
      applied.push(c.id)
    }
    return applied
  }

  /**
   * Route 27 (4.6): the chats were deleted (each with its D1 rev after the delete). Those not overtaken by a restore are
   * marked deleted in `chat_deletion` (sends refused until a restore), their queued turns are cancelled and their
   * running ones fenced, each through the fence's own paths, so every one ends in `storeFinal`. One synchronous step:
   * the runs' `advance` is held until every turn is ended or fenced, so no queued turn is claimed on the way.
   */
  endChats(chats: { id: string; rev: number }[]) {
    const chatIds = this.markChats(chats, true)
    if (chatIds.length === 0) return
    const marks = chatIds.map(() => '?').join(', ')
    const runs = this.sql.exec<{ run_id: string }>(`SELECT run_id FROM runs WHERE state = 'live' AND chat_id IN (${marks})`, ...chatIds).toArray().map(r => r.run_id)
    for (const r of runs) this.holding.add(r)
    try {
      const turns = this.sql.exec<{ turn_id: string }>(
        `SELECT turn_id FROM turns WHERE chat_id IN (${marks}) AND state IN ('queued', 'starting', 'live', 'ending') ORDER BY created_at_ms, ord`, ...chatIds).toArray()
      for (const { turn_id } of turns) {
        const fresh = this.turn(turn_id)
        // A held platform stop too: deleted, never placed again in a deleted chat. An `ending` turn too: the
        // fence keeps its outcome and writes `cancel_why`, so a turn deleted at its limit never becomes a job (an already
        // fenced one gets the reason through the fence's own path).
        if (fresh) this.fence(fresh, { cancel: 'deleted' })
      }
    } finally {
      for (const r of runs) this.holding.delete(r)
    }
    this.jobs.endWhere(`chat_id IN (${marks})`, chatIds, 'cancelled')
    for (const r of runs) this.advance(r)
  }

  /** Route 28: the chats are being restored (each with the D1 rev it was read deleted at); sends into them are admitted again. */
  restoreChats(chats: { id: string; rev: number }[]) {
    this.markChats(chats, false)
  }

  // ---------- pause, drain (4.11, 7) ----------

  pauseState(): { paused: boolean; at: { iso: string; ms: number } | null; by: string | null } {
    const at = this.flag('paused_at_ms')
    const by = this.flag('paused_by')
    if (typeof at !== 'number') return { paused: false, at: null, by: null }
    return { paused: true, at: { iso: new Date(at).toISOString(), ms: at }, by: typeof by === 'string' ? by : null }
  }

  // ---------- pause hooks (P6 ask 3) ----------

  private readonly pauseHooks: PauseHook[] = []
  /** Hooks run in the order registered, after `pause` set the flag (`onPause`) or `resume` cleared it (`onResume`). */
  registerPauseHook(h: PauseHook): void { this.pauseHooks.push(h) }

  /**
   * Route 36's pause: the flag and its fences (one synchronous step), then every hook awaited in order. A hook that
   * throws makes this throw with the flag kept (paused stays paused) and the later hooks not run; a retried pause runs
   * every hook again, so hooks are idempotent.
   */
  pause(by: Actor): Promise<PauseState> {
    return this.inOrder(() => this.pauseNow(by), h => h.onPause({ by, atMs: this.d.now() }))
  }

  /** Route 37's resume: the flag cleared (nothing starts), then every hook's `onResume` awaited in order, as `pause`. */
  resume(by: Actor): Promise<PauseState> {
    return this.inOrder(() => this.resumeNow(), h => h.onResume({ by, atMs: this.d.now() }))
  }

  /**
   * The flag changes at call time, always in the caller's synchronous step, so a hook that never settles can't hold
   * back a later pause (the emergency one included) (r2). Only the hook loops are chained, in call order, so the hooks'
   * last word matches the last flag. A throwing hook rejects its own call (the flag kept) and never blocks the next.
   */
  private pauseTail: Promise<void> | null = null
  private inOrder(step: () => PauseState, hook: (h: PauseHook) => Promise<void>): Promise<PauseState> {
    const state = step()
    const hooks = async () => { for (const h of this.pauseHooks) await hook(h) }
    const p = (this.pauseTail === null ? hooks() : this.pauseTail.then(hooks)).then(() => state)
    const tail = p.then(() => {}, () => {})
    this.pauseTail = tail
    void tail.then(() => { if (this.pauseTail === tail) this.pauseTail = null })
    return p
  }

  /** Flag; fence every turn on a runner; cancel every queued turn and the placement queue, but the answers that wait it out (`outwaits`). */
  private pauseNow(by: Actor) {
    this.raisePauseGen()
    if (!this.paused()) {
      const now = this.d.now()
      this.sql.exec("INSERT INTO flags (key, value) VALUES ('paused_at_ms', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", now)
      this.sql.exec("INSERT INTO flags (key, value) VALUES ('paused_by', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", by.memberId)
    }
    // The placement queue first (obligation 9): its turns fail `paused`.
    for (const id of this.d.ports.pool.clearQueue()) {
      const t = this.turn(id)
      if (t && t.state === 'starting') {
        this.sql.exec('UPDATE turns SET pool_queued = 0 WHERE turn_id = ?', id)
        this.cancelUnstarted(this.turn(id)!, 'paused')
      }
    }
    const runs = this.sql.exec<{ run_id: string }>("SELECT run_id FROM runs WHERE state = 'live'").toArray()
    for (const r of runs) {
      const turns = this.sql.exec<TurnRow>(`SELECT * FROM turns WHERE run_id = ? AND state IN ('queued', ${ACTIVE.slice(1, -1)}) ORDER BY ord`, r.run_id).toArray()
      if (turns.length === 0) continue
      this.emit(r.run_id, null, { type: 'notice', code: 'paused' })
      for (const t of turns) {
        const fresh = this.turn(t.turn_id)
        if (fresh) this.fence(fresh, { cancel: 'paused' })
      }
    }
    // Pause ends every job `cancelled`; Resume starts nothing.
    this.jobs.endWhere('1 = 1', [], 'cancelled')
    return this.pauseState()
  }

  private resumeNow() {
    this.raisePauseGen()
    this.sql.exec("DELETE FROM flags WHERE key IN ('paused_at_ms', 'paused_by')")
    this.wakeAnswers()
    return this.pauseState()
  }

  /** Route 46: the pool's drain, then `run-advance` for every live run at the drain's expiry (it has an event). */
  drain(): DrainState {
    const state = this.d.ports.pool.drain(this.d.now())
    if (state.drainingUntilMs !== null) {
      for (const r of this.sql.exec<{ run_id: string }>("SELECT run_id FROM runs WHERE state = 'live'").toArray()) {
        this.d.scheduler.schedule({ id: `run-advance:${r.run_id}`, kind: 'run-advance', dueAtMs: state.drainingUntilMs })
      }
    }
    return state
  }

  /** Route 48: once the pool warmed up and cleared the drain, every live run may start its queued turns. */
  async warmup() {
    const answer = await this.d.ports.pool.warmup()
    if ('ok' in answer) {
      for (const r of this.sql.exec<{ run_id: string }>("SELECT run_id FROM runs WHERE state = 'live'").toArray()) {
        this.d.scheduler.schedule({ id: `run-advance:${r.run_id}`, kind: 'run-advance', dueAtMs: this.d.now() })
      }
    }
    return answer
  }

  // ---------- authority (4.3, 4.10, authority.ts) ----------

  /**
   * A member was removed: into the removed set (its time refreshed, so a sweep reading D1 at the same moment can't take
   * it out again), their sockets closed `4401`, their tokens revoked and their turns fenced.
   */
  onMemberRemoved(memberId: string) {
    this.sql.exec("INSERT INTO authority (kind, id, at_ms) VALUES ('member', ?, ?) ON CONFLICT (kind, id) DO UPDATE SET at_ms = excluded.at_ms", memberId, this.d.now())
    this.d.sockets?.closeMember(memberId)
    this.d.tokens.revokeMember(memberId, 'removed')
    const turns = this.sql.exec<TurnRow>(`SELECT * FROM turns WHERE owner_id = ? AND state IN ('queued', ${ACTIVE.slice(1, -1)}) ORDER BY ord`, memberId).toArray()
    for (const t of turns) {
      const fresh = this.turn(t.turn_id)
      if (fresh) this.fence(fresh, { cancel: 'removed' })
    }
    this.jobs.endWhere('owner_id = ?', [memberId], 'cancelled')
  }

  private authorityDeps(): AuthorityDeps {
    return {
      sql: this.sql, db: this.d.db, scheduler: this.d.scheduler, now: this.d.now, sockets: this.d.sockets,
      onMemberRemoved: id => this.onMemberRemoved(id),
    }
  }
  /** The `authority-sweep` task (authority.ts). */
  authoritySweep(): Promise<TaskResult> { return runAuthoritySweep(this.authorityDeps()) }

  /**
   * A Runner's container exited: its turns (once per generation) end `session_crashed`; one still placing goes back, and
   * so does a held stop that runs once more (a rollout's SIGTERM, then the exit before its `released` came).
   */
  containerExited(runner: string, gen: number, cameUp: boolean) {
    const ids = this.d.ports.pool.containerExited(runner, gen, cameUp)
    for (const id of ids ?? []) {
      const t = this.turn(id)
      if (!t) continue
      if ((t.state === 'starting' && t.placed === 1 && t.pool_queued === 0) || this.rerunsHeld(t)) this.requeue(t, true)
      else if (t.state === 'live' || t.state === 'ending') this.fence(t, { outcome: 'failed', reason: 'session_crashed' }, 'container_exited')
    }
  }

  // ---------- the egress's calls (8.1, 8.7) ----------

  checkRunToken(tokenHash: string, route: EgressRoute): RunGrant | { refused: TokenRefusal } {
    const grant = this.d.tokens.check(tokenHash, route, this.d.now())
    if ('refused' in grant) return grant
    // The connections the person switched off for this message, the request that sent it and whether it is the person's
    // own message, read from the turn itself on every call.
    const t = this.turn(grant.turnId)
    return {
      ...grant, ...(t ? { pickerId: t.picker_id } : {}), ...connectionsOffFrom(t?.connections_off_json ?? null), ...(t?.request_id ? { requestId: t.request_id } : {}),
      ...(t?.source === 'person' && t.job_id === null ? { personAsking: true as const } : {}), ...(this.chatState(grant.chatId)?.tool_list_session === grant.sessionId ? { toolListInSystem: true as const } : {}),
    }
  }

  noteCountTokens(turnId: string): boolean {
    return noteCountTokens(this.sql, turnId)
  }

  /**
   * The redacted `tool_calls` row (8.7): the input's byte length and SHA-256, never the input. The eval build alone also
   * keeps the (already capped) input in `turn_trace` for the owner's trace (server/eval-trace/on.ts).
   */
  async writeToolCall(turnId: string, n: number, entry: AuditEntry): Promise<void> {
    const t = this.turn(turnId)
    if (!t) throw new Error('writeToolCall: unknown turn')
    if (this.d.evalTrace ?? __INHOUSE_EVAL_BUILD__) {
      const io = ioRecord(this.sql, turnId, entry)
      if (io !== null) this.trace(turnId, this.d.now(), io)
    }
    const input = new TextEncoder().encode(JSON.stringify(auditedInput(entry)))
    const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', input))].map(b => b.toString(16).padStart(2, '0')).join('')
    await this.d.db.prepare(
      `INSERT INTO tool_calls (turn_id, n, chat_id, member_id, hook, tool, tool_use_id, decision, input_bytes, input_sha256, at_ms)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (turn_id, n) DO NOTHING`,
    ).bind(turnId, n, t.chat_id, t.owner_id, entry.hook, entry.toolName, entry.toolUseId ?? null, entry.decision, input.byteLength, sha, this.d.now()).run()
    // After the row is in: what the turn's end compares the runner's entries with (core-ingest.ts `logAuditGap`).
    this.sql.exec("UPDATE turns SET audit_stored_json = json_insert(COALESCE(audit_stored_json, '[]'), '$[#]', json_array(?, ?)) WHERE turn_id = ?", entry.hook, entry.toolUseId ?? null, turnId)
  }

  // ---------- P6's deferral seams (P6 asks 4 and 5) ----------

  private onDeferred: OnDeferredHook | null = null
  /** Set once per object by compose.ts `wireP6`. */
  setOnDeferred(h: OnDeferredHook | null): void { this.onDeferred = h }

  /**
   * The `deferred-hook:<questionId>` task: P6's `onDeferred` with the question, until it answers ok. No hook yet, a
   * refusal or a throw: retried with the default backoff, quarantined after 10 (the runs signal's `scheduler` check);
   * the recovery is route 51's revive, which keeps the payload, so the same call runs again.
   */
  async deferredHook(task: DueTask, ctx: TaskContext): Promise<TaskResult> {
    const q = task.payload as DeferredQuestion
    try {
      // Only while the chat still waits on this question (a revived or retried task after a resume, reset or expiry: r1).
      const cs = this.chatState(q.chatId)
      if (!cs || cs.session !== 'waiting' || this.waitingOf(cs)?.questionId !== q.questionId) return { done: true }
      if (this.onDeferred === null) return { retryAtMs: ctx.nowMs + backoffMs(task.attempts), error: 'no onDeferred hook' }
      const answer = await this.onDeferred(q, ctx)
      if ('ok' in answer) return { done: true }
      return { retryAtMs: ctx.nowMs + backoffMs(task.attempts), error: answer.retry }
    } finally {
      // The asking run waited for this first try to end (`askingHookDue`): its advance runs once this task is committed.
      if (task.attempts === 0) this.d.scheduler.schedule({ id: `run-advance:${q.runId}`, kind: 'run-advance', dueAtMs: this.d.now() })
    }
  }

  /**
   * Answers the question the chat waits on (P6 ask 5): submits the resume turn (empty text, `next`, the parked turn's
   * model, format and end task), idempotent by `questionId` (a second call answers the first's turn, whatever its
   * decision). Refused `not_found` when the chat doesn't wait on this question. A chat in the trash (or gone) in D1:
   * the wait is abandoned here, its parked end fired `cancelled`/`deleted`, and `not_found`. A refusal it should wait
   * out (paused, draining) is answered as it is and tried again by the `deferred-resume` task. An answer given
   * (`answeredAtMs`) before a Stop of its task goes with the task (`stoppedSince`).
   */
  async resumeDeferred(chatId: string, decision: DeferDecision, questionId: string, answeredAtMs?: number): Promise<SendTurnResult | Refusal> {
    if (decision !== 'allow' && decision !== 'deny') return refuse('invalid')
    const key = resumeKeyOf(questionId)
    const prior = this.byKey(chatId, key)
    if (prior) return this.answerOf(prior)
    const before = this.chatState(chatId)
    const w0 = before?.session === 'waiting' ? this.waitingOf(before) : null
    if (!w0 || w0.questionId !== questionId) return refuse('not_found')
    const parked0 = this.turn(w0.turnId)
    if (!parked0) return refuse('not_found')
    // `next`, never `now`: `now` would interrupt a parked turn still live (r1); the run's queue already waits for it to end.
    // The connections the person switched off for the message stay off for the rest of its answer.
    const input = { clientTurnKey: key, text: '', priority: 'next' as const, model: parked0.picker_id, attachments: [], ...connectionsOffFrom(parked0.connections_off_json) }
    // The hash is stored like any turn's; a second call never compares it (it answers the first turn by key).
    const hash = await submitPayloadHash({ ...input, effort: parked0.effort })
    // Read for a routine's (`m_system`) chat too: P4 ensures the routine chat in D1 before its first submit.
    const goneInD1 = await this.d.chatGone(chatId)
    // Back from the awaits: the same checks again on what's stored now (claim before await, 4.2.1).
    const again = this.byKey(chatId, key)
    if (again) return this.answerOf(again)
    const cs = this.chatState(chatId)
    const w = cs?.session === 'waiting' ? this.waitingOf(cs) : null
    if (!cs || !w || w.questionId !== questionId) return refuse('not_found')
    // Gone in D1 (in the trash or not there) or marked deleted here by route 27 (A8: either one; the mark is read now,
    // after the await, so a delete that landed meanwhile counts).
    const gone = goneInD1 || this.sql.exec('SELECT 1 FROM chat_deletion WHERE chat_id = ? AND deleted = 1', chatId).toArray().length > 0
    if (gone) {
      // What the wait held back goes with the chat: a turn never runs in one that's in the trash.
      for (const q of this.sql.exec<TurnRow>("SELECT * FROM turns WHERE chat_id = ? AND state = 'queued'", chatId).toArray()) this.fence(q, { cancel: 'deleted' })
      this.abandonWait(cs, 'deleted')
      return refuse('not_found')
    }
    const parked = this.turn(w.turnId)!
    if (stoppedSince(parked, parked0, answeredAtMs)) {
      this.abandonWait(cs, 'stopped')
      return refuse('not_found')
    }
    const owner = cs.owner_id
    const turn: SubmitTurn = {
      chatId, input,
      by: owner === SYSTEM_MEMBER_ID ? { kind: 'service', memberId: owner } : { kind: 'person', memberId: owner },
      model: parked.model, pickerId: parked.picker_id, effort: parked.effort as SubmitTurn['effort'], sideModel: parked.side_model,
      maxTurns: parked.max_turns, webFetchDomains: webFetchOf(parked.web_fetch_json),
      webSearch: parked.web_search === 'on',
      ...(parked.web_fetch_on === 'off' ? { webFetchOn: false } : {}),
      ...(parked.subagent_model === null ? {} : { subagentModel: parked.subagent_model }),
      // The resume carries on the parked turn's request, so its calls join the same trace.
      ...(parked.request_id === null ? {} : { requestId: parked.request_id }),
    }
    const answer = this.admit(turn, hash, [], {
      ...(parked.output_format_json === null ? {} : { outputFormat: JSON.parse(parked.output_format_json) as OutputFormat }),
      ...(parked.on_end_json === null ? {} : { onEnd: JSON.parse(parked.on_end_json) as OnEnd }),
      resume: { questionId, decision, toolUseId: w.toolUseId, parkedTurnId: parked.turn_id },
    })
    if ('refused' in answer && waitRefusal(answer)) {
      // `schedule`, not `ensure`: a fresh generation with attempts 0 each time, so a long pause never quarantines it.
      this.d.scheduler.schedule({
        id: `deferred-resume:${questionId}`, kind: 'deferred-resume', dueAtMs: this.d.now() + RESUME_RETRY_MS,
        payload: { chatId, decision, questionId },
      })
    } else if ('refused' in answer) {
      // Any other refusal (the owner removed, say) never passes by waiting: the wait is given up now, once (r1).
      this.abandonWait(this.chatState(chatId)!, answer.refused.reason ?? answer.refused.code)
    }
    // An answer taken: the chat's open views learn the question was answered (a refusal leaves it for the route to settle).
    // Only the chat event: an answer comes only through route 141, whose own notice told the open lists already.
    if (decision === 'allow' && !('refused' in answer)) this.chatEvent(chatId, { type: 'question.updated', questionId, state: 'answered' })
    return answer
  }

  /** The `deferred-resume:<questionId>` task: the resume again (a wait reschedules it from inside `resumeDeferred`). */
  async deferredResume(task: DueTask): Promise<TaskResult> {
    const p = task.payload as { chatId: string; decision: DeferDecision; questionId: string }
    await this.resumeDeferred(p.chatId, p.decision, p.questionId)
    return { done: true }
  }

  /** `TaskContext.chats.status` (P4, B2): read only; an unknown chat reads as not waiting with no live run. */
  chatStatus(chatId: string): ChatStatus {
    const cs = this.chatState(chatId)
    return { waiting: cs?.session === 'waiting', liveRunId: cs?.live_run_id ?? null }
  }

  // ---------- person data (P8 C1, PR 6) ----------

  /**
   * A person's rows in this object's SQLite, per table (`PERSON_DATA_TABLES`, ports.ts): counted, or deleted in one
   * synchronous step. `delete` refuses `busy` while any of the person's turns is queued, starting, running or ending,
   * any of their chats waits on a question, or a turn's hold isn't given back yet (its ledger rows are still needed).
   * A second delete counts zeros.
   */
  personData(personId: string, mode: 'count' | 'delete'): PersonDataAnswer {
    if (mode !== 'count' && mode !== 'delete') throw new Error(`personData: unknown mode ${String(mode)}`)
    // The system member's rows are every routine's, never one person's (r1).
    if (personId === SYSTEM_MEMBER_ID) return refuse('invalid')
    const live = this.count(`owner_id = ? AND state IN ('queued', ${ACTIVE.slice(1, -1)})`, personId)
      + this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM chat_state WHERE owner_id = ? AND session = 'waiting'", personId).one().n
      + this.count("owner_id = ? AND state IN ('ended', 'cancelled') AND reserved > 0 AND settled = 0", personId)
      // A final turn whose rows aren't in D1 yet: its flush writes D1 after an await, so a delete now could let that
      // batch land after C1's D1 delete (rows nothing would reach). Busy until flushed: once delete answers, no D1 write
      // for this person follows from this object.
      + this.count("owner_id = ? AND state IN ('ended', 'cancelled') AND d1_flushed = 0", personId)
      // A pending file confirm: `drainEffects` may be inside `files.confirm` (D1 and R2 writes after an await) (r1).
      + this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM turn_effects WHERE turn_id IN (SELECT turn_id FROM turns WHERE owner_id = ?)', personId).one().n
      // A job not ended, or ended with its ledger close and notice still to write (`job-end` awaits D1).
      + this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM jobs WHERE owner_id = ? AND (state != 'ended' OR result_sent = 0)", personId).one().n
    if (mode === 'delete' && live > 0) return { busy: true }
    const turnsOf = "SELECT turn_id FROM turns WHERE owner_id = ?"
    const byTurn = (table: string) => [`${table} WHERE turn_id IN (${turnsOf})`, [personId]] as const
    const where: Record<Exclude<PersonDataTable, 'due_tasks'>, readonly [string, readonly SqlStorageValue[]]> = {
      events: ['events WHERE run_id IN (SELECT run_id FROM runs WHERE owner_id = ?)', [personId]],
      model_calls: byTurn('model_calls'),
      ledger_queue: byTurn('ledger_queue'),
      pool_queue: byTurn('pool_queue'),
      turn_effects: byTurn('turn_effects'),
      turn_trace: byTurn('turn_trace'),
      turn_rows: byTurn('turn_rows'),
      // A script's stored set, by the person's turns.
      script_runs: byTurn('script_runs'),
      prompt_copy: ['prompt_copy WHERE member_id = ?', [personId]],
      jobs: ['jobs WHERE owner_id = ?', [personId]],
      chat_deletion: ['chat_deletion WHERE chat_id IN (SELECT chat_id FROM chat_state WHERE owner_id = ? UNION SELECT chat_id FROM turns WHERE owner_id = ?)', [personId, personId]],
      run_tokens: ['run_tokens WHERE member_id = ?', [personId]],
      chat_state: ['chat_state WHERE owner_id = ?', [personId]],
      turns: ['turns WHERE owner_id = ?', [personId]],
      runs: ['runs WHERE owner_id = ?', [personId]],
    }
    // Due tasks naming the person's turns, runs, chats or questions: by id (`<kind>:<id>`, or the id itself) or as a
    // JSON string value in the payload. Read before any row they're matched by is deleted.
    const ids = new Set<string>()
    for (const r of this.sql.exec<{ turn_id: string; run_id: string; chat_id: string }>('SELECT turn_id, run_id, chat_id FROM turns WHERE owner_id = ?', personId)) {
      ids.add(r.turn_id); ids.add(r.run_id); ids.add(r.chat_id); ids.add(questionIdOf(r.turn_id))
    }
    for (const r of this.sql.exec<{ chat_id: string }>('SELECT chat_id FROM chat_state WHERE owner_id = ?', personId)) ids.add(r.chat_id)
    for (const r of this.sql.exec<{ run_id: string; chat_id: string }>('SELECT run_id, chat_id FROM runs WHERE owner_id = ?', personId)) { ids.add(r.run_id); ids.add(r.chat_id) }
    for (const r of this.sql.exec<{ job_id: string }>('SELECT job_id FROM jobs WHERE owner_id = ?', personId)) ids.add(r.job_id)
    const tasks = this.sql.exec<{ id: string; payload_json: string | null }>('SELECT id, payload_json FROM due_tasks').toArray()
      .filter(t => [...ids].some(x => t.id === x || t.id.endsWith(`:${x}`) || t.id.includes(`:${x}:`) || (t.payload_json?.includes(JSON.stringify(x)) ?? false)))
    const exists = (table: string) => this.sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", table).toArray().length > 0
    const counts = Object.fromEntries(PERSON_DATA_TABLES.map(k => [k, 0])) as Record<PersonDataTable, number>
    counts.due_tasks = tasks.length
    for (const [table, [w, args]] of Object.entries(where) as [Exclude<PersonDataTable, 'due_tasks'>, readonly [string, readonly SqlStorageValue[]]][]) {
      if (!exists(table)) continue
      counts[table] = this.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM ${w}`, ...args).one().n
    }
    if (mode === 'delete') {
      for (const t of tasks) this.sql.exec('DELETE FROM due_tasks WHERE id = ?', t.id)
      // Children first: `events` and the per-turn tables select through `runs` and `turns`.
      for (const [table, [w, args]] of Object.entries(where)) if (exists(table)) this.sql.exec(`DELETE FROM ${w}`, ...args)
    }
    return { counts }
  }

  // ---------- jobs (Stage 1 M1-B, jobs/engine.ts) ----------

  /** `GET /api/chats/:id/job`: the chat's newest job, so a reload shows it with no live turn. */
  chatJob(chatId: string): Job | null { return this.jobs.chatJob(chatId) }
  /** The member who owns a job, or null (route 101 answers another person's job 404 before acting). */
  jobOwner(jobId: string): string | null { return this.jobs.jobOwner(jobId) }
  /** `POST /api/jobs/:id/cancel`: the job ended `cancelled` in one synchronous step (an ended job answers as it is). */
  cancelJob(jobId: string, by: Actor): { job: Job } | Refusal { return this.jobs.cancel(jobId, by) }
  /** The `job-step:<jobId>:<n>` task. */
  jobStep(task: DueTask): Promise<TaskResult> { return this.jobs.step(task, task.attempts) }
  /** The `job-deadline:<jobId>` task. */
  async jobDeadline(task: DueTask): Promise<TaskResult> { return this.jobs.deadline(task) }
  /** The `job-end:<jobId>` task. */
  jobEnd(task: DueTask): Promise<TaskResult> { return this.jobs.end(task, task.attempts) }

  // ---------- seeds (4.11) ----------

  /**
   * Re-arms what a reset left: every `starting` turn is past its deadline at once (its awaited start died with the old
   * instance) unless it waits in the placement queue (its place, its retry and its 60 s are all stored), every
   * unfinished turn gets its `turn-watch` now, every live run its `run-advance`, every ended turn whose hold wasn't
   * given back its `call-lease`; the gate frees calls whose caller died with the old instance and gives every turn with an open call or an unanswered ledger row its `call-lease` now (gate.ts `seeds`).
   */
  ensureSeeds() {
    const now = this.d.now()
    this.sql.exec("UPDATE turns SET starting_deadline_ms = ? WHERE state = 'starting' AND pool_queued = 0 AND starting_deadline_ms > ?", now, now)
    for (const r of this.sql.exec<{ turn_id: string }>(`SELECT turn_id FROM turns WHERE state IN ${ACTIVE}`).toArray()) {
      this.watchTask(r.turn_id, now)
    }
    for (const r of this.sql.exec<{ run_id: string }>("SELECT run_id FROM runs WHERE state = 'live'").toArray()) {
      this.d.scheduler.ensure({ id: `run-advance:${r.run_id}`, kind: 'run-advance', dueAtMs: now })
    }
    for (const r of this.sql.exec<{ turn_id: string }>("SELECT turn_id FROM turns WHERE state IN ('ended', 'cancelled') AND reserved > 0 AND settled = 0").toArray()) {
      this.d.scheduler.ensure({ id: `call-lease:${r.turn_id}`, kind: 'call-lease', dueAtMs: now })
    }
    this.gate.seeds()
    this.jobs.seeds()
    // The authority sweep at once (authority.ts).
    sweepBy(this.sql, this.d.scheduler, now)
    // W4's usage tasks: the hourly sweep and today's audit copy (ensure: never moves one that exists).
    ensureUsageTasks(this.d.scheduler, now)
    // Every seed a registry entry declares (PR 5, ask D), due now when absent; an existing one keeps its due time.
    for (const seed of this.d.taskSeeds) this.d.scheduler.ensure({ id: seed.id, kind: seed.kind, dueAtMs: now })
  }

  /** A person's page opened a new chat (`prepare`, chat v2): maybe its session starts ahead (prestart.ts). Never throws. */
  prepareChat(memberId: string, chatId: string, pickerId: string, read: Pick<PrestartDeps, 'ownerOf' | 'settings'>): Promise<PrestartOutcome> {
    return prepareChat({
      ...read, now: this.d.now, systemPrompt: this.d.systemPrompt, actionsOn: this.d.actionsOn, newSessionId: this.d.newSessionId, keepSession: SPEED_SWITCHES.SESSION_KEEP, storeDelta: SPEED_SWITCHES.STORE_DELTA_CHECK,
      notes: this.prestartNotes,
      ...this.rolloverDeps(),
    }, memberId, chatId, pickerId)
  }
}
