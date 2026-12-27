// The product's copy of the brand's tools connected by address (migration 0800). The hub's SignIn
// object is the truth for everything it enforces; `tool_connections` is a copy for screens, audit and the prompt, and
// this module is its only writer:
// - `syncConnections()` reads the hub's list (ConnectGateway.listConnections), diffs it against the copy and writes what
//   differs, one batch per connection, so a failure between two writes leaves each connection either written or not and
//   a rerun gives the same rows. A row the hub's answer no longer names gets an 'absent' tombstone (taken back if a
//   later list names it again). It runs when the Tools page loads (route 70), at a turn's start and on BrandAgent's
//   sweep, and for one connection (`only`) when route 169 confirms its tools or route 164 flips its trust, so the
//   prompt's next read of the copy is current.
// - Each connection's tool rows (`tool_connection_tools`: the server's name, our name, the hash, the mode
//   and why it's hidden), in the same batch as the connection's row and guarded on it, with one `connection.tool_changed`
//   line per (connection, tool, hash, change) and, when tools an Admin confirmed are now hidden, one notice for the
//   connection naming how many. The tools the server updated keep their mode (decision 0033 as amended on 2026-12-10):
//   one `connection.tools_updated` line per connection per sync says how many, and they bring no notice, since nothing
//   stopped. Each line is guarded on the tool row not
//   already saying that change (so two concurrent syncs can't both write it), the notice on at least one of its tools not saying it yet, and the rows never go back
//   to an older list (FRESH orders by the hub's list time), so a sync that read the hub earlier but commits later can't
//   make a change be written twice, while a change that comes back later is written again. The notice's id is its
//   changes and the hub state they were read in.
// - A tool that is a read now (an Admin's Always allow on one that only reads) runs without asking: the cards still waiting
//   for it are withdrawn in the same batch (outbox/now-reads.ts). Read from what the hub says now and not from the change,
//   so a card made while the level moved goes with the next sync.
// - When a working connection's login ends (`sign_in_again`, `needs_key`), one notice in the same batch (`loginEndedNotice`).
// - The freshness stamp (`synced_at_ms`) is the clock read after the hub answered, not the request's start, here
//   and in routes 161 and 163: a writer that started first but read the hub last isn't taken for the older one. An
//   'absent' tombstone lands only on a row written before the sync asked the hub, so a sync whose list was read before a
//   prepare can't tombstone the row the prepare wrote.
// - Routes 161, 163 and 171 write a row with the hub's answer to their own call, the name and about line the browser
//   typed (the only text here a browser types), and their audit line, guarded on the row this write stamped.
// - The egress writes one column, `tools_left_out` (`recordToolsLeftOut`): its own observation of the hub's `tools/list`,
//   not the hub's word, so the sync never writes it.
// The hub is believed over the copy, always: no column here is read to decide anything but whether a row needs a write,
// and, for the prompt only, whose a connection is to name (`owner`, written with `owner_known`; the hub enforces every call).
// Only the listed columns are copied, each checked: no address, setting, key, token or other secret.
import { z } from 'zod'
import type { AuditArgs, ConnectOutcome } from '../../shared/contract/audit.ts'
import { CONNECTION_TOOLS_MAX, ConnectionIdSchema, ConnectionStateSchema, TOOL_TEXT_MAX } from '../../shared/contract/connections.ts'
import { MemberIdSchema } from '../../shared/contract/members.ts'
import { knownLogoForEndpoint } from '../../shared/known-logo.ts'
import type { LogoKey } from '../../shared/known-logo.ts'
import { auditInsert } from './audit.ts'
import type { AuditHook } from './audit.ts'
import { checkNotice } from '../notices/store.ts'
import { withdrawForRemovedConnection } from '../outbox/connection-removed.ts'
import { WAITING_TOOLS, withdrawNowReads } from '../outbox/now-reads.ts'
import { revokeAccountGrantsStmts } from '../permissions/grants.ts'
import { NOTICE_TEMPLATES } from '../notices/templates.ts'
import { SYSTEM_MEMBER_ID, writeStamp } from './ids.ts'
import type { At } from './members.ts'
import { all, first, runBatch, stmt } from './sql.ts'
import type { SqlValue, Stmt } from './sql.ts'
import { settledAnswer } from '../../shared/rpc-answer.ts'
import type { CallerScope, ConnectGateway, ConnectionView, HubErrorCode } from '../../hub/index/contract.ts'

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
  /** A personal connection's owner as the hub named it; null for everyone's. Meaningful only when `owner_known` is 1. */
  owner: string | null
  /** 1 once a write from the hub's answer set `owner`; 0 on a row the copy hasn't been told about (read as nobody's). */
  owner_known: 0 | 1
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
  /** 1 while the leak guard leaves this connection's tools out of the agent's list (migration 0910); never the hub's word. */
  tools_left_out: 0 | 1
}

const SLUG = /^[a-z][a-z0-9]{1,23}$/

/** One tool of a connection, as the hub's list names it (name and hash only). */
const HubToolSchema = z.object({
  name: z.string().min(1).max(128),
  hubName: z.string().regex(/^[a-z][a-z0-9_]{0,49}$/),
  /** The server's own title for a person, never stored. Cosmetic: absent (an older hub) or unreadable, the name is read instead. */
  title: z.string().max(TOOL_TEXT_MAX.title).nullable().optional().catch(undefined),
  defHash: z.string().regex(/^[0-9a-f]{64}$/),
  mode: z.enum(['new', 'read', 'write', 'ask', 'off']),
  hidden: z.enum(['changed', 'gone', 'rejected']).nullable(),
  /** The server added it after connect and the hub set it to Needs approval (no column: it only decides the line below). */
  added: z.literal(true).optional(),
})

