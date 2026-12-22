// The health signals over the data jobs. Each reads the request's stores (`stores.dataHealth`), and
// its detail is counts, ages and store names only.
// - `backup_fresh`: the newest complete backup (a manifest) is at most 26 hours old.
// - `retention_fresh`: every retention store has a `done` run in the deletion log within 26 hours (the handler runs
//   store by store, so each store's own newest `done` counts), with 26 hours of grace for a store whose retention work was just enabled,
//   and for a D1 store whose table a migration applied within 26 hours first made (a release that adds a store: its
//   first run is the next 03:30 UTC one).
// - `retention_overdue`: no store holds a row older than its cutoff plus two days (the daily run's slack). It reads D1
//   only, so the BrandAgent's own storage isn't in it (its job's freshness is), and a chat busy in the object is too
//   rare to exclude here: a chat with a live or waiting session has recent activity, so it isn't past its period.
//   This is the detection the R2 lifecycle proposal leaves to retention: there's no age rule on files/, sessions/ or
//   library/, so a job that stops shows here instead.
//   A shortened chats or steps period gets 26 hours for the next nightly pass and its continuations. Fixed ages and
//   freshness for stores already doing retention work still apply during that window.
// A deployment younger than 26 hours (its first migration, `d1_migrations.applied_at`) hasn't had its first nightly run
// yet: backup_fresh and retention_fresh read green then, saying so, so a fresh brand's health route isn't red until 01:30.
// `backup_failed` and `retention_failed` stay log lines too.
import { listAll } from '../../../ops/delete/r2.ts'
import { deletionLogEntrySchema } from '../../../ops/delete/log.ts'
import { pastD1 } from '../../../ops/retention/retention.ts'
import { DEFAULT_DAYS, hasRetentionWork, periodsFor, retentionGroups, retentionRules } from '../../../ops/retention/rules.ts'
import type { PeriodName, RetentionPeriods } from '../../../ops/retention/rules.ts'
import { tables } from '../../../ops/tables/index.ts'
import { brandRetentionSettings, retentionStores } from '../retention-handlers.ts'
import { backupManifestKey } from '../../db/r2-keys.ts'
import type { KeyedBucket } from '../../db/r2-keys.ts'
import { all, first, stmt } from '../../db/sql.ts'
import type { Signal, SignalResult } from './types.ts'

const HOUR = 3_600_000
const DAY = 24 * HOUR
export const FRESH_MS = 26 * HOUR
export const OVERDUE_SLACK_MS = 2 * DAY

type Bucket = Pick<KeyedBucket, 'get' | 'list'>

/** A `d1_migrations.applied_at` (UTC, `YYYY-MM-DD HH:MM:SS`) in milliseconds. */
const appliedAtMs = (at: string) => Date.parse(`${at.replace(' ', 'T')}Z`)
/** When the deployment's first migration was applied (UTC), or null when D1 doesn't say. */
export async function deployedAtMs(db: D1Database): Promise<number | null> {
  const r = await first<{ at: string | null }>(db, stmt('SELECT MIN(applied_at) AS at FROM d1_migrations'))
  const ms = r?.at ? appliedAtMs(r.at) : NaN
  return Number.isFinite(ms) ? ms : null
}
const young = (deployed: number | null, nowMs: number) => deployed !== null && nowMs - deployed < FRESH_MS

/**
 * The migrations this build ships, read by Vite at build time (server/ops/signals/core.ts reads the same files). Read
 * only when called: a script that imports this module under plain Node (the test build's seed) has no `import.meta.glob`.
 */
const migrationFiles = () => import.meta.glob<string>('../../migrations/*.sql', { query: '?raw', import: 'default', eager: true })
/**
 * Each table's first migration (its name without `.sql`): the first, in file order, to `CREATE` the table or rename one
 * to its name, comments aside. A table rebuilt later (made anew, then renamed back) keeps its first.
 */
export function firstMigrations(files: Record<string, string> = migrationFiles()): Map<string, string> {
  const firsts = new Map<string, string>()
  for (const path of Object.keys(files).sort()) {
    const name = path.slice(path.lastIndexOf('/') + 1).replace(/\.sql$/, '')
    const sql = files[path]!.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const m of sql.matchAll(/CREATE\s+(?:VIRTUAL\s+|TEMP\s+|TEMPORARY\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`[]?(\w+)|RENAME\s+TO\s+["`[]?(\w+)/gi)) {
      const table = m[1] ?? m[2]!
      if (!firsts.has(table)) firsts.set(table, name)
    }
  }
  return firsts
}
let firsts: Map<string, string> | undefined

