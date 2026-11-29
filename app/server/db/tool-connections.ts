// The product's copy of the brand's tools connected by address (Stage 1 M4-R2, N35; migration 0800). The hub's SignIn
// object is the truth for everything it enforces; `tool_connections` is a copy for screens, audit and the prompt, and
// this module is its only writer:
// - `syncConnections()` reads the hub's list (ConnectGateway.listConnections), diffs it against the copy and writes what
//   differs, one batch per connection, so a failure between two writes leaves each connection either written or not and
//   a rerun gives the same rows. A row the hub's answer no longer names gets an 'absent' tombstone (taken back if a
//   later list names it again). It runs when the Tools page loads (route 70); M4-H adds the tool rows, their audit
//   line and notice through `extend`, in the same batch as the connection's row, so a change's line is written once.
// - Routes 161, 163 and 171 write a row with the hub's answer to their own call, the name and about line the browser
//   typed (the only text here a browser types, N45), and their audit line, guarded on the row this write stamped.
// The hub is believed over the copy, always: no column here is read to decide anything but whether a row needs a write.
// Only the listed columns are copied, each checked: no address, setting, key, token or other secret.
import { z } from 'zod'
import type { AuditArgs } from '../../shared/contract/audit.ts'
import { ConnectionIdSchema, ConnectionStateSchema } from '../../shared/contract/connections.ts'
import { auditInsert } from './audit.ts'
import type { AuditHook } from './audit.ts'
import { SYSTEM_MEMBER_ID, writeStamp } from './ids.ts'
import type { At } from './members.ts'
import { all, first, runBatch, stmt } from './sql.ts'
import type { Stmt } from './sql.ts'
import { settledAnswer } from '../../shared/rpc-answer.ts'
import type { CallerScope, ConnectGateway, ConnectionView } from '../../hub/index/contract.ts'

export interface ToolConnectionRow {
  account_id: string
  slug: string
  name: string
  about: string
  transport: 'https' | 'connector'
  path: 'none' | 'signin' | 'key'
  connector: string | null
  state: z.infer<typeof ConnectionStateSchema>
  trusted: 0 | 1
  admin_may_sign_in: 0 | 1
  paused: 0 | 1
  generation: number
  policy_rev: number
  list_fetched_at_ms: number | null
  list_ttl_ms: number | null
  list_complete: 0 | 1 | null
  prepared_generation: number | null
  synced_at_ms: number
  removed: 'removed' | 'absent' | null
  removed_at_ms: number | null
  req_id: string
  rev: number
}

const SLUG = /^[a-z][a-z0-9]{1,23}$/

/** One tool of a connection, as the hub's list names it (name and hash only, N35). M4-H copies these. */
const HubToolSchema = z.object({
  name: z.string().min(1).max(128),
  hubName: z.string().regex(/^[a-z][a-z0-9_]{0,49}$/),
  defHash: z.string().regex(/^[0-9a-f]{64}$/),
  mode: z.enum(['new', 'read', 'write', 'off']),
  hidden: z.enum(['changed', 'gone', 'rejected']).nullable(),
})

/**
 * A connection as the sync reads the hub's answer (`ConnectionSummary`): only these fields, each checked. Anything
 * else the answer carries (its destinations, settings, era, or a field the hub should never send) is dropped here.
 */
export const HubConnectionSchema = z.object({
  accountId: ConnectionIdSchema,
  slug: z.string().regex(SLUG),
  generation: z.number().int().min(1),
  policyRev: z.number().int().min(1),
  transport: z.enum(['https', 'connector']),
  path: z.enum(['none', 'signin', 'key']),
  connector: z.string().min(1).max(40).nullable(),
  trusted: z.boolean(),
  adminMaySignIn: z.boolean(),
  paused: z.boolean(),
  state: ConnectionStateSchema,
  list: z.object({ fetchedAtMs: z.number().int().min(0), ttlMs: z.number().int().min(0).max(3_600_000), complete: z.boolean() }).nullable(),
  tools: z.array(HubToolSchema).max(200),
}).refine(c => c.accountId === `mcp:${c.slug}`, 'the account id names the slug')
  .refine(c => (c.transport === 'connector') === (c.connector !== null), 'a built connector names its id')
export type HubConnection = z.infer<typeof HubConnectionSchema>

