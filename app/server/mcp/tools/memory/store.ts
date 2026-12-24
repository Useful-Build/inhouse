// The `memory` store slot. What the agent remembers, over D1:
// the memory tools (search, save, update, forget, list) and the Memory pages' routes (43 to 45) read and write through
// it. Every method takes data and returns data (the store contract in server/routes.ts).
// - A person fact counts at once (`active`). A brand fact waits for an admin's OK (`waiting`), unless it is an active
//   admin's own words (`ownWords`: their own message in their own chat) and the brand didn't turn on "Require approval
//   for all team rules" (`m:ask`). A member's, a routine's, a check-back's, a job step's and a shared chat's always wait.
// - A change to an approved brand fact, or a request to retire it, follows the same rule. One that waits is kept beside
//   the approved words (`pending_*`), which go on counting: no read but `waiting` gives it, and a rejected one leaves
//   the fact as it was. A proposal never moves `updated_at_ms`: that is when the words that count last changed.
// - A person's `m:learn` off refuses their saves and rewords, in the same statement that would write.
// - Every write is guarded by owner, `rev` and status. A brand write tries to count at once first and falls back to
//   waiting in the same batch: the first one moves `rev`, so at most one of them applies (an audit line goes in the same
//   batch, written only when its change matched a row).
// - Reads go through the one visibility rule (visibility.ts); the routes' owner checks read a fact by id first.
// - Customer personal data is refused on save and update (personal-data.ts), with a reason the agent can read.
import type { MemoryLine } from '../../../../shared/contract/memory.ts'
import { auditInsert } from '../../../db/audit.ts'
import { SYSTEM_MEMBER_ID, writeStamp } from '../../../db/ids.ts'
import type { At } from '../../../db/members.ts'
import { all, first, runBatch, stmt } from '../../../db/sql.ts'
import type { SqlValue, Stmt } from '../../../db/sql.ts'
import { personalDataIn } from './personal-data.ts'
import type { PersonalDataKind } from './personal-data.ts'
import { factVisible, matchExpression } from './visibility.ts'

export type MemoryScope = 'brand' | 'person'
export type MemoryStatus = 'active' | 'waiting' | 'forgotten'

/** A proposal waiting beside an approved team fact: new words, or `text` null to retire it. */
export interface Pending {
  text: string | null
  by: string
  /** As `createdByName` and `createdByService`, for who proposed it. */
  byName: string | null
  byService: boolean
  atMs: number
}

/** A saved fact as the store returns it. */
export interface Fact {
  /** The FTS rowid; the tools' list cursor. */
  n: number
  id: string
  scope: MemoryScope
  ownerId: string | null
  text: string
  status: MemoryStatus
  sourceChatId: string | null
  createdBy: string
  /** The saver's current name (null once pseudonymised or for an unknown id); `createdByService` for a service row. */
  createdByName: string | null
  createdByService: boolean
  createdAtMs: number
  updatedAtMs: number
  rev: number
  /** What waits beside the approved words. For the admins' list and the answer to who proposed it, never for a read. */
  pending: Pending | null
}

/** A fact that counts now, for the notes a task starts with: no id, and nothing that waits. */
export interface CountingFact { scope: MemoryScope; text: string; changedAtMs: number }

/** Why a save or an update was refused. */
export type WriteRefusal =
  | { refused: 'personal_data'; kind: PersonalDataKind }
  /** A service member (a routine's run, `m_system`) never saves a person fact every routine would then read. */
  | { refused: 'service_person_fact' }
  /** The run's member isn't an active member any more. */
  | { refused: 'no_member' }
  /** This person turned off "Learn from my chats" (`m:learn`): nothing is saved or reworded for them. */
  | { refused: 'learning_off' }

