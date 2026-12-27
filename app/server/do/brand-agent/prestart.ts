// A new chat's session started ahead of its first message (the `SESSION_PRESTART` switch). The browser opens a new
// chat's page with the chat's id already made and says so on its socket (`prepare`, chat v2 only); the object may then
// ask a container that is already running to start a spare session process for that chat (`POST /spares`), so the CLI
// is up when the message comes. Nothing the person wrote travels: the spare's launch is the start the chat's first turn
// would carry, less its token, its message and its turn's own fields.
//
// A started chat gets a resumed spare the same way (`expect`: the chat's checkpoint; its process resumes the chat's session
// at start-up), when its page opens and, so a kept session that reached its cap doesn't make the next send start fresh,
// when a person's turn in it is released (`rolloverChat`: the runner refuses it while it keeps the chat's process).
//
// The rules:
// - A new chat: one with no turns yet: none in D1, or the caller's own; never one with a `chat_state` row (a turn was
//   admitted), never a deleted one, never one another person holds.
// - A started chat (`resumedOf`): the caller's own, not deleted, with no turn in flight, its session resumable from a
//   checkpoint. No hold: the chat is the caller's already.
// - The id is held for the caller for `PRESTART_HOLD_MS` (`prestart_chats`), with the session id the spare was started
//   under, once the runner says it started one (a skip, a refusal or a failed ask leaves the hold as it was): the chat's
//   first start uses that session id (`takeReserved`), so the runner sees the same launch. While the hold stands, another
//   person's first send naming the id is refused as a chat that isn't theirs (`reservedByOther`). The hold is the
//   object's row only: no chat row is made, in D1 or here.
// - A chat's signal counts once per `PREPARE_EVERY_MS` (30 s) from one person, and a person's signals come back one per
//   30 s after a burst of `PREPARE_BURST` (`prestart_people`), so tasks opened in a row each get one and a person's longest
//   run is still two a minute. The rest are dropped unread. The runner caps what one person holds (`SPARE_PER_PERSON`).
// - The spare's tool servers connect at its start-up with a prestart token (tokens.ts `mintPrestart`): this person, this
//   chat, the list methods only, for a spare's life; a resumed spare's also reads the chat's transcript, never writes it.
//   The chat's next turn replaces it with its own. With it goes what those servers list, hashed (prompt-copy.ts
//   `toolStamp`, with every connection on, as the token lists them): a first turn whose own stamp is the same takes the
//   lists the spare read, and reads none. A released turn's spare (`rolloverChat`) sends none: its turn's stamp may hold
//   connections that turn switched off, which the token doesn't.
// - Never wakes a container: the pool asks only a runner already up (pool.ts `prestart`), and the runner only a container
//   already running at `SPEED_VERSION` or later (runner.ts). A start on another launch never takes the spare (the
//   runner's own check): a guess wrong here costs the spare, never the turn.
// - With the switch off nothing is read, held or sent.
import { PRESTART_OUTCOMES, type PrestartNote } from '../../../shared/contract/runs.ts'
import { SpareStart } from '../../../shared/protocol/spare.ts'
import type { BrandSkillFile } from '../../../shared/protocol/brand-skills.ts'
import type { ResolvedTurn } from '../../api/runs.ts'
import type { ModelRefusal } from '../../model/catalog.ts'
import type { CoreDeps } from './core-shared.ts'
import type { RunnerPoolPort, SubmitTurn } from './ports.ts'
import { buildStart, type StartWithoutToken } from './run-start.ts'
import { LAST_ROUTES } from './core-shared.ts'
import { safeError } from '../../safe-error.ts'
import { PREPARE_EVERY_MS, PRESTART_HOLD_MS, reservedByOther, spendSignal } from './prestart-hold.ts'

export type PrestartOutcome = (typeof PRESTART_OUTCOMES)[number]

/** How long a chat's note outlives its signal: as long as the longest-waiting session it can have started (a resumed one, 15 min). */
const NOTE_LIFE_MS = 15 * 60_000
/** Chats noted at once; past it the oldest note goes. */
const NOTES_MAX = 64