/**
 * A connection as the sync reads the hub's answer (`ConnectionSummary`): only these fields, each checked. Anything
 * else the answer carries (settings, era, or a field the hub should never send) is dropped here; its destinations are
 * read only to pick a logo and never copied.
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
  paused: z.boolean(),
  state: ConnectionStateSchema,
  list: z.object({ fetchedAtMs: z.number().int().min(0), ttlMs: z.number().int().min(0).max(3_600_000), complete: z.boolean() }).nullable(),
  tools: z.array(HubToolSchema).max(CONNECTION_TOOLS_MAX),
  /** A personal connection's owner; null for everyone's. Only the hub enforces it; the product only hides it from others. */
  owner: MemberIdSchema.nullable(),
  /**
   * What the Tools page says of a failed or stopped connect and of a refused scope (never stored: the hub is believed
   * over the copy). Each is cosmetic, so a shape we can't read costs that line alone and the connection still lists.
   */
  lastError: z.object({ code: z.custom<HubErrorCode>(v => typeof v === 'string' && v.length > 0 && v.length <= 40), atMs: z.number().int().min(0) }).nullable().optional().catch(null),
  stepUp: z.array(z.string().min(1).max(200)).max(40).optional().catch(undefined),
  lastReadAtMs: z.number().int().min(0).nullable().optional().catch(null),
  /**
   * Read only to pick a logo (below); the address itself is dropped, never copied. A shape we can't read costs the logo
   * alone (the connection keeps its initials), because the logo is cosmetic and the connection must still list.
   */
  destinations: z.object({ mcp: z.string().nullable() }).nullable().optional().catch(null),
  /** The tool's own icon's hash and whether it is a month old (route 176). Cosmetic: a shape we can't read is no icon. */
  icon: z.string().regex(/^[0-9a-f]{16}$/).optional().catch(undefined),
  iconDue: z.literal(true).optional().catch(undefined),
}).refine(c => c.accountId === `mcp:${c.slug}`, 'the account id names the slug')
  .refine(c => (c.transport === 'connector') === (c.connector !== null), 'a built connector names its id')
  // The vendor logo its exact address earns (`logo`, never the address): carried to the screens, never stored. The
  // bundled logo wins over a fetched icon, which is then dropped.
  .transform(({ destinations, icon, iconDue, ...c }): typeof c & { logo?: LogoKey; icon?: string; iconDue?: true } => {
    const logo = knownLogoForEndpoint(destinations?.mcp)
    if (logo !== null) return { ...c, logo }
    return { ...c, ...(icon === undefined ? {} : { icon }), ...(iconDue === undefined ? {} : { iconDue }) }
  })
export type HubConnection = z.infer<typeof HubConnectionSchema>

/** The facts a route's own hub answer gives (a `ConnectionView`): the same fields without the tools. */
export type ConnectionFacts = Omit<HubConnection, 'tools'>

/** The browser's text for a connection: its name and about line. */
export interface ConnectionText { name: string; about: string }

export interface SyncDeps {
  db: D1Database
  hub: Pick<ConnectGateway, 'listConnections'>
  requestId: string
  /** The clock, read once the hub has answered: the copy's freshness stamp. */
  now(): number
  log(e: Record<string, unknown>): void
  /**
   * One connection's account id: the hub is asked for that connection alone, only it is written, and only it can be
   * tombstoned. The routes that change a connection's tools or trust (164, 169) use it, so the copy the prompt reads is
   * current when they answer, and a turn that starts next sees it. Every ordering rule is the full sync's.
   */
  only?: string
  /** Tests only: runs before each batch (the n-th, from 0), so a failure can be planted between two writes. */
  beforeBatch?: (n: number) => Promise<void> | void
}

/**
 * One connection the hub listed, with the copy's text (the slug and an empty about line before a prepare named it) and
 * whether the egress last left its tools out of the agent's list (false before the copy has a row).
 */
export interface ListedConnection { hub: HubConnection; text: ConnectionText; toolsLeftOut: boolean }

/** A connection the hub listed but couldn't read now, with the owner the copy last knew (null when unknown or nobody's). */
export interface UnreadableConnection { accountId: string; owner: string | null }

export type SyncResult =
  /** `withdrawn`: the cards it withdrew, whose tasks the caller may tell at once (the asks' sweep finds them within a minute). */
  | { ok: true; listed: ListedConnection[]; unreadable: UnreadableConnection[]; writes: number; withdrawn: string[] }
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
    && row.trusted === bit(c.trusted) && row.paused === bit(c.paused) && row.owner_known === 1 && row.owner === c.owner
    && row.generation === c.generation && row.policy_rev === c.policyRev
    && row.list_fetched_at_ms === (c.list?.fetchedAtMs ?? null) && row.list_ttl_ms === (c.list?.ttlMs ?? null)
    && row.list_complete === (c.list === null ? null : bit(c.list.complete))
}

const FACT_COLUMNS = [
  'transport', 'path', 'connector', 'state', 'trusted', 'admin_may_sign_in', 'paused', 'owner', 'owner_known', 'generation', 'policy_rev',
  'list_fetched_at_ms', 'list_ttl_ms', 'list_complete', 'synced_at_ms',
] as const
/** Each fact column set from the incoming facts only where they are FRESH; otherwise kept. */
const freshFacts = () => FACT_COLUMNS.map(k => `${k} = CASE WHEN ${FRESH} THEN excluded.${k} ELSE tool_connections.${k} END`).join(', ')
// `admin_may_sign_in` is always 0: the Admin's hand-off is gone, and the column (NOT NULL, no default) stays until its drop.
const factValues = (c: ConnectionFacts, nowMs: number) => [
  c.transport, c.path, c.connector, c.state, bit(c.trusted), 0, bit(c.paused), c.owner, 1, c.generation, c.policyRev,
  c.list?.fetchedAtMs ?? null, c.list?.ttlMs ?? null, c.list === null ? null : bit(c.list.complete), nowMs,
]

