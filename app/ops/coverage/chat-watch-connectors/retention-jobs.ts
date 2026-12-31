// Retention's custom jobs for P3 and P4's stores (P8 C1). Each job serves the store whose rule names it and may remove
// rows of other stores with it (a chat's messages, a notice's reads, an upload's object and mark). A job's plan reads,
// writes nothing, counts and fixes its units (at most `limit`: the handler's budget); its run takes only those units,
// re-checks each against the plan's cutoffs (never a new clock) and removes it, objects before rows, children before
// parents. Every round's ids or keys go in a `progress` entry. A run that left candidates says `more`.
// D1 binds at most 100 parameters per query (https://developers.cloudflare.com/d1/platform/limits/, read 2026-11-22):
// rounds stay under it, and so must `limit` (MAX_LIMIT), since a plan counts its units in one IN list.
import { SMALL_PICTURES_PREFIX } from '../../../server/db/r2-keys.ts'
import type { KeyedBucket } from '../../../server/db/r2-keys.ts'
import { all, first, runBatch, stmt } from '../../../server/db/sql.ts'
import type { SqlValue, Stmt } from '../../../server/db/sql.ts'
import { libraryStore } from '../../../server/files/store.ts'
import { RestoreRefusal } from '../../backup/errors.ts'
import { deleteKeys, listPages } from '../../delete/r2.ts'
import { DEFAULT_DAYS } from '../../retention/rules.ts'
import type { PeriodName } from '../../retention/rules.ts'
import { blockedEndedRuns, countChatRows, countRunRows, deleteChatRows, deleteRunRows, endedRuns, quietChats } from './brand-agent-storage.ts'
import { CASCADE_R2, cascadeRowStatements, chatsIn, countCascade, deleteCascadeObjects } from './chat-cascade.ts'

const DAY_MS = 86_400_000
/** The most units one plan may fix: its IN lists bind them, beside a cutoff or two. */
export const MAX_LIMIT = 90

/**
 * Which of a store's cutoffs: its own period's (`own`, logged with no tag), or a fixed one (logged as `age`). The log
 * names only registered stores (R's replay resolves each), so a second cutoff on one store is told apart by its tag.
 */
export type AgeTag = 'own' | 'trash' | 'pending' | 'forgotten'
const FIXED: Readonly<Record<Exclude<AgeTag, 'own'>, PeriodName>> = { trash: 'trash', pending: 'pendingUpload', forgotten: 'forgottenMemory' }
/** One logged cutoff: `age` absent for the store's own period. */
export interface LoggedCutoff { store: string; cutoffMs: number; age?: Exclude<AgeTag, 'own'> }

export interface JobContext {
  db: D1Database
  /** Keys come from rows the product wrote through r2-keys.ts (`r2_key` columns) or its prefix builders. */
  bucket: KeyedBucket
  /** The BrandAgent's storage: present only when retention runs inside the object (the handler). */
  sql?: SqlStorage
  /** The plan's clock; null for a replay, which takes every cutoff from the log. */
  atMs: number | null
  /** The store's own cutoff from its period (`periods`), when it has one. */
  cutoffMs: number | null
  /** Cutoffs fixed already (a plan's, for its run; the log's, for a replay), by tag: they win over the clock. */
  cutoffs?: Partial<Record<AgeTag, number>>
  /** At most this many units (chats, files, rows...) per run. */
  limit: number
  /** Replay mode: refuses busy BrandAgent units and pages past skipped ones instead of silently dropping them. */
  replay?: boolean
  /** Exclusive id cursor used by `replay` when paging past busy units. */
  after?: string
}

export interface JobPlan {
  counts: Record<string, number>
  /** The units the run removes (ids), fixed at plan time. */
  units: readonly string[]
  cutoffs: LoggedCutoff[]
  more: boolean
  /** Units skipped because DO state blocked them (set in `replay` mode). */
  blocked?: readonly string[]
  /** Cursor for the next `replay` page when paging past blocked units. */
  nextAfter?: string
}