/** The newest complete backup's age: red when there's none (after the first day), or it's older than 26 hours. */
export async function backupFresh(db: D1Database, bucket: Bucket, nowMs: number): Promise<SignalResult> {
  const ids: string[] = []
  let cursor: string | undefined
  do {
    const page = await bucket.list({ prefix: 'backups/d1/', delimiter: '/', cursor })
    for (const p of page.delimitedPrefixes) ids.push(p.slice('backups/d1/'.length, -1))
    cursor = page.truncated ? page.cursor : undefined
  } while (cursor)
  // Ids sort by time; the newest with a manifest is the newest complete backup.
  for (const id of ids.sort().reverse()) {
    const obj = await bucket.get(backupManifestKey(id))
    if (!obj) continue
    const m = JSON.parse(await obj.text()) as { takenAtMs: number; tables: { parts: unknown[] }[] }
    const age = nowMs - m.takenAtMs
    const parts = m.tables.reduce((n, t) => n + t.parts.length, 0)
    const detail = `${Math.floor(age / HOUR)}h old, ${parts} parts`
    return age <= FRESH_MS ? { ok: true, detail } : { ok: false, detail }
  }
  return young(await deployedAtMs(db), nowMs) ? { ok: true, detail: 'no backup yet (deployed under 26h ago)' } : { ok: false, detail: 'no complete backup' }
}

/** Every retention store has a `done` run within 26 hours: red names the ones that don't. */
export async function retentionFresh(db: D1Database, bucket: Bucket, nowMs: number, stores: readonly string[] = retentionStores().map(e => e.name)): Promise<SignalResult> {
  const { days, enabledAt } = await brandRetentionSettings(db)
  const periods = periodsFor(tables, days)
  const enabled = stores.filter(store => hasRetentionWork(store, periods))
  const since = `deletion-log/${String(nowMs - FRESH_MS - 1).padStart(13, '0')}.`
  // listAll only lists (ops/delete/r2.ts); the signal's bucket is the stores' read view of the same binding.
  const done = (await listAll(bucket as R2Bucket, 'deletion-log/', since)).filter(o => o.key.endsWith('-done.json'))
  const seen = new Set<string>()
  for (const o of done) {
    const body = await bucket.get(o.key)
    if (!body) continue
    const e = deletionLogEntrySchema.parse(JSON.parse(await body.text()))
    if (e.kind === 'retention') for (const c of e.cutoffs ?? []) seen.add(c.store)
  }
  const graced = (store: string) => {
    const at = enabledAt[retentionGroups[store]]
    return at !== undefined && nowMs - at < FRESH_MS && !hasRetentionWork(store, { [store]: null })
  }
  let stale = enabled.filter(s => !seen.has(s) && !graced(s))
  // A store a release just added has had no night yet: its table's first migration was applied within 26 hours.
  if (stale.length > 0) {
    firsts ??= firstMigrations()
    const applied = new Map((await all<{ name: string; applied_at: string }>(db, stmt('SELECT name, applied_at FROM d1_migrations'))).map(r => [r.name.replace(/\.sql$/, ''), appliedAtMs(r.applied_at)]))
    const isNew = (store: string) => {
      const at = applied.get(firsts!.get(store) ?? '')
      return tables.some(t => t.kind === 'd1' && t.name === store) && at !== undefined && nowMs - at < FRESH_MS
    }
    stale = stale.filter(s => !isNew(s))
  }
  if (stale.length > 0 && young(await deployedAtMs(db), nowMs)) return { ok: true, detail: 'no run yet (deployed under 26h ago)' }
  return stale.length === 0 ? { ok: true, detail: `${enabled.length} stores` } : { ok: false, detail: `no run in 26h: ${stale.join(', ')}` }
}