export type SaveResult = { saved: Fact } | { duplicate: Fact } | WriteRefusal
/** A waiting team fact somebody else saved: only an admin decides on it. */
export type SomeoneElsesWaiting = { waitsForAdmin: true }
export type UpdateResult =
  /** The fact's own words changed; its status says whether they count or still wait. `replaced`: the proposal this ended. */
  | { updated: Fact; replaced: Pending | null }
  /** The change waits beside the approved words. */
  | { proposed: Fact; replaced: Pending | null }
  /** It says that already. `replaced`: the proposal to change it, taken back by this. */
  | { unchanged: Fact; replaced: Pending | null }
  | { notFound: true } | { conflict: true } | SomeoneElsesWaiting | WriteRefusal
export type ForgetResult =
  /** The person's own fact, gone at once. */
  | { forgotten: Fact }
  /** A team fact that waited, taken back by who saved it. */
  | { withdrawn: Fact }
  /** An approved team fact, retired at once by an admin's own words. */
  | { retired: Fact }
  /** The request to retire it waits; the fact still counts. */
  | { proposed: Fact; replaced: Pending | null }
  | { notFound: true } | { conflict: true } | SomeoneElsesWaiting
/** A route write: the fact as it is after the change, the fact as it is now (stale or wrong status), or no such fact. */
export type SetForgottenResult = { ok: Fact } | { conflict: Fact } | { notFound: true }

/** An admin's decision: `was` is the fact as they decided on it. */
export type DecidedResult = { ok: Fact; was: Fact } | { conflict: Fact } | { notFound: true }

/** Who writes, and whether these are their own words: the turn is the person's own message in a chat only they read. Absent: anything else, which never counts for the team at once. */
interface Writer { memberId: string; ownWords?: boolean; nowMs: number; requestId: string }

export interface MemoryStore {
  /** Visible facts matching `query` (words or "a phrase"), best first. */
  search(memberId: string, query: string, limit: number): Promise<Fact[]>
  /** Visible facts, newest first, after the fact numbered `beforeN` (a cursor), optionally of one scope. */
  list(memberId: string, opts: { scope?: MemoryScope; beforeN: number | null; limit: number }): Promise<Fact[]>
  /** A visible fact by id, or null. */
  visible(memberId: string, id: string): Promise<Fact | null>
  /**
   * Every fact that counts for `reader`, theirs and the team's, the latest change first (at most 2000). `reader` is a
   * member id, or null where only the team's may be read: a routine, or a chat others read.
   */
  counting(reader: string | null): Promise<CountingFact[]>
  /** The facts closest to `f` in its own scope, best first, at most 3: those that count, and `memberId`'s own that wait. */
  closest(memberId: string, f: Fact): Promise<Fact[]>
  /** Saves a new fact (person scope: the writer's own; brand scope: the team's, waiting unless an admin's own words count at once). */
  save(input: Writer & { scope: MemoryScope; text: string; chatId: string | null }): Promise<SaveResult>
  /** Changes a fact's words: the writer's own, an approved team fact (proposed unless it counts at once), or a waiting one they saved. */
  update(input: Writer & { id: string; text: string }): Promise<UpdateResult>
  /** Retires a fact, by the same rules as `update`. */
  forget(input: Writer & { id: string }): Promise<ForgetResult>
  /** Route 43's data: every fact visible to `memberId`, the team's and their own, newest first (at most 1000 of each). */
  page(memberId: string): Promise<{ team: Fact[]; personal: Fact[] }>
  /** Any fact by id, whatever its status (the routes' owner check reads it first). */
  byId(id: string): Promise<Fact | null>
  /** Route 44: the owner forgets their person fact (`true`), or undoes that, at `ifRev`. */
  setPersonForgotten(input: { id: string; ownerId: string; forgotten: boolean; ifRev: number }, at: At): Promise<SetForgottenResult>
  /**
   * Route 45: an Admin forgets a team fact, active or waiting (`true`), or undoes
   * that (it waits for an admin's OK again), at `ifRev`. Writes `memory.forgotten` or `memory.restored`, by `at.actorId`.
   */
  setBrandForgotten(input: { id: string; forgotten: boolean; ifRev: number }, at: At): Promise<SetForgottenResult>
  /**
   * Route 78: an Admin approves or rejects what waits, at `ifRev`. A new fact: `active` or `forgotten`. A proposal on an
   * approved fact: approved, its words replace the old ones or the fact is retired; rejected, only the proposal goes.
   * Writes `memory.approved` or `memory.rejected` with the revision decided (`memory.forgotten` for a fact retired), by
   * `at.actorId`, in the same batch.
   */
  setBrandApproved(input: { id: string; approved: boolean; ifRev: number }, at: At): Promise<DecidedResult>
  /**
   * Route 77: the team facts something waits on, a new fact or a proposal on an approved one, newest first, at most
   * `limit` held to 1 to `WAITING_MAX` (a non-number throws). The only read of what waits.
   */
  waiting(limit: number): Promise<Fact[]>
  /**
   * The words of the approved team facts that hold any of `addresses`: active now, with exactly the words an admin
   * pressed Approve on (`memory.approved`). An admin's own words that counted at once aren't among them.
   */
  approvedTexts(addresses: readonly string[]): Promise<string[]>
}