/** One round's ids or keys per store, for the log's `progress` entries. */
type RoundEntries = { store: string; ids?: string[]; keys?: string[]; count: number }[]

export interface RetentionJob {
  plan(ctx: JobContext): Promise<JobPlan>
  run(ctx: JobContext, plan: JobPlan, round: (entries: RoundEntries) => Promise<void>): Promise<Record<string, number>>
}

/** A fixed period's cutoff from the plan's clock. */
export const fixedCutoff = (atMs: number, period: PeriodName) => atMs - DEFAULT_DAYS[period] * DAY_MS
/** A store's cutoff for `tag`: one fixed already, else its period's (`own`) or the fixed period's from the plan's clock. */
function cut(ctx: JobContext, store: string, tag: AgeTag): number {
  const fixed = ctx.cutoffs?.[tag]
  if (fixed !== undefined) return fixed
  if (tag === 'own') {
    if (ctx.cutoffMs === null) {
      const msg = `retention: ${store}'s job needs its period`
      if (ctx.atMs === null) throw new RestoreRefusal('deletion_log_invalid', msg)
      throw new Error(msg)
    }
    return ctx.cutoffMs
  }
  if (ctx.atMs === null) throw new RestoreRefusal('deletion_log_invalid', `retention: replaying ${store} needs its ${tag} cutoff`)
  return fixedCutoff(ctx.atMs, FIXED[tag])
}
const own = (ctx: JobContext, store: string) => cut(ctx, store, 'own')
const logged = (store: string, tag: AgeTag, cutoffMs: number): LoggedCutoff => (tag === 'own' ? { store, cutoffMs } : { store, cutoffMs, age: tag })
const marks = (n: number) => Array.from({ length: n }, () => '?').join(', ') || 'NULL'
const add = (into: Record<string, number>, from: Record<string, number>) => { for (const [k, v] of Object.entries(from)) into[k] = (into[k] ?? 0) + v }
async function ids(db: D1Database, sql: string, params: SqlValue[], limit: number): Promise<{ units: string[]; more: boolean }> {
  const rows = await all<{ id: string }>(db, stmt(`${sql} LIMIT ?`, ...params, limit + 1))
  return { units: rows.slice(0, limit).map(r => String(r.id)), more: rows.length > limit }
}
async function count(db: D1Database, s: Stmt): Promise<number> {
  const r = await first<{ n: number }>(db, s)
  if (!r) throw new Error('retention: no count')
  return r.n
}
/** Runs the statements in one batch; each returns a row per row it deleted (D1's `meta.changes` counts trigger writes too). */
async function deleted(db: D1Database, batch: { store: string; stmt: Stmt }[]): Promise<Record<string, number>> {
  const results = await runBatch(db, batch.map(b => ({ ...b.stmt, sql: `${b.stmt.sql} RETURNING 1 AS gone` })))
  const out: Record<string, number> = {}
  batch.forEach((b, i) => add(out, { [b.store]: results[i].results.length }))
  return out
}
const chunks = <T>(xs: readonly T[], n: number): T[][] => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n))

// ---------- the chat cascade: chats past retention, with everything that goes with them ----------

const CHATS_ROUND = 10

/** A chat whose last activity is past the chats period, or whose trash time is past the trash period. */
function pastChats(ctx: JobContext) {
  // A trash-only plan (including replay) has no own cutoff. Comparing with SQL NULL leaves only the trash predicate.
  const chatsCut = ctx.cutoffs?.own ?? ctx.cutoffMs
  const trashCut = cut(ctx, 'chats', 'trash')
  return { where: 'c.last_at_ms < ? OR (c.deleted_at_ms IS NOT NULL AND c.deleted_at_ms < ?)', params: [chatsCut, trashCut] as SqlValue[], chatsCut, trashCut }
}