/** The facts a route's own hub answer gives (a `ConnectionView`): the same fields without the tools. */
export type ConnectionFacts = Omit<HubConnection, 'tools'>

/** The browser's text for a connection (N45): its name and about line. */
export interface ConnectionText { name: string; about: string }

/**
 * Extra statements for one connection's batch (M4-H's tool rows, their lines and notices), given the hub's word and the
 * stored row (null before the first copy). Returned statements run in the same batch as the connection's row, after it.
 * It isn't called for a connection whose row the copy's write would refuse (`copyRefused`: a removed tombstone, an older
 * revision, or the same revision read before the row's last write). The row can still move between that read and the
 * batch, so every statement must carry the same guard: write only where this batch's row write landed, i.e. guard on
 * `{ table: 'tool_connections', where: 'account_id = ?', params: [id], stamp }` (an audit line's guard) or an equivalent
 * `WHERE EXISTS (... req_id = stamp)`. Empty: nothing for this connection. It must be idempotent: once its batch
 * committed, it returns nothing for the same hub word again.
 */
export type SyncExtension = (hub: HubConnection, stored: ToolConnectionRow | null, at: At & { stamp: string }) => Promise<Stmt[]> | Stmt[]

export interface SyncDeps {
  db: D1Database
  hub: Pick<ConnectGateway, 'listConnections'>
  requestId: string
  nowMs: number
  log(e: Record<string, unknown>): void
  extend?: SyncExtension
  /** Tests only: runs before each batch (the n-th, from 0), so a failure can be planted between two writes. */
  beforeBatch?: (n: number) => Promise<void> | void
}

/** One connection the hub listed, with the copy's text (the slug and an empty about line before a prepare named it). */
export interface ListedConnection { hub: HubConnection; text: ConnectionText }

export type SyncResult =
  | { ok: true; listed: ListedConnection[]; writes: number }
  | { ok: false; code: string }

const ListAnswerSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), value: z.array(z.unknown()) }),
  z.object({ ok: z.literal(false), error: z.object({ code: z.string() }) }),
])

const bit = (b: boolean): 0 | 1 => (b ? 1 : 0)

/** Whether the stored row already says what the hub says (its facts, and not tombstoned). */
export function sameFacts(row: ToolConnectionRow, c: ConnectionFacts): boolean {
  return row.removed === null
    && row.slug === c.slug && row.transport === c.transport && row.path === c.path && row.connector === c.connector && row.state === c.state
    && row.trusted === bit(c.trusted) && row.admin_may_sign_in === bit(c.adminMaySignIn) && row.paused === bit(c.paused)
    && row.generation === c.generation && row.policy_rev === c.policyRev
    && row.list_fetched_at_ms === (c.list?.fetchedAtMs ?? null) && row.list_ttl_ms === (c.list?.ttlMs ?? null)
    && row.list_complete === (c.list === null ? null : bit(c.list.complete))
}

const FACT_COLUMNS = [
  'transport', 'path', 'connector', 'state', 'trusted', 'admin_may_sign_in', 'paused', 'generation', 'policy_rev',
  'list_fetched_at_ms', 'list_ttl_ms', 'list_complete', 'synced_at_ms',
] as const
/** Each fact column set from the incoming facts only where they are FRESH; otherwise kept. */
const freshFacts = () => FACT_COLUMNS.map(k => `${k} = CASE WHEN ${FRESH} THEN excluded.${k} ELSE tool_connections.${k} END`).join(', ')
const factValues = (c: ConnectionFacts, nowMs: number) => [
  c.transport, c.path, c.connector, c.state, bit(c.trusted), bit(c.adminMaySignIn), bit(c.paused), c.generation, c.policyRev,
  c.list?.fetchedAtMs ?? null, c.list?.ttlMs ?? null, c.list === null ? null : bit(c.list.complete), nowMs,
]

/**
 * The incoming facts (`excluded`) are at least as new as the row's: a newer generation, or the same generation with a
 * newer policy revision, or the same revision read no earlier than the row's last write (`synced_at_ms`, the writer's
 * request clock), so a sync that read the hub before another write landed never moves a row back.
 */
const FRESH = `(excluded.generation > tool_connections.generation
  OR (excluded.generation = tool_connections.generation AND (excluded.policy_rev > tool_connections.policy_rev
    OR (excluded.policy_rev = tool_connections.policy_rev AND excluded.synced_at_ms >= tool_connections.synced_at_ms))))`
