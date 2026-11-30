// Stage 1 M5-D (N62, N66): findings, the poll's result as the server keeps it, and what Today shows of them.
//
// One finding per issue. `dedupe_key` is the SHA-256 of `<check_id>|<entity_key>`, from the server's rows, never model text. The
// fingerprint is the SHA-256 of the canonical JSON of the rule's field and the `watch` fields only, so a drift in any other
// field changes nothing. A finding updates in place (one upsert by `dedupe_key`): the same fingerprint moves only `last_seen_ms`
// (N66), a new one bumps `rev` and moves the old fields to `prev_fields_json`. An open finding whose entity is missing from a
// `complete` poll resolves; an `incomplete` or `failed` poll resolves nothing; a later pass that sees it again opens it with
// `episode + 1`. A ping and a run happen once per episode (`pinged_episode`, `run_episode`: E1 and E2 own them).
//
// IDS. A finding's row id is `fd_` + the first 22 characters of the base64url SHA-256 of `finding-id|<dedupe_key>`: a pure
// function of the key, so the id is the same on every insert (two racing polls, a row retention removed and a later poll made
// again) and never random. Today shows a finding under its own id, `p_` + the first 22 characters of the base64url SHA-256 of
// `finding|<dedupe_key>|<episode>` (domain-separated from the morning check's items), so Snooze and Dismiss (route 58) hide one
// episode and a new episode shows again.
//
// WHAT A TEAM SURFACE SHOWS (N62, N64): the accepted check's name, the entity, and the stored field values, as plain text with
// the source tool marked. No triage text, no raw evidence, no link, and no field the check doesn't watch: only the rule's field
// and the `watch` fields are ever kept. A tool's string value is shown with control and direction characters removed and cut at
// DISPLAY_MAX, so a planted line can't reshape a card.
//
// The poll's write is `planPoll` (read only: which candidates are new, changed, reopened or unchanged, so E1 calls triage for
// the first three only) then `pollStatements` (pure) then one batch: `applyPoll` does the three, and E1 may add its own
// statements (the check's `last_poll_ms`, `next_due_ms` and `last_status`) to the same batch so a failure between them leaves
// neither.
import { FindingFieldsSchema, FindingFieldValueSchema, FINDING_FIELDS_MAX } from '../../shared/contract/findings.ts'
import type { FindingStatus, FindingVerdict } from '../../shared/contract/findings.ts'
import type { Problem } from '../../shared/contract/problem.ts'
import { PROACTIVE_QUOTAS } from '../../shared/contract/proactive.ts'
import type { TodayCardMeta, TodayCoverageLine } from '../../shared/contract/today.ts'
import { WatchRuleSchema, WatchToolSchema, WATCH_LIMITS } from '../../shared/contract/watchlist.ts'
import { all, runBatch, stmt } from '../db/sql.ts'
import { DONE_TEXT } from '../today/problem.ts'
import type { Stmt } from '../db/sql.ts'
import { z } from 'zod'

type FieldValue = z.infer<typeof FindingFieldValueSchema>
export type Fields = Record<string, FieldValue>

/** The stored fields' size cap: the table's CHECK (`0840_proactive.sql`) and N62's 2 KB. */
export const FIELDS_MAX_BYTES = 2048
/** The most a tool's string value shows on a card. The entity is shown whole up to 200 characters, as given. */
export const DISPLAY_MAX = 80
/** Open findings Today counts and shows (N59): past it the cap line shows, and a new finding is not made. */
export const OPEN_FINDINGS_MAX = PROACTIVE_QUOTAS.openFindings

// ---------- ids, keys and the fingerprint ----------

const b64url = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
const digest = async (text: string): Promise<Uint8Array> => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
const hex = async (text: string): Promise<string> => [...await digest(text)].map(b => b.toString(16).padStart(2, '0')).join('')
const short = async (text: string): Promise<string> => b64url(await digest(text)).slice(0, 22)