export const chatCascade: RetentionJob = {
  async plan(ctx) {
    const past = pastChats(ctx)
    const afterSql = ctx.after === undefined ? '' : ' AND c.id > ?'
    const afterParams = ctx.after === undefined ? [] : [ctx.after]
    const found = await ids(ctx.db, `SELECT c.id AS id FROM chats c WHERE (${past.where})${afterSql} ORDER BY c.id`, [...past.params, ...afterParams], ctx.limit)
    // A chat whose BrandAgent rows are busy waits for a later run (with the object's storage; without it, no rows of the
    // object are touched, and the in-object run takes them).
    const units = ctx.sql ? quietChats(ctx.sql, found.units) : found.units
    const counts: Record<string, number> = await countCascade(ctx.db, ctx.bucket, chatsIn(units), units)
    if (ctx.sql) counts.BrandAgent = Object.values(countChatRows(ctx.sql, units)).reduce((a, b) => a + b, 0)
    // A busy chat is skipped, not waited on: `more` only when this run made progress, so a chat that stays busy can't
    // keep the handler coming back every minute. In replay mode, report blocked units and keep paging past them.
    const cutoffs = past.chatsCut === null ? [] : [logged('chats', 'own', past.chatsCut)]
    cutoffs.push(logged('chats', 'trash', past.trashCut))
    if (ctx.replay) {
      const unitSet = new Set(units)
      const blocked = found.units.filter(id => !unitSet.has(id))
      return {
        counts, units, cutoffs, more: found.more,
        ...(blocked.length > 0 ? { blocked } : {}),
        ...(found.units.length > 0 ? { nextAfter: found.units[found.units.length - 1] } : {}),
      }
    }
    return { counts, units, cutoffs, more: found.more && units.length > 0 }
  },
  async run(ctx, plan, round) {
    const past = pastChats(ctx)
    const removed: Record<string, number> = {}
    for (const batchIds of chunks(plan.units, CHATS_ROUND)) {
      // Still past retention (a chat with new activity since the plan stays).
      const still = (await all<{ id: string }>(ctx.db, stmt(`SELECT c.id AS id FROM chats c WHERE c.id IN (${marks(batchIds.length)}) AND (${past.where})`, ...batchIds, ...past.params))).map(r => r.id)
      const quiet = ctx.sql ? quietChats(ctx.sql, still) : still
      if (ctx.replay && quiet.length < still.length) {
        const quietSet = new Set(quiet)
        const busy = still.find(id => !quietSet.has(id))
        throw new RestoreRefusal('replay_stopped', `chats: busy (${busy})`)
      }
      if (quiet.length === 0) continue
      const objects = await deleteCascadeObjects(ctx.bucket, quiet)
      const rows = await deleted(ctx.db, cascadeRowStatements(chatsIn(quiet)))
      const entries: RoundEntries = [{ store: 'chats', ids: quiet, count: rows.chats ?? 0 }]
      for (const p of CASCADE_R2) entries.push({ store: p, keys: objects[p], count: objects[p].length })
      for (const [store, n] of Object.entries(rows)) if (store !== 'chats') entries.push({ store, count: n })
      add(removed, rows)
      for (const p of CASCADE_R2) add(removed, { [p]: objects[p].length })
      if (ctx.sql) {
        const agent = Object.values(deleteChatRows(ctx.sql, quiet)).reduce((a, b) => a + b, 0)
        add(removed, { BrandAgent: agent })
        entries.push({ store: 'BrandAgent', ids: quiet, count: agent })
      }
      await round(entries)
    }
    return removed
  },
}
// ---------- tool calls by their own age (composite key) ----------

const ROWS_ROUND = 90
/** Two parameters per tool call (its composite key), beside the cutoff. */
const CALLS_ROUND = 45