/**
 * A 'removed' tombstone is permanent: a removed slug is never prepared again (the hub's record), and route 171 writes the
 * tombstone without a generation, so a sync that read a newer generation before the remove must not bring it back.
 */
const NOT_REMOVED = `tool_connections.removed IS NOT 'removed'`

/** What the copy's write would refuse, read in JS (FRESH and NOT_REMOVED, as the statement checks them). */
export function copyRefused(row: ToolConnectionRow, c: ConnectionFacts, nowMs: number): boolean {
  if (row.removed === 'removed') return true
  if (c.generation !== row.generation) return c.generation < row.generation
  if (c.policyRev !== row.policy_rev) return c.policyRev < row.policy_rev
  return nowMs < row.synced_at_ms
}

/** The sync's write of one connection's facts. A new row takes the slug as its name (a prepare names it). */
function copyStmt(c: ConnectionFacts, nowMs: number, stamp: string): Stmt {
  const cols = ['account_id', 'slug', 'name', 'about', ...FACT_COLUMNS, 'req_id']
  return stmt(
    `INSERT INTO tool_connections (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})
     ON CONFLICT (account_id) DO UPDATE SET ${FACT_COLUMNS.map(k => `${k} = excluded.${k}`).join(', ')},
       removed = NULL, removed_at_ms = NULL, req_id = excluded.req_id, rev = tool_connections.rev + 1
     WHERE ${NOT_REMOVED} AND ${FRESH}`,
    c.accountId, c.slug, c.slug, '', ...factValues(c, nowMs), stamp,
  )
}

/** A tombstone: `absent` (the sync) only on a live row; `removed` (route 171) on any row not already removed. */
function tombstoneStmt(accountId: string, kind: 'absent' | 'removed', nowMs: number, stamp: string): Stmt {
  return stmt(
    `UPDATE tool_connections SET removed = ?, removed_at_ms = ?, req_id = ?, rev = rev + 1
     WHERE account_id = ? AND ${kind === 'absent' ? 'removed IS NULL' : "removed IS NOT 'removed'"}`,
    kind, nowMs, stamp, accountId,
  )
}

const rowGuard = (accountId: string, stamp: string) => ({ table: 'tool_connections' as const, where: 'account_id = ?', params: [accountId], stamp })

/**
 * Reads the hub's list and writes the copy (N35). Each connection whose row differs, or whose `extend` has statements,
 * is one batch; each live row the list doesn't name is one tombstone batch. A connection the answer names but whose
 * entry can't be read is left as it is, and when an entry's account can't be read at all, nothing is tombstoned in this
 * pass (the hub may still hold it). A refused or unreadable answer writes nothing.
 */
export async function syncConnections(d: SyncDeps): Promise<SyncResult> {
  const scope: CallerScope = { kind: 'server', job: 'tool_connections.sync', requestId: d.requestId }
  let raw: unknown
  try {
    raw = await settledAnswer(d.hub.listConnections(scope))
  } catch {
    // Not logged here: the caller logs the answer's code once (route 70's `tool_connections_unreadable`).
    return { ok: false, code: 'upstream_unavailable' }
  }
  const answer = ListAnswerSchema.safeParse(raw)
  if (!answer.success) {
    return { ok: false, code: 'internal' }
  }
  if (!answer.data.ok) return { ok: false, code: answer.data.error.code }

  const listed: HubConnection[] = []
  /** Every account the answer names, read or not: none of them is tombstoned. */
  const named = new Set<string>()
  let blind = false
  for (const entry of answer.data.value) {
    const parsed = HubConnectionSchema.safeParse(entry)
    if (parsed.success) {
      if (named.has(parsed.data.accountId)) continue
      listed.push(parsed.data)
      named.add(parsed.data.accountId)
      continue
    }
    const id = ConnectionIdSchema.safeParse((entry as { accountId?: unknown } | null)?.accountId)
    if (id.success) named.add(id.data)
    else blind = true
    d.log({ event: 'tool_connection_unreadable', ...(id.success ? { accountId: id.data } : {}) })
  }
  listed.sort((a, b) => (a.accountId < b.accountId ? -1 : a.accountId > b.accountId ? 1 : 0))

  const rows = new Map((await all<ToolConnectionRow>(d.db, stmt('SELECT * FROM tool_connections'))).map(r => [r.account_id, r] as const))
  const batches: Stmt[][] = []
  for (const c of listed) {
    const row = rows.get(c.accountId) ?? null
    // A write the statement would refuse runs nothing, its extension included.
    if (row !== null && copyRefused(row, c, d.nowMs)) continue
    const stamp = writeStamp(d.requestId)
    const extra = d.extend ? await d.extend(c, row, { actorId: SYSTEM_MEMBER_ID, requestId: d.requestId, nowMs: d.nowMs, stamp }) : []
    if (row !== null && sameFacts(row, c) && extra.length === 0) continue
    batches.push([copyStmt(c, d.nowMs, stamp), ...extra])
  }
  if (!blind) {
    for (const row of rows.values()) {
      if (row.removed === null && !named.has(row.account_id)) batches.push([tombstoneStmt(row.account_id, 'absent', d.nowMs, writeStamp(d.requestId))])
    }
  }
  for (const [n, batch] of batches.entries()) {
    await d.beforeBatch?.(n)
    await runBatch(d.db, batch)
  }
  return { ok: true, writes: batches.length, listed: listed.map(hub => ({ hub, text: textOf(rows.get(hub.accountId), hub.slug) })) }
}