interface FactRow {
  n: number
  id: string
  scope: MemoryScope
  owner_id: string | null
  text: string
  status: MemoryStatus
  source_chat_id: string | null
  created_by: string
  created_at_ms: number
  updated_at_ms: number
  rev: number
  pending_text: string | null
  pending_by: string | null
  pending_at_ms: number | null
  creator_name: string | null
  creator_kind: string | null
  proposer_name: string | null
  proposer_kind: string | null
}

const COLUMNS = `m.n, m.id, m.scope, m.owner_id, m.text, m.status, m.source_chat_id, m.created_by, m.created_at_ms,
  m.updated_at_ms, m.rev, m.pending_text, m.pending_by, m.pending_at_ms, c.name AS creator_name, c.kind AS creator_kind,
  p.name AS proposer_name, p.kind AS proposer_kind`
const NAMES = 'LEFT JOIN members c ON c.id = m.created_by LEFT JOIN members p ON p.id = m.pending_by'
const FROM = `FROM memories m ${NAMES}`

const pendingOf = (r: FactRow): Pending | null => {
  if (r.pending_at_ms === null) return null
  if (r.pending_by === null) throw new Error(`memory ${r.id}: a proposal by nobody`)
  return { text: r.pending_text, by: r.pending_by, byName: r.proposer_name, byService: r.proposer_kind === 'service', atMs: r.pending_at_ms }
}
const fact = (r: FactRow): Fact => ({
  n: r.n, id: r.id, scope: r.scope, ownerId: r.owner_id, text: r.text, status: r.status, sourceChatId: r.source_chat_id,
  createdBy: r.created_by, createdByName: r.creator_name, createdByService: r.creator_kind === 'service',
  createdAtMs: r.created_at_ms, updatedAtMs: r.updated_at_ms, rev: r.rev, pending: pendingOf(r),
})

/** A switch row that is off: the settings store writes `false` as the text `false`; a reset (`null`) or a missing row is on. */
const SWITCH_OFF = (owner: string, key: string) => `EXISTS (SELECT 1 FROM settings WHERE owner = ${owner} AND key = '${key}' AND value_json = 'false')`
/**
 * Whether an admin's own words count at once (one `?`: the writer's member id): an active admin person, and the brand
 * didn't turn `m:ask` on. Missing or reset (`null`) is off, the default.
 */
const COUNTS_AT_ONCE = `(EXISTS (SELECT 1 FROM members WHERE id = ? AND kind = 'person' AND role = 'admin' AND status = 'active')
  AND NOT EXISTS (SELECT 1 FROM settings WHERE owner = 'brand' AND key = 'm:ask' AND value_json = 'true'))`
const NOTHING_PENDING = 'pending_text = NULL, pending_by = NULL, pending_at_ms = NULL'

/** On the `memories` row aliased `m`: a team fact an admin has to decide on. */
export const SOMETHING_WAITS = "m.scope = 'brand' AND (m.status = 'waiting' OR (m.status = 'active' AND m.pending_at_ms IS NOT NULL))"

const base64url = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')

/** The most waiting facts `waiting()` ever returns (SQLite reads a negative LIMIT as no limit, so it's clamped here). */
export const WAITING_MAX = 200