/**
 * The incoming facts (`excluded`) are at least as new as the row's: a newer generation, or the same generation with a
 * newer policy revision, or the same revision with a newer list (the hub's own `fetchedAtMs`: tools change only with
 * a list, a confirm or a generation, so the tool rows can never go back to an older list), or the same list read no
 * earlier than the row's last write (`synced_at_ms`, the clock once the writer's hub call answered), so a sync that read
 * the hub before another write landed never moves a row back.
 */
const FRESH = `(excluded.generation > tool_connections.generation
  OR (excluded.generation = tool_connections.generation AND (excluded.policy_rev > tool_connections.policy_rev
    OR (excluded.policy_rev = tool_connections.policy_rev AND (COALESCE(excluded.list_fetched_at_ms, -1) > COALESCE(tool_connections.list_fetched_at_ms, -1)
      OR (COALESCE(excluded.list_fetched_at_ms, -1) = COALESCE(tool_connections.list_fetched_at_ms, -1) AND excluded.synced_at_ms >= tool_connections.synced_at_ms))))))`
/**
 * A 'removed' tombstone holds the hub's tombstone generation (route 171), so nothing the removed connection wrote can
 * bring it back: a sync or a retried prepare that read it before the remove carries a generation at or below it.
 */
const NOT_REMOVED = `tool_connections.removed IS NOT 'removed'`
/**
 * An upsert's guard: the row isn't removed, or the incoming facts are a newer connection of the same slug (a prepare
 * after the remove starts past the tombstone's generation, the hub's record), which replaces the tombstone.
 */
const NOT_REMOVED_OR_NEWER = `(${NOT_REMOVED} OR excluded.generation > tool_connections.generation)`

/**
 * The generation and policy revision of every connection in the brand's copy not removed for good, as one string, or
 * null with none: one cheap D1 read before asking the hub for its write tools (one-door slice 4: no ceiling row stops
 * that call any more). None: there is no connected write to ask the hub about, so the caller lists none (fail closed).
 * A permission change is in the copy before it answers (route 169 syncs that connection first), so this never hides a
 * tool an Admin just confirmed, and a list kept under this string is never used past the change.
 */
export async function connectionRevs(db: D1Database): Promise<string | null> {
  const rows = await all<{ rev: string }>(db, stmt(`SELECT account_id || ':' || generation || ':' || policy_rev AS rev FROM tool_connections WHERE ${NOT_REMOVED} ORDER BY account_id`))
  return rows.length === 0 ? null : rows.map(r => r.rev).join(' ')
}

/**
 * What the egress saw of each connection's part of the hub's `tools/list` (egress/list-capture.ts): `true` when the leak
 * guard left its tools out of the agent's list (too many ids to capture), `false` when a later list was captured whole.
 * Written only where it changes, so a list left out on every turn costs a read and no write. Not a fact of the hub's, so
 * neither `rev` nor `req_id` moves: the sync's ordering never reads it. Never on a removed row: its tombstone cleared the
 * mark, so the same name connected again starts unmarked, even when a list kept from before the remove comes late.
 */
export async function recordToolsLeftOut(db: D1Database, seen: ReadonlyMap<string, boolean>): Promise<void> {
  if (seen.size === 0) return
  await runBatch(db, [...seen].map(([accountId, leftOut]) =>
    stmt('UPDATE tool_connections SET tools_left_out = ? WHERE account_id = ? AND removed IS NULL AND tools_left_out <> ?', bit(leftOut), accountId, bit(leftOut))))
}

/**
 * What the prompt's connections step needs of the copy, in one read. `any`: whether `connectionRevs` has any. `unfilled`: the
 * live rows it hasn't been told the owner of (`owner_known = 0`: every stored row right after migration 0907, until a sync
 * fills it), by account id; the prompt syncs before its read while one is there, so it can name the row.
 */
export async function connectionState(db: D1Database): Promise<{ any: boolean; unfilled: string[] }> {
  const row = await first<{ any_row: number; unfilled: string }>(db, stmt(
    `SELECT EXISTS (SELECT 1 FROM tool_connections WHERE ${NOT_REMOVED}) AS any_row,
            (SELECT json_group_array(account_id) FROM tool_connections WHERE removed IS NULL AND owner_known = 0) AS unfilled`))
  if (row === null) throw new Error('connectionState: the existence read returned no row')
  return { any: row.any_row === 1, unfilled: JSON.parse(row.unfilled) as string[] }
}

/** What the copy's write would refuse, read in JS (FRESH and NOT_REMOVED_OR_NEWER, as the statement checks them). */
export function copyRefused(row: ToolConnectionRow, c: ConnectionFacts, nowMs: number): boolean {
  if (row.removed === 'removed' && c.generation <= row.generation) return true
  if (c.generation !== row.generation) return c.generation < row.generation
  if (c.policyRev !== row.policy_rev) return c.policyRev < row.policy_rev
  const fetched = c.list?.fetchedAtMs ?? -1
  const held = row.list_fetched_at_ms ?? -1
  if (fetched !== held) return fetched < held
  return nowMs < row.synced_at_ms
}

/**
 * The sync's write of one connection's facts. A new row takes the slug as its name (a prepare names it), and so does a
 * removed row a newer generation replaces, with no about line: the removed connection's words never pass to the new one.
 * Exported for the property that `copyRefused` matches its guard (tool-connections.property.test.ts).
 */