const textOf = (row: ToolConnectionRow | undefined, slug: string): ConnectionText => (row ? { name: row.name, about: row.about } : { name: slug, about: '' })

/** Route 161's answer as the copy keeps it. */
const factsOfView = (v: ConnectionView): ConnectionFacts => ({
  accountId: v.accountId, slug: v.slug, generation: v.generation, policyRev: v.policyRev, transport: v.transport, path: v.path, connector: v.connector,
  trusted: v.trusted, adminMaySignIn: v.adminMaySignIn, paused: v.paused, state: v.state, list: v.list,
})

export interface ToolConnectionStoreDeps { db: D1Database; hook?: AuditHook }

export function toolConnectionStore({ db, hook = s => s }: ToolConnectionStoreDeps) {
  const line = (args: AuditArgs, accountId: string, at: At, stamp: string | null) => hook(auditInsert(
    { atMs: at.nowMs, actorId: at.actorId, args, target: { kind: 'connector', id: accountId }, requestId: at.requestId },
    stamp === null ? null : rowGuard(accountId, stamp),
  ))

  return {
    /** One row, tombstoned or not. */
    get(accountId: string): Promise<ToolConnectionRow | null> {
      return first<ToolConnectionRow>(db, stmt('SELECT * FROM tool_connections WHERE account_id = ?', accountId))
    },

    /** The text for a connection the hub answered: the copy's, else the slug and an empty about line. */
    async textFor(accountId: string, slug: string): Promise<ConnectionText> {
      return textOf((await this.get(accountId)) ?? undefined, slug)
    },

    /** The sync (route 70's page load), as the system. */
    sync(d: Omit<SyncDeps, 'db'>): Promise<SyncResult> {
      return syncConnections({ ...d, db })
    },

    /**
     * Route 161: the hub prepared the connection (`view`). One batch: its facts, the typed name and about line, and the
     * `connection.prepared` line, written only when this generation's line isn't written yet (a retried prepare, which
     * the hub answers again with the same record, writes none). Never over a 'removed' tombstone; the facts only forward.
     */
    async prepared(view: ConnectionView, text: ConnectionText, at: At): Promise<void> {
      const c = factsOfView(view)
      const stamp = writeStamp(at.requestId)
      const cols = ['account_id', 'slug', 'name', 'about', ...FACT_COLUMNS, 'prepared_generation', 'req_id']
      await runBatch(db, [
        stmt(
          `INSERT INTO tool_connections (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})
           ON CONFLICT (account_id) DO UPDATE SET name = excluded.name, about = excluded.about,
             ${freshFacts()}, removed = NULL, removed_at_ms = NULL,
             req_id = CASE WHEN tool_connections.prepared_generation IS excluded.prepared_generation THEN tool_connections.req_id ELSE excluded.req_id END,
             prepared_generation = excluded.prepared_generation, rev = tool_connections.rev + 1
           WHERE ${NOT_REMOVED}`,
          c.accountId, c.slug, text.name, text.about, ...factValues(c, at.nowMs), c.generation, stamp,
        ),
        line({ action: 'connection.prepared', accountId: c.accountId, transport: c.transport, path: c.path, generation: c.generation }, c.accountId, at, stamp),
      ])
    },

    /**
     * Route 163: the hub's answer after the change, the text that changed, and the line naming each changed part (none:
     * no line). One batch. The hub answered it live, so an 'absent' tombstone goes; a 'removed' one stays (nothing is
     * written). The text and the line always land; the facts only forward.
     */
    async changed(view: ConnectionView, text: Partial<ConnectionText>, parts: readonly ('name' | 'about' | 'admin_may_sign_in' | 'settings')[], at: At): Promise<void> {
      const c = factsOfView(view)
      const stamp = writeStamp(at.requestId)
      const cols = ['account_id', 'slug', 'name', 'about', ...FACT_COLUMNS, 'req_id']
      const set = [
        ...(text.name !== undefined ? ['name = excluded.name'] : []), ...(text.about !== undefined ? ['about = excluded.about'] : []),
        freshFacts(), 'removed = NULL', 'removed_at_ms = NULL', 'req_id = excluded.req_id', 'rev = tool_connections.rev + 1',
      ]
      await runBatch(db, [
        stmt(
          `INSERT INTO tool_connections (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})
           ON CONFLICT (account_id) DO UPDATE SET ${set.join(', ')} WHERE tool_connections.removed IS NOT 'removed'`,
          c.accountId, c.slug, text.name ?? c.slug, text.about ?? '', ...factValues(c, at.nowMs), stamp,
        ),
        ...(parts.length > 0 ? [line({ action: 'connection.changed', accountId: c.accountId, changed: [...parts] }, c.accountId, at, stamp)] : []),
      ])
    },

    /**
     * Route 164 (M4-L, N49): the hub flipped (or confirmed) trust. One batch: update the copy's `trusted` and
     * `policy_rev` if the row is present and not removed, and write the `connection.trusted` audit line when `audit`
     * is true (the revision moved). Never reads `trusted` from D1 to decide anything.
     */
    async trusted(accountId: string, res: { trusted: boolean; policyRev: number; audit: boolean }, at: At): Promise<void> {
      const args: AuditArgs = { action: 'connection.trusted', accountId, trusted: res.trusted, policyRev: res.policyRev }
      const existing = res.audit ? await this.get(accountId) : null
      if (res.audit && (existing === null || existing.removed === 'removed')) {
        await runBatch(db, [line(args, accountId, at, null)])
        return
      }
      const stamp = writeStamp(at.requestId)
      const update = stmt(
        `UPDATE tool_connections
         SET trusted = CASE
               WHEN policy_rev < ? THEN ?
               WHEN policy_rev = ? AND synced_at_ms <= ? THEN ?
               ELSE trusted
             END,
             policy_rev = CASE WHEN policy_rev <= ? THEN ? ELSE policy_rev END,
             synced_at_ms = CASE
               WHEN policy_rev < ? THEN ?
               WHEN policy_rev = ? THEN max(synced_at_ms, ?)
               ELSE synced_at_ms
             END,
             removed = NULL, removed_at_ms = NULL,
             req_id = ?, rev = rev + 1
         WHERE account_id = ? AND ${NOT_REMOVED}`,
        res.policyRev, bit(res.trusted), res.policyRev, at.nowMs, bit(res.trusted),
        res.policyRev, res.policyRev,
        res.policyRev, at.nowMs, res.policyRev, at.nowMs,
        stamp, accountId,
      )
      await runBatch(db, res.audit ? [update, line(args, accountId, at, stamp)] : [update])
    },

    /**
     * Route 171: the hub removed it. One batch: the `removed` tombstone and the `connection.removed` line, guarded on it;
     * with no row (the hub prepared it and the copy never got it), the line alone.
     */
    async removed(accountId: string, revoked: boolean, at: At): Promise<void> {
      const args: AuditArgs = { action: 'connection.removed', accountId, revoked }
      if ((await this.get(accountId)) === null) {
        await runBatch(db, [line(args, accountId, at, null)])
        return
      }
      const stamp = writeStamp(at.requestId)
      await runBatch(db, [tombstoneStmt(accountId, 'removed', at.nowMs, stamp), line(args, accountId, at, stamp)])
    },
  }
}

export type ToolConnectionStore = ReturnType<typeof toolConnectionStore>