/** A new fact id: `mem_` + 128 random bits. */
export const newMemoryId = (): string => `mem_${base64url(crypto.getRandomValues(new Uint8Array(16)))}`

const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
const toldBy = (name: string | null, service: boolean): string =>
  service ? 'Your Inhouse agent saved this during a routine' : `${name ?? 'A former member'} told your Inhouse agent in a task`

/** The fact as the Memory pages show it (`MemoryLine`): the words that count, never what is proposed beside them. */
export function factLine(f: Fact): MemoryLine {
  return {
    key: f.id,
    text: f.text,
    source: toldBy(f.createdByName, f.createdByService),
    at: instant(f.createdAtMs),
    rev: f.rev,
    scope: f.scope,
    ...(f.status === 'forgotten' ? { forgotten: true } : {}),
    ...(f.status === 'waiting' ? { waiting: true as const } : {}),
  }
}

/** The fact as an admin decides on it: with a proposal beside it, that too, and who proposed it and when. */
export function decisionLine(f: Fact): MemoryLine {
  const p = f.pending
  if (p === null) return factLine(f)
  return {
    ...factLine(f), waiting: true, source: toldBy(p.byName, p.byService), at: instant(p.atMs),
    ...(p.text === null ? { retiring: true as const } : { proposed: p.text }),
  }
}