export const toolCallsSteps: RetentionJob = {
  async plan(ctx) {
    const c = own(ctx, 'tool_calls')
    const found = await ids(ctx.db, "SELECT turn_id || ':' || n AS id FROM tool_calls WHERE at_ms < ? ORDER BY turn_id, n", [c], ctx.limit)
    return { counts: { tool_calls: found.units.length }, units: found.units, cutoffs: [logged('tool_calls', 'own', c)], more: found.more }
  },
  async run(ctx, plan, round) {
    const c = own(ctx, 'tool_calls')
    let n = 0
    for (const part of chunks(plan.units, CALLS_ROUND)) {
      const keys = part.map(u => { const i = u.lastIndexOf(':'); return [u.slice(0, i), Number(u.slice(i + 1))] as [string, number] })
      const gone = await deleted(ctx.db, [{ store: 'tool_calls', stmt: stmt(`DELETE FROM tool_calls WHERE at_ms < ? AND (turn_id, n) IN (VALUES ${keys.map(() => '(?, ?)').join(', ')})`, c, ...keys.flat()) }])
      n += gone.tool_calls ?? 0
      await round([{ store: 'tool_calls', ids: part, count: gone.tool_calls ?? 0 }])
    }
    return { tool_calls: n }
  },
}

// ---------- expired chat trash, including marks whose file row is gone ----------

const FILES_ROUND = 50
// The `+` keeps `library_marks_deleted` (0951) out of these reads and the delete below: off it, a round of 50 ids walks
// every expired mark instead of looking its own up by key (https://www.sqlite.org/optoverview.html, "disqualifying WHERE
// clause terms using unary +").
const CHAT_TRASH = "FROM library_marks m LEFT JOIN chat_files f ON f.id = m.file_id WHERE +m.source = 'chat' AND m.deleted_at_ms < ?"
type ChatTrashRow = { id: string; r2_key: string | null; preview_key: string | null }

export const chatFilesTrash: RetentionJob = {
  async plan(ctx) {
    const c = cut(ctx, 'chat_files', 'trash')
    const rows = await all<ChatTrashRow>(ctx.db, stmt(`SELECT m.file_id AS id, f.r2_key, f.preview_key ${CHAT_TRASH} ORDER BY m.file_id LIMIT ?`, c, ctx.limit + 1))
    const selected = rows.slice(0, ctx.limit)
    const files = selected.filter(row => row.r2_key !== null).length
    // A deck's PDF preview (0906) is an object of its own beside the deck's.
    const objects = files + selected.filter(row => row.preview_key !== null).length
    return { counts: { chat_files: files, library_marks: selected.length, 'files/': objects }, units: selected.map(row => row.id), cutoffs: [logged('chat_files', 'trash', c)], more: rows.length > ctx.limit }
  },
  async run(ctx, plan, round) {
    const c = cut(ctx, 'chat_files', 'trash')
    const removed: Record<string, number> = {}
    for (const part of chunks(plan.units, FILES_ROUND)) {
      const trash = await all<ChatTrashRow>(ctx.db, stmt(`SELECT m.file_id AS id, f.r2_key, f.preview_key ${CHAT_TRASH} AND m.file_id IN (${marks(part.length)})`, c, ...part))
      if (trash.length === 0) continue
      const files = trash.filter(row => row.r2_key !== null)
      const keys = trash.flatMap(row => [row.r2_key, row.preview_key]).filter(key => key !== null)
      await deleteKeys(ctx.bucket, keys)
      const fileIds = files.map(f => f.id)
      const markIds = trash.map(row => row.id)
      const rows = await deleted(ctx.db, [
        { store: 'chat_files', stmt: stmt(`DELETE FROM chat_files WHERE id IN (${marks(fileIds.length)})`, ...fileIds) },
        { store: 'library_marks', stmt: stmt(`DELETE FROM library_marks WHERE +source = 'chat' AND deleted_at_ms < ? AND file_id IN (${marks(markIds.length)})
          AND NOT EXISTS (SELECT 1 FROM chat_files WHERE id = library_marks.file_id)`, c, ...markIds) },
      ])
      add(removed, { ...rows, 'files/': keys.length })
      await round([{ store: 'chat_files', ids: fileIds, count: rows.chat_files ?? 0 }, { store: 'library_marks', ids: markIds, count: rows.library_marks ?? 0 }, { store: 'files/', keys, count: keys.length }])
    }
    return removed
  },
}

// ---------- the BrandAgent's ended runs, by ended_at_ms ----------