/** Per store, a count of rows older than its cutoff plus the slack (D1 stores only). */
function overdueChecks(nowMs: number, periods: RetentionPeriods, shortenedAt: Partial<Record<PeriodName, number>>): { store: string; sql: string; params: (number | null)[] }[] {
  const own = (store: string) => {
    const days = periods[store]
    if (days === undefined) throw new Error(`retention_overdue: no period for ${store}`)
    const shortened = shortenedAt[retentionGroups[store]]
    return days === null || (shortened !== undefined && nowMs - shortened < FRESH_MS) ? null : nowMs - days * DAY - OVERDUE_SLACK_MS
  }
  const fixed = (p: keyof typeof DEFAULT_DAYS) => nowMs - DEFAULT_DAYS[p] * DAY - OVERDUE_SLACK_MS
  const checks: ReturnType<typeof overdueChecks> = [
    { store: 'chats', sql: 'SELECT COUNT(*) AS n FROM chats WHERE last_at_ms < ? OR (deleted_at_ms IS NOT NULL AND deleted_at_ms < ?)', params: [own('chats'), fixed('trash')] },
    { store: 'tool_calls', sql: 'SELECT COUNT(*) AS n FROM tool_calls WHERE at_ms < ?', params: [own('tool_calls')] },
    // The chat trash job removes expired marks even when the file row is gone.
    { store: 'chat_files', sql: "SELECT COUNT(*) AS n FROM library_marks WHERE source = 'chat' AND deleted_at_ms < ?", params: [fixed('trash')] },
    { store: 'memories', sql: "SELECT COUNT(*) AS n FROM memories WHERE status = 'forgotten' AND updated_at_ms < ?", params: [fixed('forgottenMemory')] },
    { store: 'routine_slots', sql: 'SELECT COUNT(*) AS n FROM routine_slots s WHERE claimed_at_ms < ? AND NOT EXISTS (SELECT 1 FROM today_items t WHERE t.slot_key = s.slot_key)', params: [own('routine_slots')] },
    { store: 'today_items', sql: 'SELECT COUNT(*) AS n FROM today_items i WHERE created_at_ms < ? AND NOT EXISTS (SELECT 1 FROM today_fixes f WHERE f.item_id = i.id AND f.closed_at_ms IS NULL)', params: [own('today_items')] },
    { store: 'today_fixes', sql: 'SELECT COUNT(*) AS n FROM today_fixes f WHERE closed_at_ms < ? AND NOT EXISTS (SELECT 1 FROM chats c WHERE c.id = f.chat_id)', params: [own('today_fixes')] },
    { store: 'notices', sql: 'SELECT COUNT(*) AS n FROM notices WHERE at_ms < ?', params: [own('notices')] },
    { store: 'library_uploads', sql: "SELECT COUNT(*) AS n FROM library_uploads u WHERE (u.state = 'pending' AND u.created_at_ms < ?) OR EXISTS (SELECT 1 FROM library_marks m WHERE m.file_id = u.id AND m.source = 'upload' AND m.deleted_at_ms < ?)", params: [fixed('pendingUpload'), fixed('trash')] },
  ]
  // The plain d1 rules (Activity, Today, the egress record): what the nightly run would take at that cutoff.
  for (const [store, rule] of Object.entries(retentionRules)) {
    if (rule.kind !== 'd1') continue
    const past = pastD1(store, rule, own(store))
    checks.push({ store, sql: `SELECT COUNT(*) AS n FROM "${store}" WHERE ${past.sql}`, params: past.params })
  }
  return checks.filter(c => hasRetentionWork(c.store, periods))
}

/** No store holds a row past its cutoff plus two days: red names each store that does, with its count. */
export async function retentionOverdue(db: D1Database, nowMs: number): Promise<SignalResult> {
  const { days, shortenedAt } = await brandRetentionSettings(db)
  const periods = periodsFor(tables, days)
  const late: string[] = []
  for (const c of overdueChecks(nowMs, periods, shortenedAt)) {
    const r = await first<{ n: number }>(db, stmt(c.sql, ...c.params))
    if (!r) throw new Error(`retention_overdue: no count from ${c.store}`)
    if (r.n > 0) late.push(`${c.store} ${r.n}`)
  }
  return late.length === 0 ? { ok: true } : { ok: false, detail: `past retention: ${late.join(', ')}` }
}

/** What the stores give the signals (server/db/stores.ts `dataHealth`). */
export interface DataHealth {
  backupFresh(nowMs: number): Promise<SignalResult>
  retentionFresh(nowMs: number): Promise<SignalResult>
  retentionOverdue(nowMs: number): Promise<SignalResult>
}

export const dataHealth = ({ db, bucket }: { db: D1Database; bucket: Bucket }): DataHealth => ({
  backupFresh: nowMs => backupFresh(db, bucket, nowMs),
  retentionFresh: nowMs => retentionFresh(db, bucket, nowMs),
  retentionOverdue: nowMs => retentionOverdue(db, nowMs),
})

export function dataSignals(now: () => number = () => Date.now()): readonly Signal[] {
  return [
    { name: 'backup_fresh', check: ({ stores }) => stores.dataHealth.backupFresh(now()) },
    { name: 'retention_fresh', check: ({ stores }) => stores.dataHealth.retentionFresh(now()) },
    { name: 'retention_overdue', check: ({ stores }) => stores.dataHealth.retentionOverdue(now()) },
  ]
}