export function memoryStore({ db }: { db: D1Database }): MemoryStore {
  const byId = async (id: string) => {
    const r = await first<FactRow>(db, stmt(`SELECT ${COLUMNS} ${FROM} WHERE m.id = ?`, id))
    return r && fact(r)
  }
  const visible = async (memberId: string, id: string) => {
    const r = await first<FactRow>(db, stmt(`SELECT ${COLUMNS} ${FROM} WHERE m.id = ? AND ${factVisible('m')}`, id, memberId))
    return r && fact(r)
  }
  // D1's `meta.changes` counts the FTS triggers' writes too, so a statement that changed its one row reports more than 1:
  // every check here is "changed any" (each statement names one row by its unique id).
  const changes = async (sql: string, ...params: SqlValue[]) => (await runBatch(db, [stmt(sql, ...params)]))[0].meta.changes
  const learningOff = async (memberId: string) =>
    (await first<{ n: number }>(db, stmt(`SELECT 1 AS n WHERE ${SWITCH_OFF('?', 'm:learn')}`, memberId))) !== null
  const memberActive = async (memberId: string) =>
    (await first<{ n: number }>(db, stmt("SELECT 1 AS n FROM members WHERE id = ? AND status = 'active'", memberId))) !== null
  /** After a guarded write: the change, the fact as it is now, or no such fact (of that scope and owner). */
  const settle = async (changed: number, id: string, scope: MemoryScope, ownerId: string | null): Promise<SetForgottenResult> => {
    const now = await byId(id)
    if (!now || now.scope !== scope || (ownerId !== null && now.ownerId !== ownerId)) return { notFound: true }
    return changed > 0 ? { ok: now } : { conflict: now }
  }

  /** The fact `memberId` may ask to change: one they can see, or a waiting team fact they saved themselves. */
  const changeable = async (memberId: string, id: string): Promise<{ fact: Fact } | { notFound: true } | SomeoneElsesWaiting> => {
    const f = await byId(id)
    if (f === null || f.status === 'forgotten') return { notFound: true }
    if (f.scope === 'person') return f.status === 'active' && f.ownerId === memberId ? { fact: f } : { notFound: true }
    return f.status === 'waiting' && f.createdBy !== memberId ? { waitsForAdmin: true } : { fact: f }
  }
  /** Runs `now` (its change first), then `wait`, in one batch at one `rev`: whether the change counted at once, or was kept to wait. */
  const countOrWait = async (now: readonly Stmt[], wait: Stmt): Promise<[direct: boolean, held: boolean]> => {
    const results = await runBatch(db, [...now, wait])
    return [now.length > 0 && results[0].meta.changes > 0, results[results.length - 1].meta.changes > 0]
  }
  /** Nothing was written: the same proposal waits already (a retry, or two people asking the same), or the fact moved. */
  const againProposed = async (current: Fact, text: string | null): Promise<{ proposed: Fact; replaced: null } | { conflict: true }> => {
    const after = await byId(current.id)
    const same = after !== null && after.rev === current.rev && after.status === 'active' && after.pending !== null && after.pending.text === text
    return same ? { proposed: after, replaced: null } : { conflict: true }
  }

  return {
    async search(memberId, query, limit) {
      const match = matchExpression(query)
      if (match === null) return []
      const rows = await all<FactRow>(db, stmt(
        `SELECT ${COLUMNS} FROM memories_fts f JOIN memories m ON m.n = f.rowid ${NAMES}
         WHERE memories_fts MATCH ? AND ${factVisible('m')} ORDER BY bm25(memories_fts), m.n DESC LIMIT ?`,
        match, memberId, limit,
      ))
      return rows.map(fact)
    },

    async list(memberId, { scope, beforeN, limit }) {
      const rows = await all<FactRow>(db, stmt(
        `SELECT ${COLUMNS} ${FROM} WHERE ${factVisible('m')} AND (? IS NULL OR m.scope = ?) AND (? IS NULL OR m.n < ?) ORDER BY m.n DESC LIMIT ?`,
        memberId, scope ?? null, scope ?? null, beforeN, beforeN, limit,
      ))
      return rows.map(fact)
    },

    visible,

    async counting(reader) {
      const rows = await all<{ scope: MemoryScope; text: string; updated_at_ms: number }>(db, stmt(
        `SELECT m.scope, m.text, m.updated_at_ms FROM memories m WHERE ${factVisible('m')} ORDER BY m.updated_at_ms DESC, m.n DESC LIMIT 2000`, reader,
      ))
      return rows.map(r => ({ scope: r.scope, text: r.text, changedAtMs: r.updated_at_ms }))
    },

    async closest(memberId, f) {
      const match = matchExpression(f.text)
      if (match === null) return []
      const rows = await all<FactRow>(db, stmt(
        `SELECT ${COLUMNS} FROM memories_fts f JOIN memories m ON m.n = f.rowid ${NAMES}
         WHERE memories_fts MATCH ? AND m.id <> ? AND m.scope = ? AND m.owner_id IS ? AND (m.status = 'active' OR (m.status = 'waiting' AND m.created_by = ?))
         ORDER BY bm25(memories_fts), m.n DESC LIMIT 3`,
        match, f.id, f.scope, f.ownerId, memberId,
      ))
      return rows.map(fact)
    },

    async save({ memberId, scope, text, chatId, nowMs, requestId, ownWords }) {
      if (scope === 'person' && memberId === SYSTEM_MEMBER_ID) return { refused: 'service_person_fact' }
      const kind = personalDataIn(text)
      // Card numbers are always refused; email, phone and address are refused for person facts and always wait for an admin on brand facts.
      if (kind && (scope === 'person' || kind === 'card')) return { refused: 'personal_data', kind }
      const mayCount = scope === 'brand' && ownWords === true && kind === null
      const ownerId = scope === 'person' ? memberId : null
      const id = newMemoryId()
      // One statement: written only for an active member, never twice (the same text, scope and owner, still active or
      // waiting: an agent's retry after a lost answer finds the first), and for a person fact only while their `m:learn`
      // isn't off. A brand fact's status is decided here too, from the writer's role and `m:ask` as they are when the
      // statement runs.
      const statusSql = scope === 'person' ? "'active'" : mayCount ? `CASE WHEN ${COUNTS_AT_ONCE} THEN 'active' ELSE 'waiting' END` : "'waiting'"
      const changed = await changes(
        `INSERT INTO memories (id, scope, owner_id, text, status, source_chat_id, created_by, created_at_ms, updated_at_ms, req_id)
         SELECT ?, ?, ?, ?, ${statusSql}, ?, ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM members WHERE id = ? AND status = 'active')
           AND NOT EXISTS (SELECT 1 FROM memories WHERE scope = ? AND owner_id IS ? AND text = ? AND status IN ('active', 'waiting'))${scope === 'person' ? ` AND NOT ${SWITCH_OFF('?', 'm:learn')}` : ''}`,
        id, scope, ownerId, text, ...(mayCount ? [memberId] : []), chatId, memberId, nowMs, nowMs, writeStamp(requestId),
        memberId, scope, ownerId, text, ...(scope === 'person' ? [memberId] : []),
      )
      if (changed > 0) return { saved: (await byId(id))! }
      // A reword or an admin's restore can leave the same text live twice (one active, one waiting). The duplicate is
      // then the active one, the oldest of those: the agent acts on this id next, and the tools see only active facts.
      const same = await first<FactRow>(db, stmt(
        `SELECT ${COLUMNS} ${FROM} WHERE m.scope = ? AND m.owner_id IS ? AND m.text = ? AND m.status IN ('active', 'waiting')
         ORDER BY m.status <> 'active', m.n LIMIT 1`, scope, ownerId, text,
      ))
      if (same) return { duplicate: fact(same) }
      // Nothing was written and nothing is a duplicate: a person fact is refused for `m:learn` while the member is
      // still active (the switch is read now, so one flipped back since still gives the member's own reason).
      return scope === 'person' && await memberActive(memberId) ? { refused: 'learning_off' } : { refused: 'no_member' }
    },

    async update({ memberId, id, text, nowMs, requestId, ownWords }) {
      const found = await changeable(memberId, id)
      if (!('fact' in found)) return found
      const current = found.fact
      if (current.scope === 'person' && memberId === SYSTEM_MEMBER_ID) return { refused: 'service_person_fact' }
      const kind = personalDataIn(text)
      if (kind && (current.scope === 'person' || kind === 'card')) return { refused: 'personal_data', kind }
      const stamp = writeStamp(requestId)
      const now = async () => (await byId(id))!
      if (current.text === text) {
        if (current.pending === null) return { unchanged: current, replaced: null }
        // Asking for the approved words again is a second proposal, and leaves nothing to propose.
        const cleared = await changes(
          `UPDATE memories SET ${NOTHING_PENDING}, rev = rev + 1, req_id = ? WHERE id = ? AND rev = ? AND status = 'active'`, stamp, id, current.rev,
        )
        return cleared > 0 ? { unchanged: await now(), replaced: current.pending } : { conflict: true }
      }
      if (current.scope === 'person') {
        const changed = await changes(
          `UPDATE memories SET text = ?, rev = rev + 1, updated_at_ms = ?, req_id = ?
           WHERE id = ? AND rev = ? AND status = 'active' AND scope = 'person' AND owner_id = ? AND NOT ${SWITCH_OFF('?', 'm:learn')}`,
          text, nowMs, stamp, id, current.rev, memberId, memberId,
        )
        if (changed > 0) return { updated: await now(), replaced: null }
        // A lost rev or status race is a conflict whatever the switch says; only an untouched fact refused for `m:learn` is learning_off.
        const after = await byId(id)
        const untouched = after !== null && after.rev === current.rev && after.status === 'active'
        return untouched && await learningOff(memberId) ? { refused: 'learning_off' } : { conflict: true }
      }
      const [direct, held] = await countOrWait(
        ownWords === true && kind === null ? [stmt(
          `UPDATE memories SET text = ?, status = 'active', ${NOTHING_PENDING}, rev = rev + 1, updated_at_ms = ?, req_id = ?
           WHERE id = ? AND rev = ? AND scope = 'brand' AND status = ? AND ${COUNTS_AT_ONCE}`,
          text, nowMs, stamp, id, current.rev, current.status, memberId,
        )] : [],
        current.status === 'waiting'
          ? stmt(
            `UPDATE memories SET text = ?, rev = rev + 1, updated_at_ms = ?, req_id = ?
             WHERE id = ? AND rev = ? AND scope = 'brand' AND status = 'waiting' AND created_by = ?`,
            text, nowMs, stamp, id, current.rev, memberId,
          )
          : stmt(
            `UPDATE memories SET pending_text = ?, pending_by = ?, pending_at_ms = ?, rev = rev + 1, req_id = ?
             WHERE id = ? AND rev = ? AND scope = 'brand' AND status = 'active' AND pending_text IS NOT ?`,
            text, memberId, nowMs, stamp, id, current.rev, text,
          ),
      )
      if (direct || (held && current.status === 'waiting')) return { updated: await now(), replaced: current.pending }
      if (held) return { proposed: await now(), replaced: current.pending }
      return againProposed(current, text)
    },

    async forget({ memberId, id, nowMs, requestId, ownWords }) {
      const found = await changeable(memberId, id)
      if (!('fact' in found)) return found
      const current = found.fact
      const stamp = writeStamp(requestId)
      const now = async () => (await byId(id))!
      if (current.scope === 'person') {
        const changed = await changes(
          `UPDATE memories SET status = 'forgotten', rev = rev + 1, updated_at_ms = ?, req_id = ?
           WHERE id = ? AND rev = ? AND scope = 'person' AND owner_id = ? AND status = 'active'`,
          nowMs, stamp, id, current.rev, memberId,
        )
        return changed > 0 ? { forgotten: await now() } : { conflict: true }
      }
      if (current.status === 'waiting') {
        const changed = await changes(
          `UPDATE memories SET status = 'forgotten', rev = rev + 1, updated_at_ms = ?, req_id = ?
           WHERE id = ? AND rev = ? AND scope = 'brand' AND status = 'waiting' AND created_by = ?`,
          nowMs, stamp, id, current.rev, memberId,
        )
        return changed > 0 ? { withdrawn: await now() } : { conflict: true }
      }
      const [direct, held] = await countOrWait(
        ownWords === true ? [
          stmt(
            `UPDATE memories SET status = 'forgotten', ${NOTHING_PENDING}, rev = rev + 1, updated_at_ms = ?, req_id = ?
             WHERE id = ? AND rev = ? AND scope = 'brand' AND status = 'active' AND ${COUNTS_AT_ONCE}`,
            nowMs, stamp, id, current.rev, memberId,
          ),
          auditInsert({
            atMs: nowMs, actorId: memberId, args: { action: 'memory.forgotten', memoryId: id }, target: { kind: 'memory', id }, requestId,
          }, { table: 'memories', where: 'id = ?', params: [id], stamp }),
        ] : [],
        stmt(
          `UPDATE memories SET pending_text = NULL, pending_by = ?, pending_at_ms = ?, rev = rev + 1, req_id = ?
           WHERE id = ? AND rev = ? AND scope = 'brand' AND status = 'active' AND (pending_at_ms IS NULL OR pending_text IS NOT NULL)`,
          memberId, nowMs, stamp, id, current.rev,
        ),
      )
      if (direct) return { retired: await now() }
      if (held) return { proposed: await now(), replaced: current.pending }
      return againProposed(current, null)
    },

    async page(memberId) {
      const rows = await all<FactRow>(db, stmt(
        `SELECT ${COLUMNS} ${FROM} WHERE ${factVisible('m')} ORDER BY m.n DESC LIMIT 2000`, memberId,
      ))
      const facts = rows.map(fact)
      return { team: facts.filter(f => f.scope === 'brand').slice(0, 1000), personal: facts.filter(f => f.scope === 'person').slice(0, 1000) }
    },

    byId,

    async setPersonForgotten({ id, ownerId, forgotten, ifRev }, at) {
      const [from, to] = forgotten ? ['active', 'forgotten'] : ['forgotten', 'active']
      const changed = await changes(
        `UPDATE memories SET status = ?, rev = rev + 1, updated_at_ms = ?, req_id = ?
         WHERE id = ? AND scope = 'person' AND owner_id = ? AND rev = ? AND status = ?`,
        to, at.nowMs, writeStamp(at.requestId), id, ownerId, ifRev, from,
      )
      return settle(changed, id, 'person', ownerId)
    },

    async setBrandForgotten({ id, forgotten, ifRev }, at) {
      // Forgetting takes an active or a waiting fact (an admin declining it); undoing sends it back to waiting.
      const [fromA, fromB, to] = forgotten ? ['active', 'waiting', 'forgotten'] : ['forgotten', 'forgotten', 'waiting']
      const stamp = writeStamp(at.requestId)
      const results = await runBatch(db, [
        stmt(
          `UPDATE memories SET status = ?, ${NOTHING_PENDING}, rev = rev + 1, updated_at_ms = ?, req_id = ?
           WHERE id = ? AND scope = 'brand' AND rev = ? AND status IN (?, ?)`,
          to, at.nowMs, stamp, id, ifRev, fromA, fromB,
        ),
        auditInsert({
          atMs: at.nowMs,
          actorId: at.actorId,
          args: { action: forgotten ? 'memory.forgotten' : 'memory.restored', memoryId: id },
          target: { kind: 'memory', id },
          requestId: at.requestId,
        }, { table: 'memories', where: 'id = ?', params: [id], stamp }),
      ])
      return settle(results[0].meta.changes, id, 'brand', null)
    },

    async setBrandApproved({ id, approved, ifRev }, at) {
      const was = await byId(id)
      if (was === null || was.scope !== 'brand') return { notFound: true }
      if (was.rev !== ifRev) return { conflict: was }
      const stamp = writeStamp(at.requestId)
      const retires = approved && was.pending !== null && was.pending.text === null
      const results = await runBatch(db, [
        // `was` is the row at `ifRev`, which the statement holds it to. A rejected proposal leaves the words, and so their date.
        stmt(
          `UPDATE memories SET status = ?, text = ?, ${NOTHING_PENDING}, rev = rev + 1, updated_at_ms = ?, req_id = ?
           WHERE id = ? AND scope = 'brand' AND rev = ? AND (status = 'waiting' OR (status = 'active' AND pending_at_ms IS NOT NULL))`,
          retires || (!approved && was.status === 'waiting') ? 'forgotten' : 'active',
          approved ? was.pending?.text ?? was.text : was.text,
          !approved && was.pending !== null ? was.updatedAtMs : at.nowMs,
          stamp, id, ifRev,
        ),
        auditInsert({
          atMs: at.nowMs,
          actorId: at.actorId,
          args: retires ? { action: 'memory.forgotten', memoryId: id } : { action: approved ? 'memory.approved' : 'memory.rejected', memoryId: id, rev: ifRev },
          target: { kind: 'memory', id },
          requestId: at.requestId,
        }, { table: 'memories', where: 'id = ?', params: [id], stamp }),
      ])
      const done = await settle(results[0].meta.changes, id, 'brand', null)
      return 'ok' in done ? { ...done, was } : done
    },

    async waiting(limit) {
      if (!Number.isFinite(limit)) throw new Error(`waiting: limit is not a number: ${limit}`)
      const held = Math.min(WAITING_MAX, Math.max(1, Math.trunc(limit)))
      const rows = await all<FactRow>(db, stmt(
        `SELECT ${COLUMNS} ${FROM} WHERE ${SOMETHING_WAITS}
         ORDER BY COALESCE(m.pending_at_ms, m.created_at_ms) DESC, m.n DESC LIMIT ?`, held,
      ))
      return rows.map(fact)
    },

    async approvedTexts(addresses) {
      if (addresses.length === 0) return []
      // An approve is the only write that dates the words and its line alike; any later change of the words dates them anew.
      const rows = await all<{ text: string }>(db, stmt(
        `SELECT m.text FROM memories m WHERE m.scope = 'brand' AND m.status = 'active'
           AND EXISTS (SELECT 1 FROM json_each(?) a WHERE instr(m.text, a.value) > 0)
           AND EXISTS (SELECT 1 FROM audit_log l WHERE l.target_id = m.id AND l.action = 'memory.approved' AND l.at_ms = m.updated_at_ms)`,
        JSON.stringify(addresses),
      ))
      return rows.map(r => r.text)
    },
  }
}