/** `dedupe_key`: SHA-256 hex of `<check_id>|<entity_key>`. The entity is as the item gave it: never lower-cased or cut. */
export const dedupeKeyOf = (checkId: string, entityKey: string): Promise<string> => hex(`${checkId}|${entityKey}`)
/** The row id: `fd_` + 22 characters, a function of the dedupe key. */
export const findingRowId = async (dedupeKey: string): Promise<string> => `fd_${await short(`finding-id|${dedupeKey}`)}`
/** The id Today shows for one episode of a finding: the same shape as every Today item, a different hash domain. */
export const findingItemId = async (dedupeKey: string, episode: number): Promise<string> => `p_${await short(`finding|${dedupeKey}|${episode}`)}`

/** The canonical JSON of fields: keys sorted, so the order a script returned them in never matters. */
export const canonicalFields = (fields: Fields): string => JSON.stringify(Object.fromEntries(Object.keys(fields).sort().map(k => [k, fields[k]])))
/** N62's fingerprint: SHA-256 hex of the canonical JSON of the rule's field and the `watch` fields only. */
export const fingerprintOf = (fields: Fields): Promise<string> => hex(canonicalFields(fields))

// ---------- the poll's candidates ----------

/** What a finding needs to know of its check (N56's row): never the script. */
export interface FindingCheck {
  id: string
  urgent: boolean
  /** The rule's field (`rule_json.field`). */
  ruleField: string
  /** The `watch` fields (`watch_json`). */
  watch: readonly string[]
}

/** One item that passed the rule. `entity` is the item's entity string as given (N60); `item` is the script's item, of which only the watched fields are read. */
export interface Candidate {
  entity: string
  item: Readonly<Record<string, unknown>>
}

export type CandidateKind = 'new' | 'changed' | 'reopened' | 'unchanged'
/** What triage may answer for a candidate that needs a verdict; `nothing` writes no finding (N61). */
export type Verdict = FindingVerdict | 'nothing'

export interface Prepared {
  entity: string
  dedupeKey: string
  fields: Fields
  fieldsJson: string
  fingerprint: string
  kind: CandidateKind
}

interface Existing {
  dedupe_key: string
  entity_key: string
  state: 'open' | 'resolved'
  fingerprint: string
}

export interface Plan {
  check: FindingCheck
  /** Whether this poll may resolve: the poll said `complete` and every candidate was usable. */
  complete: boolean
  /** Candidates dropped (a bad entity, a value that isn't a short scalar, fields over 2 KB, a repeated entity): the poll is `incomplete`, as N60 says. */
  dropped: number
  candidates: Prepared[]
  /** Open findings of this check whose entity the poll did not see, to resolve. Empty unless `complete`. */
  resolve: string[]
}

const watched = (check: FindingCheck): string[] => [...new Set([check.ruleField, ...check.watch])]
const IN = 90

const chunks = <T>(list: readonly T[], size: number): T[][] => {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}

/** The watched fields of one item, or null when a value isn't a short scalar or the fields don't fit. */
function pick(check: FindingCheck, item: Readonly<Record<string, unknown>>): { fields: Fields; json: string } | null {
  const names = watched(check)
  if (names.length > FINDING_FIELDS_MAX) return null
  // No prototype: a watched field named `__proto__` is a field like any other.
  const fields: Fields = Object.create(null) as Fields
  for (const name of names) {
    const v = Object.hasOwn(item, name) ? item[name] : null
    const checked = FindingFieldValueSchema.safeParse(v === undefined ? null : v)
    if (!checked.success) return null
    fields[name] = checked.data
  }
  const json = canonicalFields(fields)
  return new TextEncoder().encode(json).length <= FIELDS_MAX_BYTES ? { fields, json } : null
}

/**
 * Reads what the poll's candidates mean for the findings, and writes nothing. E1 calls triage for the candidates whose kind
 * isn't `unchanged` (N66: no model call on an unchanged poll), then `pollStatements`.
 */