const RUNS_ROUND = 25

export const brandAgentSteps: RetentionJob = {
  async plan(ctx) {
    if (!ctx.sql) {
      const msg = "retention: the BrandAgent's job runs only inside the object (TaskContext.sql)"
      if (ctx.replay) throw new RestoreRefusal('replay_custom_unrun', msg)
      throw new Error(msg)
    }
    const c = own(ctx, 'BrandAgent')
    const found = endedRuns(ctx.sql, c, ctx.limit)
    const counts = countRunRows(ctx.sql, found.runIds)
    const blocked = ctx.replay && ctx.after === undefined ? blockedEndedRuns(ctx.sql, c) : undefined
    return {
      counts: { BrandAgent: Object.values(counts).reduce((a, b) => a + b, 0) },
      units: found.runIds,
      cutoffs: [logged('BrandAgent', 'own', c)],
      more: found.more,
      ...(blocked?.length ? { blocked } : {}),
    }
  },
  async run(ctx, plan, round) {
    if (!ctx.sql) {
      const msg = "retention: the BrandAgent's job runs only inside the object (TaskContext.sql)"
      if (ctx.replay) throw new RestoreRefusal('replay_custom_unrun', msg)
      throw new Error(msg)
    }
    const c = own(ctx, 'BrandAgent')
    let n = 0
    for (const part of chunks(plan.units, RUNS_ROUND)) {
      // Still ended, still past the cutoff, still safe (re-read: a run is never revived, but a turn's hold may be).
      const safe = new Set(endedRuns(ctx.sql, c, Number.MAX_SAFE_INTEGER).runIds)
      const runs = part.filter(r => safe.has(r))
      if (ctx.replay && runs.length < part.length) {
        const unsafe = part.find(r => !safe.has(r))
        throw new RestoreRefusal('replay_stopped', `BrandAgent: unsafe (${unsafe})`)
      }
      const gone = Object.values(deleteRunRows(ctx.sql, runs)).reduce((a, b) => a + b, 0)
      n += gone
      await round([{ store: 'BrandAgent', ids: runs, count: gone }])
    }
    return { BrandAgent: n }
  },
}

// ---------- by-id deletes with a condition (routine slots, Today's items and fixes, forgotten memories) ----------

function byIds(store: string, idColumn: string, condition: (ctx: JobContext) => { where: string; params: SqlValue[]; cutoffs: JobPlan['cutoffs'] }): RetentionJob {
  return {
    async plan(ctx) {
      const c = condition(ctx)
      const found = await ids(ctx.db, `SELECT ${idColumn} AS id FROM ${store} WHERE ${c.where} ORDER BY ${idColumn}`, c.params, ctx.limit)
      return { counts: { [store]: found.units.length }, units: found.units, cutoffs: c.cutoffs, more: found.more }
    },
    async run(ctx, plan, round) {
      const c = condition(ctx)
      let n = 0
      for (const part of chunks(plan.units, ROWS_ROUND)) {
        const gone = await deleted(ctx.db, [{ store, stmt: stmt(`DELETE FROM ${store} WHERE ${idColumn} IN (${marks(part.length)}) AND (${c.where})`, ...part, ...c.params) }])
        n += gone[store] ?? 0
        await round([{ store, ids: part, count: gone[store] ?? 0 }])
      }
      return { [store]: n }
    },
  }
}

/** A slot past the steps period, unless a today item still references it (0220's foreign key, no ON DELETE). */
export const routineSlots = byIds('routine_slots', 'slot_key', ctx => {
  const c = own(ctx, 'routine_slots')
  return { where: 'claimed_at_ms < ? AND NOT EXISTS (SELECT 1 FROM today_items t WHERE t.slot_key = routine_slots.slot_key)', params: [c], cutoffs: [logged('routine_slots', 'own', c)] }
})