export function copyStmt(c: ConnectionFacts, nowMs: number, stamp: string): Stmt {
  const cols = ['account_id', 'slug', 'name', 'about', ...FACT_COLUMNS, 'req_id']
  return stmt(
    `INSERT INTO tool_connections (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})
     ON CONFLICT (account_id) DO UPDATE SET ${FACT_COLUMNS.map(k => `${k} = excluded.${k}`).join(', ')},
       name = CASE WHEN tool_connections.removed IS 'removed' THEN excluded.name ELSE tool_connections.name END,
       about = CASE WHEN tool_connections.removed IS 'removed' THEN excluded.about ELSE tool_connections.about END,
       removed = NULL, removed_at_ms = NULL, req_id = excluded.req_id, rev = tool_connections.rev + 1
     WHERE ${NOT_REMOVED_OR_NEWER} AND ${FRESH}`,
    c.accountId, c.slug, c.slug, '', ...factValues(c, nowMs), stamp,
  )
}

/**
 * A tombstone, which clears the egress's left-out mark (its tools are gone with it): `absent` (the sync) only on a live row written before the sync asked the hub (`readAtMs`, so a sync whose
 * list was read before a prepare never tombstones the row the prepare wrote); `removed` (route 171) on any row not
 * already removed and older than the hub's tombstone (`generation`), raising the row to it, so an older remove never
 * tombstones a newer prepare's row.
 */
function tombstoneStmt(accountId: string, kind: 'absent' | 'removed', nowMs: number, stamp: string, readAtMs?: number, generation = 0): Stmt {
  if (kind === 'absent') {
    return stmt(
      `UPDATE tool_connections SET removed = ?, removed_at_ms = ?, tools_left_out = 0, req_id = ?, rev = rev + 1
       WHERE account_id = ? AND removed IS NULL AND synced_at_ms <= ?`,
      kind, nowMs, stamp, accountId, readAtMs ?? nowMs,
    )
  }
  return stmt(
    `UPDATE tool_connections SET removed = ?, removed_at_ms = ?, tools_left_out = 0, generation = max(generation, ?), req_id = ?, rev = rev + 1
     WHERE account_id = ? AND removed IS NOT 'removed' AND (? = 0 OR generation < ?)`,
    kind, nowMs, generation, stamp, accountId, generation, generation,
  )
}

/** A tombstone and, where it landed, the connection's tool rows gone with it (a removed connection lists no tool). */
function tombstoneBatch(accountId: string, kind: 'absent' | 'removed', nowMs: number, stamp: string, readAtMs?: number, generation = 0): Stmt[] {
  return [
    tombstoneStmt(accountId, kind, nowMs, stamp, readAtMs, generation),
    stmt(`DELETE FROM tool_connection_tools WHERE account_id = ? AND EXISTS (${LANDED})`, accountId, accountId, stamp),
    // A removed connection's own tokens go with it: a later connection under the same name (a new generation) is another
    // server, and the leak check must not read the old one's data as its own. An 'absent' one's too (a remove whose own
    // D1 write never landed); a row the hub names again only loses tokens it would capture again.
    ...ownTokensGone(accountId, `EXISTS (${LANDED})`, [accountId, stamp]),
  ]
}

/**
 * What else a removed connection ends, where `when` holds (its tombstone landed; null: always): its waiting cards
 * (outbox/connection-removed.ts), its live grants (a Slack connection's `slack.channel.post` ones), revoked with their
 * `permission.revoked` lines as a disconnect revokes them, and the lifecycle row a disconnect left in
 * `connector_accounts`, so the same name added again starts with no card, no grant, no disconnect and no connect date of
 * the removed one.
 */
const endsWith = (accountId: string, at: At, when: { sql: string; params: SqlValue[] } | null): Stmt[] => {
  const withdrawn = withdrawForRemovedConnection(accountId, at, when)
  return [
    ...withdrawn.stmts,
    ...revokeAccountGrantsStmts(accountId, null, at, when ?? { sql: 'SELECT 1', params: [] }),
    stmt(`DELETE FROM connector_accounts WHERE account_id = ?${when === null ? '' : ` AND EXISTS (${when.sql})`}`, accountId, ...(when?.params ?? [])),
    stmt(`SELECT DISTINCT COALESCE(group_id, id) AS id FROM outbox_actions WHERE stamp = ? AND state = 'withdrawn' ORDER BY 1`, withdrawn.stamp),
  ]
}

/** The cards a batch withdrew, read from its last statement. */
const withdrawnOf = (results: readonly D1Result[]): { id: string }[] =>
  results.at(-1)!.results as { id: string }[]

/**
 * What the egress recorded of a removed connection's answers, deleted when `guard` holds: its own tokens
 * (`connection_tokens`) and the links its tools returned (`chat_tool_links`), which must not be shown as a later
 * connection's under the same name.
 */
const ownTokensGone = (accountId: string, guard: string, params: SqlValue[]): Stmt[] => [
  stmt(`DELETE FROM connection_tokens WHERE account_id = ? AND ${guard}`, accountId, ...params),
  stmt(`DELETE FROM chat_tool_links WHERE account_id = ? AND ${guard}`, accountId, ...params),
]

// ---- The tool rows ----

/** One stored tool row (`tool_connection_tools`): the hub's word on one tool, by name and hash only. */
export interface ToolRow {
  account_id: string
  name: string
  hub_name: string
  def_hash: string
  mode: 'new' | 'read' | 'write' | 'ask' | 'off'
  hidden: 'changed' | 'gone' | 'rejected' | null
  generation: number
  synced_at_ms: number
}

/**
 * What a tool's state tells (`connection.tool_changed`'s `change`), or null for a reviewed tool in use: nothing to tell.
 * A tool the hub added as Needs approval (`added`) is told as `new` like one that waits: the team reads that the tool
 * offers it, once (its row then says `ask` at that hash, which is what the guard below reads).
 */