export async function planPoll(db: D1Database, check: FindingCheck, candidates: readonly Candidate[], complete: boolean): Promise<Plan> {
  let dropped = 0
  const seen = new Set<string>()
  const usable: Omit<Prepared, 'kind'>[] = []
  for (const c of candidates) {
    const picked = typeof c.entity === 'string' && c.entity.length >= 1 && c.entity.length <= WATCH_LIMITS.entityMax && !seen.has(c.entity) ? pick(check, c.item) : null
    if (picked === null) { dropped++; continue }
    seen.add(c.entity)
    usable.push({ entity: c.entity, dedupeKey: await dedupeKeyOf(check.id, c.entity), fields: picked.fields, fieldsJson: picked.json, fingerprint: await fingerprintOf(picked.fields) })
  }
  const known = new Map<string, Existing>()
  for (const part of chunks(usable, IN)) {
    for (const row of await all<Existing>(db, stmt(
      `SELECT dedupe_key, entity_key, state, fingerprint FROM findings WHERE dedupe_key IN (${part.map(() => '?').join(',')})`, ...part.map(p => p.dedupeKey),
    ))) known.set(row.dedupe_key, row)
  }
  const prepared: Prepared[] = usable.map(u => {
    const have = known.get(u.dedupeKey)
    const kind: CandidateKind = have === undefined ? 'new' : have.state === 'resolved' ? 'reopened' : have.fingerprint === u.fingerprint ? 'unchanged' : 'changed'
    return { ...u, kind }
  })
  const effective = complete && dropped === 0
  const resolve: string[] = []
  if (effective) {
    const here = new Set(usable.map(u => u.dedupeKey))
    for (const row of await all<Existing>(db, stmt("SELECT dedupe_key, entity_key, state, fingerprint FROM findings WHERE check_id = ? AND state = 'open'", check.id))) {
      if (!here.has(row.dedupe_key)) resolve.push(row.dedupe_key)
    }
  }
  return { check, complete: effective, dropped, candidates: prepared, resolve }
}

/** Candidates that need a triage verdict (or `tell` for a threshold check) before `pollStatements`. */
export const needsVerdict = (plan: Plan): Prepared[] => plan.candidates.filter(c => c.kind !== 'unchanged')

/**
 * The one upsert by `dedupe_key`. The insert makes episode 1 (unless 200 findings of active checks are already open: then
 * nothing is made and the cap line shows). The conflict branch runs only for a resolved row (a new episode: `episode + 1`, the
 * card starts again with no previous values, `status` back to `none`) or an open one whose fingerprint differs (`rev` + 1, the
 * old fields kept as `prev_fields_json`); an open row with the same fingerprint is left as it is. In an UPDATE's SET every column
 * on the right is the row's old value.
 */
const upsert = (id: string, c: Prepared, check: FindingCheck, verdict: FindingVerdict, nowMs: number, openMax: number): Stmt => stmt(
  `INSERT INTO findings (id, dedupe_key, check_id, entity_key, episode, state, urgent, fields_json, prev_fields_json, fingerprint, verdict, status, pinged_episode, run_episode, first_seen_ms, last_seen_ms, last_changed_ms, rev)
   SELECT ?, ?, ?, ?, 1, 'open', ?, ?, NULL, ?, ?, 'none', 0, 0, ?, ?, ?, 1
    WHERE (SELECT count(*) FROM findings f JOIN watch_checks w ON w.id = f.check_id WHERE f.state = 'open' AND w.state = 'active') < ?
       OR EXISTS (SELECT 1 FROM findings WHERE dedupe_key = ? AND state = 'open')
   ON CONFLICT (dedupe_key) DO UPDATE SET
     episode = CASE WHEN state = 'resolved' THEN episode + 1 ELSE episode END,
     state = 'open',
     urgent = excluded.urgent,
     prev_fields_json = CASE WHEN state = 'resolved' THEN NULL ELSE fields_json END,
     fields_json = excluded.fields_json,
     fingerprint = excluded.fingerprint,
     verdict = excluded.verdict,
     status = CASE WHEN state = 'resolved' THEN 'none' ELSE status END,
     last_seen_ms = excluded.last_seen_ms,
     last_changed_ms = excluded.last_changed_ms,
     rev = rev + 1
   WHERE state = 'resolved' OR fingerprint <> excluded.fingerprint`,
  id, c.dedupeKey, check.id, c.entity, check.urgent ? 1 : 0, c.fieldsJson, c.fingerprint, verdict, nowMs, nowMs, nowMs, openMax, c.dedupeKey,
)

/** The cap a poll writes under: the quota, or a test's lower one. Never higher than the quota. */
const capOf = (testOpenMax: number | undefined): number => Math.min(testOpenMax ?? OPEN_FINDINGS_MAX, OPEN_FINDINGS_MAX)