/** A Today item past the steps period, unless an open fix still names it (Today lists that card until the fix closes). */
export const todayItems = byIds('today_items', 'id', ctx => {
  const c = own(ctx, 'today_items')
  return { where: 'created_at_ms < ? AND NOT EXISTS (SELECT 1 FROM today_fixes f WHERE f.item_id = today_items.id AND f.closed_at_ms IS NULL)', params: [c], cutoffs: [logged('today_items', 'own', c)] }
})

/** A closed fix past the steps period, unless its task still exists: while the row is there every change in that task waits for a card. */
export const todayFixes = byIds('today_fixes', 'id', ctx => {
  const c = own(ctx, 'today_fixes')
  return { where: 'closed_at_ms < ? AND NOT EXISTS (SELECT 1 FROM chats c WHERE c.id = today_fixes.chat_id)', params: [c], cutoffs: [logged('today_fixes', 'own', c)] }
})

/** A forgotten fact 30 days after its last update; active and waiting facts never (config). */
export const forgottenMemories = byIds('memories', 'n', ctx => {
  const c = cut(ctx, 'memories', 'forgotten')
  return { where: "status = 'forgotten' AND updated_at_ms < ?", params: [c], cutoffs: [logged('memories', 'forgotten', c)] }
})

// ---------- notices, after their reads ----------

const NOTICES_ROUND = 90

export const noticesSteps: RetentionJob = {
  async plan(ctx) {
    const c = own(ctx, 'notices')
    const found = await ids(ctx.db, 'SELECT id FROM notices WHERE at_ms < ? ORDER BY id', [c], ctx.limit)
    const reads = found.units.length === 0 ? 0 : await count(ctx.db, stmt(`SELECT COUNT(*) AS n FROM notice_reads WHERE notice_id IN (${marks(found.units.length)})`, ...found.units))
    return { counts: { notices: found.units.length, notice_reads: reads }, units: found.units, cutoffs: [logged('notices', 'own', c)], more: found.more }
  },
  async run(ctx, plan, round) {
    const c = own(ctx, 'notices')
    const removed: Record<string, number> = {}
    for (const part of chunks(plan.units, NOTICES_ROUND)) {
      const old = `SELECT id FROM notices WHERE at_ms < ? AND id IN (${marks(part.length)})`
      const rows = await deleted(ctx.db, [
        // Reads first: notice_reads references notices.
        { store: 'notice_reads', stmt: stmt(`DELETE FROM notice_reads WHERE notice_id IN (${old})`, c, ...part) },
        { store: 'notices', stmt: stmt(`DELETE FROM notices WHERE id IN (${old})`, c, ...part) },
      ])
      add(removed, rows)
      await round([{ store: 'notices', ids: part, count: rows.notices ?? 0 }, { store: 'notice_reads', count: rows.notice_reads ?? 0 }])
    }
    return removed
  },
}

// ---------- the Library: pending uploads after a day, the trash after 30 days ----------

function libraryCondition(ctx: JobContext) {
  const pendingCut = cut(ctx, 'library_uploads', 'pending')
  const trashCut = cut(ctx, 'library_uploads', 'trash')
  return {
    where: "(u.state = 'pending' AND u.created_at_ms < ?) OR EXISTS (SELECT 1 FROM library_marks m WHERE m.file_id = u.id AND m.source = 'upload' AND m.deleted_at_ms < ?)",
    params: [pendingCut, trashCut] as SqlValue[],
    cutoffs: [logged('library_uploads', 'pending', pendingCut), logged('library_uploads', 'trash', trashCut)],
  }
}

/**
 * The small copies whose file isn't live (replaced, deleted or gone), at most `limit`. A copy normally goes with its file;
 * this takes the rest: a replaced picture's, and one written as its file was going.
 */
async function strayCopies(ctx: JobContext, limit: number): Promise<{ keys: string[]; more: boolean }> {
  const files = libraryStore({ db: ctx.db, bucket: ctx.bucket })
  const keys: string[] = []
  for await (const page of listPages(ctx.bucket, SMALL_PICTURES_PREFIX)) {
    const idOf = (key: string) => key.slice(key.lastIndexOf('/') + 1)
    const found = await files.byIds(page.map(o => idOf(o.key)))
    keys.push(...page.map(o => o.key).filter(k => found.get(idOf(k))?.deleted_at_ms !== null))
    if (keys.length > limit) break
  }
  return { keys: keys.slice(0, limit), more: keys.length > limit }
}