type Note = { code: PrestartNote; at: number }
/** Under `PREPARE_EVERY_MS` since `at`; a clock that stepped back past `at` counts as after it, never as a wait until it catches up. */
const recent = (at: number, now: number) => now >= at && now - at < PREPARE_EVERY_MS

/**
 * What became of each chat's last `prepare`, in memory only (an object restart loses it, and the next start then says
 * `none`): read once by the chat's next start for its timing record, so a turn can say why a spare was or wasn't taken.
 * Codes only.
 */
export class PrestartNotes {
  readonly #notes = new Map<string, Note>()
  /** When each person's last counted signal for each chat came. In memory: a restart costs the person one more signal, no more. */
  readonly #counted = new Map<string, number>()

  /** Whether this chat's signal from this person counted under `PREPARE_EVERY_MS` ago. */
  countedLately(memberId: string, chatId: string, now: number): boolean {
    const at = this.#counted.get(`${memberId} ${chatId}`)
    return at !== undefined && recent(at, now)
  }

  counted(memberId: string, chatId: string, now: number): void {
    const key = `${memberId} ${chatId}`
    this.#counted.delete(key)
    this.#counted.set(key, now)
    if (this.#counted.size > NOTES_MAX) this.#counted.delete(this.#counted.keys().next().value!)
  }

  /**
   * The signal's outcome, replacing what was noted. The note is the caller's to move on (`in_flight` to its outcome): once
   * a start has read it or a later signal replaced it, it is no longer here, so moving it on says nothing.
   */
  set(chatId: string, code: PrestartNote, now: number): Note {
    const note = { code, at: now }
    this.#notes.delete(chatId)
    this.#notes.set(chatId, note)
    if (this.#notes.size > NOTES_MAX) this.#notes.delete(this.#notes.keys().next().value!)
    return note
  }

  /** A dropped signal: it hides no note from the last `PREPARE_EVERY_MS`, whose signal is why it was dropped. */
  dropped(chatId: string, code: PrestartNote, now: number): void {
    const n = this.#notes.get(chatId)
    if (n === undefined || !recent(n.at, now)) this.set(chatId, code, now)
  }

  /** The chat's note, taken out: `none` when no signal for it reached the object (or its note is old). */
  take(chatId: string, now: number): PrestartNote {
    const n = this.#notes.get(chatId)
    this.#notes.delete(chatId)
    return n === undefined || now - n.at > NOTE_LIFE_MS ? 'none' : n.code
  }
}

/** Route 29's resolved settings (a person's send carries them as `SubmitTurn`, where the helpers' model is optional). */
export type PrestartSettings = Omit<ResolvedTurn, 'subagentModel'> & Pick<SubmitTurn, 'subagentModel'>

export interface PrestartDeps {
  sql: SqlStorage
  now: () => number
  /** `SPEED_SWITCHES.SESSION_PRESTART`. */
  on: boolean
  /** The object can't start anything now (paused, draining, or the person removed). */
  shut: (memberId: string) => boolean
  /** D1's word on the chat (route 23's row), as route 29 reads it. */
  ownerOf: (chatId: string) => Promise<{ ownerId: string; deleted: boolean } | null>
  /** Route 29's settings for the composer's model (`resolveTurnSettings`). */
  settings: (pickerId: string) => Promise<PrestartSettings | { refused: ModelRefusal }>
  systemPrompt: CoreDeps['systemPrompt']
  actionsOn?: () => Promise<boolean>
  brandSkills: (ownerId: string, chatId: string) => Promise<BrandSkillFile[]>
  newSessionId?: () => string
  keepSession: boolean
  storeDelta: boolean
  pool: Pick<RunnerPoolPort, 'prestart'>
  /**
   * The spare's prestart token (tokens.ts `mintPrestart`): its tool servers connect and list as this person in this chat
   * (`transcript`: a resumed spare's, which also reads the chat's session).
   */
  mintPrestart: (memberId: string, chatId: string, sessionId: string, transcript: boolean) => Promise<string>
  /** Where each signal's outcome is noted for the chat's next start. */
  notes: PrestartNotes
}

/** One `prepare` signal. Never throws: every outcome is logged (`session_prestart`) and returned. */
export async function prepareChat(d: PrestartDeps, memberId: string, chatId: string, pickerId: string): Promise<PrestartOutcome> {
  let mine: Note | undefined
  const outcome = await prepare(d, memberId, chatId, pickerId, note => (mine = note)).catch((err: unknown) => {
    console.error({ event: 'session_prestart_failed', error: safeError(err) })
    return 'failed' as const
  })
  console.log({ event: 'session_prestart', outcome })
  if (mine !== undefined) Object.assign(mine, { code: outcome, at: d.now() })
  else if (outcome === 'rate_limited') d.notes.dropped(chatId, outcome, d.now())
  else d.notes.set(chatId, outcome, d.now())
  return outcome
}

const deleted = (sql: SqlStorage, chatId: string) => sql.exec('SELECT 1 FROM chat_deletion WHERE chat_id = ? AND deleted = 1', chatId).toArray().length > 0
const started = (sql: SqlStorage, chatId: string) => sql.exec('SELECT 1 FROM chat_state WHERE chat_id = ?', chatId).toArray().length > 0

/** Whether the chat may be held for this person now: no turn admitted, not deleted, not another person's hold. */
function open(sql: SqlStorage, chatId: string, memberId: string, nowMs: number): boolean {
  return !started(sql, chatId) && !deleted(sql, chatId) && !reservedByOther(sql, chatId, memberId, nowMs)
}

/** A started chat's session as its next turn would resume it (core-start.ts `start`). */
export type Resumed = { sessionId: string; expect: NonNullable<SpareStart['expect']> }

/**
 * The started chat's session, when a resumed spare may be started for it for this person now: their own chat, not
 * deleted, no turn of it queued, starting or running, and its session resumable from a checkpoint. Null otherwise.
 */
export function resumedOf(sql: SqlStorage, chatId: string, memberId: string): Resumed | null {
  const cs = sql.exec<{ owner_id: string; session: string; session_id: string | null; checkpoint_main_entries: number | null; checkpoint_last_uuid: string | null; checkpoint_last_uuid_index: number | null; dropped_calls: string | null }>(
    'SELECT owner_id, session, session_id, checkpoint_main_entries, checkpoint_last_uuid, checkpoint_last_uuid_index, dropped_calls FROM chat_state WHERE chat_id = ?', chatId).toArray()[0]
  if (cs === undefined || cs.owner_id !== memberId || deleted(sql, chatId)) return null
  if (cs.session !== 'resumable' || cs.session_id === null || cs.checkpoint_main_entries === null || cs.checkpoint_main_entries < 1) return null
  // A spare loads the session at its start-up, before any run says which calls to leave out.
  if (cs.dropped_calls !== null) return null
  if (sql.exec("SELECT 1 FROM turns WHERE chat_id = ? AND state IN ('queued', 'starting', 'live', 'ending') LIMIT 1", chatId).toArray().length > 0) return null
  return { sessionId: cs.session_id, expect: { mainEntries: cs.checkpoint_main_entries, lastUuid: cs.checkpoint_last_uuid, lastUuidIndex: cs.checkpoint_last_uuid_index } }
}

const sameResumed = (a: Resumed | null, b: Resumed): boolean => a !== null && a.sessionId === b.sessionId && JSON.stringify(a.expect) === JSON.stringify(b.expect)

/** The runner's word on a spare, as an outcome. */
const outcomeOf = (answer: Awaited<ReturnType<NonNullable<RunnerPoolPort['prestart']>>>): PrestartOutcome =>
  'started' in answer ? 'started' : 'skipped' in answer ? answer.skipped : answer.refused

async function prepare(d: PrestartDeps, memberId: string, chatId: string, pickerId: string, counted: (note: Note) => void): Promise<PrestartOutcome> {
  const send = d.pool.prestart?.bind(d.pool)
  if (!d.on || send === undefined) return 'off'
  const now = d.now()
  // The rate first, so a flood costs one row read each and nothing else.
  if (d.notes.countedLately(memberId, chatId, now) || !spendSignal(d.sql, memberId, now)) return 'rate_limited'
  d.notes.counted(memberId, chatId, now)
  counted(d.notes.set(chatId, 'in_flight', now))
  // Old holds go here (a hold is kept a while past its end for `takeReserved`, see above).
  d.sql.exec('DELETE FROM prestart_chats WHERE until_ms <= ?', now - PRESTART_HOLD_MS)
  if (d.shut(memberId)) return 'busy'
  // A started chat: its resumed spare, or nothing.
  const resumed = started(d.sql, chatId) ? resumedOf(d.sql, chatId, memberId) : null
  if (resumed === null && !open(d.sql, chatId, memberId, now)) return 'refused'
  const [owner, settings] = await Promise.all([d.ownerOf(chatId), d.settings(pickerId)])
  if (owner !== null && (owner.ownerId !== memberId || owner.deleted)) return 'refused'
  if ('refused' in settings) return 'model_off'
  const web = { fetch: settings.webFetchDomains, fetchOn: settings.webFetchOn, search: settings.webSearch }
  const builder = d.systemPrompt
  // The turn id is the builder's log key only; this is no turn.
  const [prompt, skills] = await Promise.all([
    typeof builder === 'string' ? { text: builder, actions: undefined } : builder('prestart', web, { ownerId: memberId, chatId }),
    d.brandSkills(memberId, chatId),
  ])
  const actions = prompt.actions ?? (await d.actionsOn?.()) === true
  // What the spare's tool servers list under its prestart token (every connection on), as a turn's start would say it.
  const stamp = 'toolStamp' in prompt ? prompt.toolStamp : undefined
  // The fence after the reads: a turn admitted, a delete, a pause or another hold meanwhile ends it here (a started chat:
  // a turn or anything else that moved its session).
  const at = d.now()
  if (d.shut(memberId)) return 'refused'
  if (resumed !== null) {
    if (!sameResumed(resumedOf(d.sql, chatId, memberId), resumed)) return 'refused'
  } else if (!open(d.sql, chatId, memberId, at)) return 'refused'
  const held = resumed !== null ? undefined
    : d.sql.exec<{ session_id: string; until_ms: number }>('SELECT session_id, until_ms FROM prestart_chats WHERE chat_id = ? AND owner_id = ?', chatId, memberId).toArray()[0]
  const sessionId = resumed?.sessionId ?? held?.session_id ?? d.newSessionId?.() ?? crypto.randomUUID()
  let spare: SpareStart
  try {
    // The next turn's start (core-start.ts `start`, then `mintAndPlace`) with what its message adds left out.
    const { runId: _r, prompt: _p, attachments: _a, resume: _re, expect: _e, titleFrom: _t, ...launch } = buildStart({
      turnId: 'prestart', chatId, sessionId, expect: resumed?.expect ?? null, text: '', quote: null, attachments: [], model: settings.model, sideModel: settings.sideModel,
      effort: settings.effort as Parameters<typeof buildStart>[0]['effort'], maxTurns: settings.maxTurns, webFetchDomains: settings.webFetchDomains, webSearch: settings.webSearch,
      systemPrompt: prompt.text, subagentModel: settings.subagentModel, actions, context: '',
      auditLate: LAST_ROUTES.includes('audit'), storeDelta: d.storeDelta, keepSession: d.keepSession,
    })
    spare = SpareStart.parse({ ...launch, ...(skills.length > 0 ? { brandSkills: skills } : {}), ...(resumed === null ? {} : { expect: resumed.expect }) })
  } catch (err) {
    console.error({ event: 'session_prestart_unbuildable', error: safeError(err) })
    return 'unbuildable'
  }
  // A resumed spare holds nothing here: the runner takes it only for this very checkpoint.
  if (resumed !== null) return outcomeOf(await d.mintPrestart(memberId, chatId, sessionId, true).then(token => send(spare, token, stamp, memberId)))
  // Held before the send (a first send of another person's meanwhile is refused), and only kept for a spare the runner
  // started: anything else puts the hold back as it was (a first send that took it meanwhile leaves nothing to undo).
  d.sql.exec('INSERT OR REPLACE INTO prestart_chats (chat_id, owner_id, session_id, until_ms) VALUES (?, ?, ?, ?)', chatId, memberId, sessionId, at + PRESTART_HOLD_MS)
  const undo = () => held === undefined
    ? d.sql.exec('DELETE FROM prestart_chats WHERE chat_id = ? AND owner_id = ? AND session_id = ?', chatId, memberId, sessionId)
    : d.sql.exec('UPDATE prestart_chats SET until_ms = ? WHERE chat_id = ? AND owner_id = ? AND session_id = ?', held.until_ms, chatId, memberId, sessionId)
  // Minted only now, for a spare about to be asked for: the runner's own refusals leave it unused, to expire.
  const answer = await d.mintPrestart(memberId, chatId, sessionId, false).then(token => send(spare, token, stamp, memberId)).catch((err: unknown) => {
    undo()
    throw err
  })
  if (!('started' in answer)) undo()
  return outcomeOf(answer)
}

/** What `rolloverChat` reads: the switch, the object's state, the brand's skills, the pool and the token. */
export type RolloverDeps = Pick<PrestartDeps, 'sql' | 'on' | 'shut' | 'brandSkills' | 'pool' | 'mintPrestart'>

/**
 * A person's turn in a chat was released: a resumed spare for the chat's next turn, from this turn's own launch (its
 * stored start less the turn's fields) and the checkpoint it left, so a kept session that ended (its turn, age or budget
 * cap, or anything else) doesn't make the next send start fresh. The runner refuses it (`chat_busy`) while it keeps the
 * chat's process, which is the usual case. Only a person's own message, with the session kept (`keepSession`), and only
 * when `resumedOf` allows. Never throws: the outcome is logged (`session_rollover`) and returned.
 */
export async function rolloverChat(d: RolloverDeps, turn: { chatId: string; ownerId: string; source: string; startJson: string | null }): Promise<PrestartOutcome> {
  const outcome = await rollover(d, turn).catch((err: unknown) => {
    console.error({ event: 'session_rollover_failed', error: safeError(err) })
    return 'failed' as const
  })
  if (outcome !== 'off') console.log({ event: 'session_rollover', outcome })
  return outcome
}

async function rollover(d: RolloverDeps, turn: { chatId: string; ownerId: string; source: string; startJson: string | null }): Promise<PrestartOutcome> {
  const send = d.pool.prestart?.bind(d.pool)
  if (!d.on || send === undefined || turn.source !== 'person' || turn.startJson === null) return 'off'
  const was = JSON.parse(turn.startJson) as StartWithoutToken
  if (was.keepSession !== true) return 'off'
  if (d.shut(turn.ownerId)) return 'busy'
  const resumed = resumedOf(d.sql, turn.chatId, turn.ownerId)
  if (resumed === null || resumed.sessionId !== was.sessionId) return 'refused'
  const skills = await d.brandSkills(turn.ownerId, turn.chatId)
  if (d.shut(turn.ownerId) || !sameResumed(resumedOf(d.sql, turn.chatId, turn.ownerId), resumed)) return 'refused'
  let spare: SpareStart
  try {
    // The turn's own typed links aren't the next turn's (and a turn with them was never kept).
    const { runId: _r, prompt: _p, attachments: _a, resume: _re, expect: _e, titleFrom: _t, live: _l, toolStamp: _s, noFiles: _n, brandSkills: _b, webFetchTyped: _w, ...launch } = was
    spare = SpareStart.parse({ ...launch, ...(skills.length > 0 ? { brandSkills: skills } : {}), expect: resumed.expect })
  } catch (err) {
    console.error({ event: 'session_rollover_unbuildable', error: safeError(err) })
    return 'unbuildable'
  }
  return outcomeOf(await d.mintPrestart(turn.ownerId, turn.chatId, resumed.sessionId, true).then(token => send(spare, token, undefined, turn.ownerId)))
}