/** Unchanged findings: `last_seen_ms` and nothing else, in as few statements as the bind limit allows (N66). Guarded by the fingerprint read. */
const touch = (unchanged: readonly Prepared[], nowMs: number): Stmt[] => chunks(unchanged, 45).map(part => stmt(
  `UPDATE findings SET last_seen_ms = ? WHERE state = 'open' AND (dedupe_key, fingerprint) IN (VALUES ${part.map(() => '(?, ?)').join(', ')})`,
  nowMs, ...part.flatMap(c => [c.dedupeKey, c.fingerprint]),
))

const resolveStmts = (check: FindingCheck, keys: readonly string[], nowMs: number): Stmt[] => chunks(keys, IN).map(part => stmt(
  `UPDATE findings SET state = 'resolved', rev = rev + 1, last_changed_ms = ? WHERE check_id = ? AND state = 'open' AND dedupe_key IN (${part.map(() => '?').join(',')})`,
  nowMs, check.id, ...part,
))

/**
 * A `nothing` verdict on an open finding whose watched fields moved: the facts Today shows are refreshed (`fields_json`, the old
 * ones kept as `prev_fields_json`, the fingerprint, `last_seen_ms`, `last_changed_ms`, `rev`) and the verdict, state, urgency
 * and status stay as they were. It never resolves, and the next identical poll is `unchanged`.
 */
const refresh = (c: Prepared, nowMs: number): Stmt => stmt(
  `UPDATE findings SET prev_fields_json = fields_json, fields_json = ?, fingerprint = ?, last_seen_ms = ?, last_changed_ms = ?, rev = rev + 1
    WHERE dedupe_key = ? AND state = 'open' AND fingerprint <> ?`,
  c.fieldsJson, c.fingerprint, nowMs, nowMs, c.dedupeKey, c.fingerprint,
)

type Tag = 'resolve' | 'new' | 'changed' | 'reopened' | 'refresh' | 'touch'
interface Tagged { stmt: Stmt; tag: Tag }

async function build(plan: Plan, verdicts: ReadonlyMap<string, Verdict>, nowMs: number, openMax: number): Promise<Tagged[]> {
  // Resolves first: a poll that swaps one finding for another stays inside the cap.
  const out: Tagged[] = resolveStmts(plan.check, plan.resolve, nowMs).map(stmt => ({ stmt, tag: 'resolve' }))
  for (const c of plan.candidates) {
    if (c.kind === 'unchanged') continue
    const verdict = verdicts.get(c.entity)
    if (verdict === undefined) throw new Error('findings: a candidate that needs a verdict has none')
    if (verdict === 'nothing') {
      // Nothing makes no finding. An open one keeps what it says, but its facts stay current.
      if (c.kind === 'changed') out.push({ stmt: refresh(c, nowMs), tag: 'refresh' })
      continue
    }
    out.push({ stmt: upsert(await findingRowId(c.dedupeKey), c, plan.check, verdict, nowMs, openMax), tag: c.kind })
  }
  out.push(...touch(plan.candidates.filter(c => c.kind === 'unchanged'), nowMs).map(stmt => ({ stmt, tag: 'touch' as const })))
  return out
}

/**
 * The statements a plan writes, in order: the resolves, the upserts, then the `last_seen_ms` touch. `verdicts` is by entity and
 * must hold one for each candidate that isn't `unchanged` (a missing one is a caller bug and throws before anything is written:
 * triage's own failures are `tell`, decided by E1). `nothing` makes no finding: for an open one whose fields moved it only
 * refreshes the facts (`refresh`), for a new or reopened candidate it writes nothing (E1 and E2 own the quiet memo that stops
 * such a candidate being triaged again each poll). An unchanged poll with nothing to resolve gives only the `last_seen_ms`
 * statement.
 */
export async function pollStatements(plan: Plan, verdicts: ReadonlyMap<string, Verdict>, nowMs: number, testOpenMax?: number): Promise<Stmt[]> {
  return (await build(plan, verdicts, nowMs, capOf(testOpenMax))).map(t => t.stmt)
}