/** Its units are upload ids and, in the room they leave, stray small copies' keys. */
export const library: RetentionJob = {
  async plan(ctx) {
    const c = libraryCondition(ctx)
    const found = await ids(ctx.db, `SELECT u.id AS id FROM library_uploads u WHERE ${c.where} ORDER BY u.id`, c.params, ctx.limit)
    const marked = found.units.length === 0 ? 0 : await count(ctx.db, stmt(`SELECT COUNT(*) AS n FROM library_marks WHERE source = 'upload' AND file_id IN (${marks(found.units.length)})`, ...found.units))
    // Never in a replay: its database is older than the bucket, so a picture added since would look stray. The next nightly
    // run takes the real ones.
    const stray = ctx.replay ? { keys: [], more: found.more } : found.more ? { keys: [], more: true } : await strayCopies(ctx, ctx.limit - found.units.length)
    return { counts: { library_uploads: found.units.length, library_marks: marked, 'library/': found.units.length, 'small/': stray.keys.length }, units: [...found.units, ...stray.keys], cutoffs: c.cutoffs, more: found.more || stray.more }
  },
  async run(ctx, plan, round) {
    const c = libraryCondition(ctx)
    const removed: Record<string, number> = {}
    const stray = plan.units.filter(u => u.startsWith(SMALL_PICTURES_PREFIX))
    if (stray.length > 0) {
      await deleteKeys(ctx.bucket, stray)
      add(removed, { 'small/': stray.length })
      await round([{ store: 'small/', keys: stray, count: stray.length }])
    }
    for (const part of chunks(plan.units.filter(u => !u.startsWith(SMALL_PICTURES_PREFIX)), FILES_ROUND)) {
      const ups = await all<{ id: string; r2_key: string }>(ctx.db, stmt(`SELECT u.id, u.r2_key FROM library_uploads u WHERE u.id IN (${marks(part.length)}) AND (${c.where})`, ...part, ...c.params))
      if (ups.length === 0) continue
      const keys = ups.map(u => u.r2_key)
      // The object before the row.
      await deleteKeys(ctx.bucket, keys)
      const upIds = ups.map(u => u.id)
      const rows = await deleted(ctx.db, [
        { store: 'library_marks', stmt: stmt(`DELETE FROM library_marks WHERE source = 'upload' AND file_id IN (${marks(upIds.length)})`, ...upIds) },
        { store: 'library_uploads', stmt: stmt(`DELETE FROM library_uploads WHERE id IN (${marks(upIds.length)})`, ...upIds) },
      ])
      add(removed, { ...rows, 'library/': keys.length })
      await round([{ store: 'library_uploads', ids: upIds, count: rows.library_uploads ?? 0 }, { store: 'library_marks', ids: upIds, count: rows.library_marks ?? 0 }, { store: 'library/', keys, count: keys.length }])
    }
    return removed
  },
}

/** The job that serves each custom rule's store. */
export const RETENTION_JOBS: Readonly<Record<string, RetentionJob>> = {
  chats: chatCascade,
  tool_calls: toolCallsSteps,
  chat_files: chatFilesTrash,
  BrandAgent: brandAgentSteps,
  memories: forgottenMemories,
  routine_slots: routineSlots,
  today_items: todayItems,
  today_fixes: todayFixes,
  notices: noticesSteps,
  library_uploads: library,
}

/** The custom stores another store's job removes, by that store: they have no job of their own. */
export const SERVED_BY: Readonly<Record<string, string>> = {
  chat_messages: 'chats',
  'sessions/': 'chats',
  'files/': 'chats',
  slack_threads: 'chats',
  slack_posts: 'chats',
  notice_reads: 'notices',
  library_marks: 'library_uploads',
  'library/': 'library_uploads',
  'small/': 'library_uploads',
}