export type ToolChange = 'new' | 'updated' | 'changed' | 'gone' | 'rejected'
export const changeOf = (t: { mode: string; hidden: string | null; added?: boolean }): ToolChange | null =>
  t.hidden !== null ? (t.hidden as ToolChange) : t.mode === 'new' || t.added === true ? 'new' : null

/**
 * What a tool tells against its stored row: its state's change (`changeOf`), else `updated` when the server changed its
 * definition (a new hash) and it is still in use. Only the activity log says so: nothing stopped, so no notice.
 */
export const changeSince = (t: { mode: string; hidden: string | null; added?: boolean; defHash: string }, row: Pick<ToolRow, 'def_hash'> | undefined): ToolChange | null =>
  changeOf(t) ?? (row !== undefined && row.def_hash !== t.defHash ? 'updated' : null)

/** This batch's connection row write landed (the guard every tool statement carries). Two params: the account, the stamp. */
const LANDED = 'SELECT 1 FROM tool_connections WHERE account_id = ? AND req_id = ?'

/** One change a notice tells: the tool (the server's name), its hash and the change. */
type Told = { tool: string; defHash: string; change: ToolChange; said: SaidGuard }

/**
 * The notice's id: its changes (sorted, so the hub's order doesn't matter) and the hub state they were read in
 * (generation, policy revision, the list's fetch time), so two syncs that read the same changes write one notice, and a
 * change that comes back in a later list writes another.
 */