export interface ApplyResult {
  /** Counts of what the batch did, from each statement's own `meta.changes`: a candidate the cap kept out is not counted as opened or reopened. */
  opened: number
  changed: number
  reopened: number
  unchanged: number
  /** Candidates whose verdict was `nothing` (an open one whose fields moved was refreshed). */
  nothing: number
  resolved: number
  dropped: number
  /** Whether resolving was allowed: the poll was `complete` and no candidate was dropped. */
  complete: boolean
}

/**
 * Plans and writes one poll in one batch, with `extra` (E1's check-row statements) in the same transaction. Nothing is written
 * for a poll with nothing to say beyond `extra`. `testOpenMax` lets a test lower the open-findings cap (N59) to reach it with a few findings; it can never raise it.
 */
export async function applyPoll(
  db: D1Database,
  input: { check: FindingCheck; complete: boolean; candidates: readonly Candidate[]; verdicts: ReadonlyMap<string, Verdict>; nowMs: number; testOpenMax?: number },
  extra: readonly Stmt[] = [],
): Promise<ApplyResult> {
  const plan = await planPoll(db, input.check, input.candidates, input.complete)
  const built = await build(plan, input.verdicts, input.nowMs, capOf(input.testOpenMax))
  const results = built.length + extra.length > 0 ? await runBatch(db, [...built.map(t => t.stmt), ...extra]) : []
  const sum = (tag: Tag): number => built.reduce((n, t, i) => n + (t.tag === tag ? (results[i]?.meta.changes ?? 0) : 0), 0)
  return {
    opened: sum('new'), changed: sum('changed'), reopened: sum('reopened'), unchanged: plan.candidates.filter(c => c.kind === 'unchanged').length,
    nothing: plan.candidates.filter(c => c.kind !== 'unchanged' && input.verdicts.get(c.entity) === 'nothing').length,
    resolved: sum('resolve'), dropped: plan.dropped, complete: plan.complete,
  }
}

// ---------- Today ----------

const SEV = { amber: '#b97a14', red: '#b23c22' } as const
/** Fixed words (no model words, no tool words). */
const NEXT = { tell: 'Take a look', ask: 'Needs a decision' } as const
const CONTROLS_AND_DIRECTION_MARKS = /[\p{Cc}\p{Cf}]/gu
/** The shop's read tools, as the hub names them (hub/connectors/shopify/tools; findings.test.ts pins this list to the hub's own). */
export const SHOPIFY_READ_TOOLS = ['orders_search', 'order_get', 'refunds_search', 'returns_search', 'products_search', 'inventory_levels_get'] as const
/** A tool name as a check is accepted with it: bare, or behind the `apps` server's prefix. Anchored: a tool that merely contains a word doesn't match. */
const SOURCES: readonly (readonly [RegExp, string, string])[] = [
  [new RegExp(`^(?:mcp__apps__)?(?:${SHOPIFY_READ_TOOLS.join('|')}|shopify[._].+)$`), 'Shopify', 'shopify'],
  [/^(?:mcp__apps__)?slack[._].+$/, 'Slack', 'slack'],
]

/** Text from a tool as a card shows it: controls and direction marks out, white space collapsed, cut at `max` characters. */
export function showText(v: string, max: number): string {
  const clean = v.replace(CONTROLS_AND_DIRECTION_MARKS, ' ').replace(/\s+/g, ' ').trim()
  return [...clean].length > max ? `${[...clean].slice(0, max - 1).join('')}…` : clean
}

/** A stored value as plain text: a string through `showText` at DISPLAY_MAX. */
export function showValue(v: FieldValue): string {
  if (v === null) return 'none'
  if (typeof v === 'boolean') return v ? 'yes' : 'no'
  if (typeof v === 'number') return String(v)
  return showText(v, DISPLAY_MAX)
}

/** `days_of_stock` as "Days of stock". */
export const showField = (name: string): string => {
  const words = name.replace(/_+/g, ' ').trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** The source tool a check read, from the tool names it was accepted with: the closed lists above, else a plain "Connected tool". */
export function sourceOf(tools: readonly string[]): { name: string; logo: string | null } {
  for (const [pattern, name, logo] of SOURCES) if (tools.some(t => pattern.test(t))) return { name, logo }
  return { name: 'Connected tool', logo: null }
}

/** "Days of stock: 9 to 6": the first stored field (the rule's first) whose value moved, in the server's words; null before a change. */
export function changedLine(ruleField: string, prev: Fields | null, now: Fields): string | null {
  if (prev === null) return null
  const order = [ruleField, ...Object.keys(now).sort().filter(k => k !== ruleField)]
  for (const k of order) {
    if (!Object.hasOwn(now, k)) continue
    const before = Object.hasOwn(prev, k) ? prev[k]! : null
    if (before === now[k]) continue
    const line = `${showField(k)}: ${showValue(before)} to ${showValue(now[k]!)}`
    return line.length <= 140 ? line : `${line.slice(0, 139)}…`
  }
  return null
}

interface OpenRow {
  dedupe_key: string
  entity_key: string
  episode: number
  urgent: number
  fields_json: string
  prev_fields_json: string | null
  verdict: FindingVerdict
  status: FindingStatus
  last_changed_ms: number
  name: string
  tools_json: string
  rule_json: string
}

const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })

export interface FindingCard { problem: Problem; meta: Extract<TodayCardMeta, { kind: 'finding' }> }

/**
 * Open findings of active checks, urgent first (the check's own urgency, read now, so an Admin's edit shows at once), then the
 * newest change (at most 200, N59). A row that doesn't parse throws: Today
 * never guesses. Removed and declined checks' findings are not shown (their check is no longer being watched).
 */
export async function findingCards(db: D1Database, currency: string): Promise<{ cards: FindingCard[]; open: number }> {
  const rows = await all<OpenRow>(db, stmt(
    `SELECT f.dedupe_key, f.entity_key, f.episode, c.urgent, f.fields_json, f.prev_fields_json, f.verdict, f.status, f.last_changed_ms, c.name, c.tools_json, c.rule_json
       FROM findings f JOIN watch_checks c ON c.id = f.check_id
      WHERE f.state = 'open' AND c.state = 'active'
      ORDER BY c.urgent DESC, f.last_changed_ms DESC, f.id LIMIT ?`, OPEN_FINDINGS_MAX,
  ))
  const cards = await Promise.all(rows.map(async (r): Promise<FindingCard> => {
    const fields = FindingFieldsSchema.parse(JSON.parse(r.fields_json)) as Fields
    const prev = r.prev_fields_json === null ? null : FindingFieldsSchema.parse(JSON.parse(r.prev_fields_json)) as Fields
    const ruleField = WatchRuleSchema.parse(JSON.parse(r.rule_json)).field
    const tools = z.array(WatchToolSchema).parse(JSON.parse(r.tools_json))
    const source = sourceOf(tools)
    const decision = r.verdict === 'ask' || r.status === 'needs_decision'
    const next = decision ? NEXT.ask : NEXT.tell
    const id = await findingItemId(r.dedupe_key, r.episode)
    const order = [ruleField, ...Object.keys(fields).sort().filter(k => k !== ruleField)].filter(k => Object.hasOwn(fields, k))
    const at = instant(r.last_changed_ms)
    return {
      problem: {
        id, sev: r.urgent === 1 ? SEV.red : SEV.amber, area: 'Orders', title: r.name, sub: `${showText(r.entity_key, WATCH_LIMITS.entityMax)} · ${source.name}`, logos: source.logo === null ? [] : [source.logo],
        cost: { minor: 0, currency }, costNote: '', next, doneText: DONE_TEXT,
        found: order.map(k => [showField(k), showValue(fields[k]!)] as [string, string]), sources: [],
        draft: { title: next, lines: [], cta: 'Approve' }, draftedAt: at,
      },
      meta: { kind: 'finding', updatedAt: at, changed: changedLine(ruleField, prev, fields), source: source.name, checkName: r.name, urgent: r.urgent === 1, status: r.status, episode: r.episode },
    }
  }))
  return { cards, open: rows.length }
}

/**
 * The coverage lines D owns: "more findings than Today shows" once 200 are open. ("We couldn't check" and "not checked since"
 * need the check's failed-poll count and the pool's state: E1 and B add their lines here.)
 */
export function findingCoverage(open: number): TodayCoverageLine[] {
  return open >= OPEN_FINDINGS_MAX ? [{ kind: 'findings_capped' }] : []
}