async function noticeIdOf(c: HubConnection, told: readonly Told[]): Promise<string> {
  const at = `${c.generation}|${c.policyRev}|${c.list?.fetchedAtMs ?? 'none'}`
  const changes = JSON.stringify(told.map(t => [t.tool, t.defHash, t.change]).sort())
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${c.accountId}|${changes}|${at}`)))
  return `tool-changed-${[...bytes].slice(0, 20).map(b => b.toString(16).padStart(2, '0')).join('')}`
}

/**
 * At least one of the changes in a JSON parameter (`saidJson`) isn't said yet by its tool row (read before this batch's
 * upserts, which come after). Two params: the JSON, the account.
 */
const UNSAID = `SELECT 1 FROM json_each(?) j WHERE NOT EXISTS (SELECT 1 FROM tool_connection_tools WHERE account_id = ? AND name = j.value ->> 0
    AND def_hash = j.value ->> 1 AND hidden IS j.value ->> 2 AND (mode = 'new') = j.value ->> 3)`
const saidJson = (said: readonly SaidGuard[]) => JSON.stringify(said.map(g => [g.name, g.defHash, g.hidden, g.isNew ? 1 : 0]))

/**
 * A notice's insert, guarded on this batch's row write and, when it tells changes (`said`), on at least one of its
 * changes not said yet by its tool row (read before this batch's upserts, which come after it), still `ON CONFLICT (id)
 * DO NOTHING`. The changes go in as one JSON parameter, since a connection's tools would pass D1's 100 bound
 * parameters. Two syncs at once that read different lists can still both count a tool the first one told, when each
 * also tells a change of its own; neither misses one.
 */
function guardedNotice(n: Parameters<typeof checkNotice>[1], accountId: string, stamp: string, said?: readonly SaidGuard[]): Stmt {
  const { t, link } = checkNotice(NOTICE_TEMPLATES, n)
  return stmt(
    `INSERT INTO notices (id, audience, audience_member_id, template, fields_json, body, icon, person_id, at_ms, waiting, link_json, source)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (${LANDED})${said === undefined ? '' : ` AND EXISTS (${UNSAID})`} ON CONFLICT (id) DO NOTHING`,
    n.id, n.audience, n.audienceMemberId ?? null, n.template, JSON.stringify(n.fields), n.body ?? null, n.icon, n.personId ?? null,
    n.atMs, n.waiting ? 1 : 0, JSON.stringify(link), t.source, accountId, stamp,
    ...(said === undefined ? [] : [saidJson(said), accountId]),
  )
}

/** Who a connection's notice is for: a personal one's owner alone (no other Admin can open it, route 70 hides it, so their link would lead nowhere), else the Admins. */
const toldTo = (c: HubConnection) => (c.owner !== null ? { audience: 'member' as const, audienceMemberId: c.owner } : { audience: 'admins' as const })

/**
 * The notice that a working connection's login ended: the hub drops a refused login or key and keeps its generation, and
 * every new sign-in, key or app is a new one, so one id per generation tells each login's end once. A new generation that
 * waits for a sign-in is an Admin replacing the app, who is asked to sign in there and then: nothing is told.
 */
function loginEndedNotice(c: HubConnection, row: ToolConnectionRow | null, at: At & { stamp: string }): Stmt[] {
  if (row === null || row.removed !== null || row.generation !== c.generation) return []
  if (row.state !== 'live' && row.state !== 'unavailable') return []
  if (c.state !== 'sign_in_again' && c.state !== 'needs_key') return []
  return [guardedNotice({
    id: `login-ended:${c.accountId}:${c.generation}`, ...toldTo(c), template: c.state === 'needs_key' ? 'connection_key_ended' : 'connection_signin_ended',
    fields: { connection: c.accountId }, icon: 'alert', link: { to: 'tool', key: c.accountId }, atMs: at.nowMs,
  }, c.accountId, at.stamp)]
}

/**
 * The tool row already says this change (the same hash, the same reason, `new` or not). Evaluated before this batch's
 * upsert of the row, so a second sync that read the same change (in the same list or a later one) writes neither
 * its line nor its notice. Five params: `saidParams`.
 */
const SAID = `SELECT 1 FROM tool_connection_tools WHERE account_id = ? AND name = ? AND def_hash = ? AND hidden IS ? AND (mode = 'new') = ?`
type SaidGuard = { accountId: string; name: string; defHash: string; hidden: string | null; isNew: boolean }
const saidParams = (g: SaidGuard) => [g.accountId, g.name, g.defHash, g.hidden, g.isNew ? 1 : 0]

/**
 * One connection's tool statements (empty when the rows already say what the hub says): each tool row written or
 * deleted, for each change one guarded line, and for the confirmed tools now hidden one guarded notice. Every
 * statement is guarded on this batch's connection row write. The lines and the notice come before the tool rows'
 * upserts, so their guards read the rows as they were before this batch.
 */
async function toolStatements(c: HubConnection, stored: readonly ToolRow[], at: At & { stamp: string }): Promise<Stmt[]> {
  const out: Stmt[] = []
  const upserts: Stmt[] = []
  const told: Told[] = []
  // Tools the server changed the definition of: one line for them all, not one each (a 30-tool server updates often).
  const updated: SaidGuard[] = []
  const held = new Map(stored.map(t => [t.name, t] as const))
  const named = new Set(c.tools.map(t => t.name))
  // A tool the hub no longer holds (a never-reviewed tool that left): its row goes. First, so a name is free again.
  for (const t of stored) {
    if (!named.has(t.name)) out.push(stmt(`DELETE FROM tool_connection_tools WHERE account_id = ? AND name = ? AND EXISTS (${LANDED})`, c.accountId, t.name, c.accountId, at.stamp))
  }
  for (const t of c.tools) {
    const row = held.get(t.name)
    if (row && row.hub_name === t.hubName && row.def_hash === t.defHash && row.mode === t.mode && row.hidden === t.hidden && row.generation === c.generation) continue
    const change = changeSince(t, row)
    const alreadySaid = row !== undefined && row.def_hash === t.defHash && changeOf(row) === change
    if (change !== null && !alreadySaid) {
      const said: SaidGuard = { accountId: c.accountId, name: t.name, defHash: t.defHash, hidden: t.hidden, isNew: t.mode === 'new' }
      if (change === 'updated') {
        updated.push(said)
      } else {
        const args = { action: 'connection.tool_changed' as const, accountId: c.accountId, tool: t.hubName, defHash: t.defHash, change }
        out.push(auditInsert({ atMs: at.nowMs, actorId: at.actorId, args, target: { kind: 'connector', id: c.accountId }, requestId: at.requestId }, {
          table: 'tool_connections',
          // This batch's row write landed (the stamp, added by auditInsert) and the tool row doesn't already say this
          // change (two syncs at once: the second sees the first's row). The rows never go back to an older list (FRESH),
          // so a change that comes back after it went away is written again, as it should be.
          where: `account_id = ? AND NOT EXISTS (${SAID})`,
          params: [c.accountId, ...saidParams(said)],
          stamp: at.stamp,
        }))
        if (change !== 'new' && (t.mode === 'read' || t.mode === 'write' || t.mode === 'ask')) told.push({ tool: t.name, defHash: t.defHash, change, said })
      }
    }
    upserts.push(stmt(
      `INSERT INTO tool_connection_tools (account_id, name, hub_name, def_hash, mode, hidden, generation, synced_at_ms)
       SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (${LANDED})
       ON CONFLICT (account_id, name) DO UPDATE SET hub_name = excluded.hub_name, def_hash = excluded.def_hash, mode = excluded.mode,
         hidden = excluded.hidden, generation = excluded.generation, synced_at_ms = excluded.synced_at_ms`,
      c.accountId, t.name, t.hubName, t.defHash, t.mode, t.hidden, c.generation, at.nowMs, c.accountId, at.stamp,
    ))
  }
  if (updated.length > 0) {
    const args = { action: 'connection.tools_updated' as const, accountId: c.accountId, count: updated.length }
    out.push(auditInsert({ atMs: at.nowMs, actorId: at.actorId, args, target: { kind: 'connector', id: c.accountId }, requestId: at.requestId }, {
      table: 'tool_connections',
      // This batch's row write landed and one of these tools isn't said yet by its row: a second sync that read the same
      // list writes nothing more.
      where: `account_id = ? AND EXISTS (${UNSAID})`,
      params: [c.accountId, saidJson(updated), c.accountId],
      stamp: at.stamp,
    }))
  }
  if (told.length > 0) {
    const [template, fields] = told.length === 1
      ? ['connection_one_tool_changed', { connection: c.accountId }] as const
      : ['connection_tools_changed', { connection: c.accountId, tools: told.length }] as const
    out.push(guardedNotice({
      id: await noticeIdOf(c, told), ...toldTo(c), template, fields, icon: 'alert', link: { to: 'tool', key: c.accountId }, atMs: at.nowMs,
    }, c.accountId, at.stamp, told.map(x => x.said)))
  }
  return [...out, ...upserts]
}

const rowGuard = (accountId: string, stamp: string) => ({ table: 'tool_connections' as const, where: 'account_id = ?', params: [accountId], stamp })

/**
 * Reads the hub's list and writes the copy. Each connection whose row differs, or whose `extend` has statements,
 * is one batch; each live row the list doesn't name is one tombstone batch. A connection the answer names but whose
 * entry can't be read is left as it is, and when an entry's account can't be read at all, nothing is tombstoned in this
 * pass (the hub may still hold it). A refused or unreadable answer writes nothing.
 */
export async function syncConnections(d: SyncDeps): Promise<SyncResult> {
  const scope: CallerScope = { kind: 'server', job: 'tool_connections.sync', requestId: d.requestId }
  // Before the hub is asked: a row written after this can't be one the answer had a chance to name.
  const askedAtMs = d.now()
  let raw: unknown
  try {
    // `only` lets the hub ask that one object; a hub from before the option ignores it, and the filter below still holds.
    raw = await settledAnswer(d.only === undefined ? d.hub.listConnections(scope) : d.hub.listConnections(scope, { only: d.only }))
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
  const unreadableIds = new Set<string>()
  let blind = false
  for (const entry of answer.data.value) {
    const parsed = HubConnectionSchema.safeParse(entry)
    if (parsed.success) {
      if (named.has(parsed.data.accountId)) continue
      if (d.only === undefined || parsed.data.accountId === d.only) listed.push(parsed.data)
      named.add(parsed.data.accountId)
      continue
    }
    const id = ConnectionIdSchema.safeParse((entry as { accountId?: unknown } | null)?.accountId)
    if (id.success) named.add(id.data)
    else blind = true
    // The hub names one it couldn't read (`unreadable`, its code); anything else is an answer that broke its shape.
    const code = (entry as { unreadable?: unknown } | null)?.unreadable
    if (id.success && typeof code === 'string' && (d.only === undefined || id.data === d.only)) unreadableIds.add(id.data)
    d.log({ event: 'tool_connection_unreadable', ...(id.success ? { accountId: id.data } : {}), ...(typeof code === 'string' && /^[a-z_]{1,40}$/.test(code) ? { code } : {}) })
  }
  listed.sort((a, b) => (a.accountId < b.accountId ? -1 : a.accountId > b.accountId ? 1 : 0))
  // The freshness stamp: after the hub answered.
  const nowMs = d.now()

  const [rowList, toolList, waitingList] = await Promise.all([
    all<ToolConnectionRow>(d.db, stmt('SELECT * FROM tool_connections')),
    all<ToolRow>(d.db, stmt('SELECT * FROM tool_connection_tools ORDER BY account_id, name')),
    all<{ tool: string }>(d.db, WAITING_TOOLS),
  ])
  const rows = new Map(rowList.map(r => [r.account_id, r] as const))
  const toolRows = new Map<string, ToolRow[]>()
  for (const t of toolList) {
    const list = toolRows.get(t.account_id) ?? []
    list.push(t)
    toolRows.set(t.account_id, list)
  }
  const waiting = new Set(waitingList.map(w => w.tool))
  const batches: { stmts: Stmt[]; withdraws: boolean }[] = []
  for (const c of listed) {
    const row = rows.get(c.accountId) ?? null
    // A write the statement would refuse runs nothing, its tools' statements included.
    if (row !== null && copyRefused(row, c, nowMs)) continue
    const stamp = writeStamp(d.requestId)
    const at = { actorId: SYSTEM_MEMBER_ID, requestId: d.requestId, nowMs, stamp }
    const tools = await toolStatements(c, toolRows.get(c.accountId) ?? [], at)
    const withdraws = c.tools.some(t => t.mode === 'read' && t.hidden === null && waiting.has(`${c.accountId}|${t.name}`))
    if (row !== null && sameFacts(row, c) && tools.length === 0 && !withdraws) continue
    batches.push({
      withdraws,
      stmts: [copyStmt(c, nowMs, stamp), ...tools, ...loginEndedNotice(c, row, at), ...(withdraws ? withdrawNowReads(c.accountId, at, { sql: LANDED, params: [c.accountId, stamp] }) : [])],
    })
  }
  if (!blind) {
    for (const row of rows.values()) {
      if (d.only !== undefined && row.account_id !== d.only) continue
      if (row.removed === null && !named.has(row.account_id)) batches.push({ withdraws: false, stmts: tombstoneBatch(row.account_id, 'absent', nowMs, writeStamp(d.requestId), askedAtMs) })
    }
  }
  const withdrawn: string[] = []
  for (const [n, { stmts, withdraws }] of batches.entries()) {
    await d.beforeBatch?.(n)
    const results = await runBatch(d.db, stmts)
    if (withdraws) withdrawn.push(...withdrawnOf(results).map(w => w.id))
  }
  return {
    ok: true, writes: batches.length, withdrawn,
    unreadable: [...unreadableIds].sort().map(accountId => ({ accountId, owner: rows.get(accountId)?.owner_known === 1 ? rows.get(accountId)!.owner : null })),
    listed: listed.map(hub => ({ hub, text: textOf(rows.get(hub.accountId), hub.slug), toolsLeftOut: rows.get(hub.accountId)?.tools_left_out === 1 })),
  }
}

const textOf = (row: ToolConnectionRow | undefined, slug: string): ConnectionText => (row ? { name: row.name, about: row.about } : { name: slug, about: '' })

/** Route 161's answer as the copy keeps it. */
const factsOfView = (v: ConnectionView): ConnectionFacts => ({
  accountId: v.accountId, slug: v.slug, generation: v.generation, policyRev: v.policyRev, transport: v.transport, path: v.path, connector: v.connector,
  trusted: v.trusted, paused: v.paused, state: v.state, list: v.list, owner: v.owner,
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
     * the hub answers again with the same record, writes none). Over a 'removed' tombstone only for a newer generation
     * (the slug prepared again after its remove); the facts only forward. A generation not prepared here before starts
     * with no own tokens (`connection_tokens`): any held are an older connection's under the name, whose tombstone never
     * reached the copy.
     */
    async prepared(view: ConnectionView, text: ConnectionText, at: At): Promise<void> {
      const c = factsOfView(view)
      const stamp = writeStamp(at.requestId)
      const cols = ['account_id', 'slug', 'name', 'about', ...FACT_COLUMNS, 'prepared_generation', 'req_id']
      await runBatch(db, [
        ...ownTokensGone(c.accountId, 'NOT EXISTS (SELECT 1 FROM tool_connections WHERE account_id = ? AND prepared_generation IS ?)', [c.accountId, c.generation]),
        stmt(
          `INSERT INTO tool_connections (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})
           ON CONFLICT (account_id) DO UPDATE SET name = excluded.name, about = excluded.about,
             ${freshFacts()}, removed = NULL, removed_at_ms = NULL,
             req_id = CASE WHEN tool_connections.prepared_generation IS excluded.prepared_generation THEN tool_connections.req_id ELSE excluded.req_id END,
             prepared_generation = excluded.prepared_generation, rev = tool_connections.rev + 1
           WHERE ${NOT_REMOVED_OR_NEWER}`,
          c.accountId, c.slug, text.name, text.about, ...factValues(c, at.nowMs), c.generation, stamp,
        ),
        line({ action: 'connection.prepared', accountId: c.accountId, transport: c.transport, path: c.path, generation: c.generation }, c.accountId, at, stamp),
      ])
    },

    /**
     * Route 163: the hub's answer after the change, the text that changed, and the line naming each changed part (none:
     * no line). One batch. The hub answered it live, so an 'absent' tombstone goes; a 'removed' one stays (nothing is
     * written) unless the hub's answer is a newer generation of the slug. The text and the line always land; the facts
     * only forward.
     */
    async changed(view: ConnectionView, text: Partial<ConnectionText>, parts: readonly ('name' | 'about' | 'settings')[], at: At): Promise<void> {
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
           ON CONFLICT (account_id) DO UPDATE SET ${set.join(', ')} WHERE ${NOT_REMOVED_OR_NEWER}`,
          c.accountId, c.slug, text.name ?? c.slug, text.about ?? '', ...factValues(c, at.nowMs), stamp,
        ),
        ...(parts.length > 0 ? [line({ action: 'connection.changed', accountId: c.accountId, changed: [...parts] }, c.accountId, at, stamp)] : []),
      ])
    },

    /**
     * Route 169: the hub took a confirm. Its `connection.tools_confirmed` line, counts by mode. Unguarded: no row is
     * written here (route 169 then syncs the connection, `refreshCopy`, which copies the tools), and a retried confirm is refused by the hub (its revision moved), so
     * it can't write a second line.
     */
    async toolsConfirmed(c: { accountId: string; generation: number; policyRev: number; read: number; write: number; ask: number; off: number }, at: At): Promise<void> {
      await runBatch(db, [line({ action: 'connection.tools_confirmed', ...c }, c.accountId, at, null)])
    },

    /**
     * Route 164: the hub flipped (or confirmed) trust. One batch: update the copy's `trusted` and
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
     * Route 166: a key or a hand-registered app was given, and how the hub's check ended. One line: who, which kind and
     * the outcome. Never the value, and no row changes (the next sync copies the state the hub holds).
     */
    async credentialGiven(accountId: string, kind: 'key' | 'client', outcome: ConnectOutcome, at: At): Promise<void> {
      await runBatch(db, [line({ action: 'connection.credential', accountId, kind, outcome }, accountId, at, null)])
    },

    /**
     * Route 171: the hub removed it. One batch: the tombstone at the hub's generation and the `connection.removed` line,
     * guarded on it; no copy row and a generation the hub holds gets a tombstone in its place, so two removals write one line (generation 0 keeps the line alone).
     */
    async removed(accountId: string, revoked: boolean, generation: number, at: At, retry = false): Promise<{ id: string }[]> {
      const args: AuditArgs = { action: 'connection.removed', accountId, revoked, ...(retry ? { retry: true as const } : {}) }
      if ((await this.get(accountId)) === null) {
        if (generation === 0) return withdrawnOf(await runBatch(db, [...ownTokensGone(accountId, '1', []), line(args, accountId, at, null), ...endsWith(accountId, at, null)]))
        const stamp = writeStamp(at.requestId)
        return withdrawnOf(await runBatch(db, [
          stmt(`INSERT INTO tool_connections (account_id, slug, name, about, transport, path, state, trusted, admin_may_sign_in, paused, generation, policy_rev, synced_at_ms, removed, removed_at_ms, req_id)
                VALUES (?, ?, ?, '', 'https', 'none', 'needs_review', 0, 0, 0, ?, 1, ?, 'removed', ?, ?)
                ON CONFLICT (account_id) DO UPDATE SET removed = excluded.removed, removed_at_ms = excluded.removed_at_ms, tools_left_out = 0, generation = max(tool_connections.generation, excluded.generation), req_id = excluded.req_id, rev = tool_connections.rev + 1
                WHERE tool_connections.removed IS NOT 'removed' AND (excluded.generation = 0 OR tool_connections.generation < excluded.generation)`,
            accountId, accountId.slice(4), accountId.slice(4), generation, at.nowMs, at.nowMs, stamp),
          stmt(`DELETE FROM tool_connection_tools WHERE account_id = ? AND EXISTS (${LANDED})`, accountId, accountId, stamp),
          ...ownTokensGone(accountId, `EXISTS (${LANDED})`, [accountId, stamp]),
          line(args, accountId, at, stamp),
          ...endsWith(accountId, at, { sql: LANDED, params: [accountId, stamp] }),
        ]))
      }
      const stamp = writeStamp(at.requestId)
      return withdrawnOf(await runBatch(db, [...tombstoneBatch(accountId, 'removed', at.nowMs, stamp, undefined, generation), line(args, accountId, at, stamp), ...endsWith(accountId, at, { sql: LANDED, params: [accountId, stamp] })]))
    },
  }
}

export type ToolConnectionStore = ReturnType<typeof toolConnectionStore>
