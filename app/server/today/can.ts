// What the button on each of Today's cards can do for this viewer, from facts already stored: the hub's own record of
// each connection and of the permissions the store gave (which it renews itself), the Shopify account's row and pause,
// the actions' limits, the changes already sent, and the newest answer of one that was tried. A fact nobody has
// makes the answer unknown (null): the card then says nothing about it, rather than a guess.
import { z } from 'zod'
import { adminNames, doOrAsk } from '../../shared/admins.ts'
import { HOLD_ORDERS, KIND_ACTIONS, LEFT_LABEL } from '../../shared/contract/today-actions.ts'
import type { KindAction, KindNeed } from '../../shared/contract/today-actions.ts'
import { CHECK_TOOL_NAMES, PROBLEM_KINDS } from '../../shared/contract/today-kinds.ts'
import type { CheckTool, ProblemKey } from '../../shared/contract/today-kinds.ts'
import { SOURCES_MAX, StoredTodayItemSchema } from '../../shared/contract/today.ts'
import type { StoredTodayItem, TodayCan } from '../../shared/contract/today.ts'
import { operationData } from '../../shared/packs/installed.ts'
import { plainAnswer } from '../../shared/rpc-answer.ts'
import { turnOnTool } from '../../shared/turn-on-tool.ts'
import type { ConnectGateway } from '../../hub/index/contract.ts'
import { connectorAccountStore } from '../db/connector-accounts.ts'
import { all, first, stmt } from '../db/sql.ts'
import { HubConnectionSchema } from '../db/tool-connections.ts'
import type { HubConnection } from '../db/tool-connections.ts'
import { ACCOUNT_IDS } from '../outbox/facts.ts'
import { hashId } from '../routines/keys.ts'
import { safeError } from '../safe-error.ts'
import { RESTOCKED_KIND, restocksSent, stopRows, stoppedNames, unitsRestocked } from './stopped.ts'
import type { Restock, Restocked, StopRow } from './stopped.ts'

type StepKey = Extract<TodayCan, { mode: 'needs_setup' }>['step']['key']
/** The one thing in the way: what someone must do, as the end of "Ask Sam to ...". */
interface Step { key: StepKey; tool: CheckTool; action: string }

export interface CanFacts {
  /** The Shopify account's row; null when none was ever written, which says nothing about the connection. */
  shopify: { connected: boolean; paused: boolean; writes: boolean } | null
  /** The built-in changes an Admin allowed. */
  allowed: ReadonlySet<string>
  /** The permissions the store has given the write app, as the hub says now. Null: it doesn't know, or an older hub. */
  scopes: readonly string[] | null
  /** Only while `scopes` is null: by built-in change, the Shopify permission its newest try was refused for. */
  missing: ReadonlyMap<string, string>
  /** The tools connected by address that this viewer's task could use. Null: the hub couldn't say. */
  connections: readonly HubConnection[] | null
  /** The hub listed a connection it couldn't read, so a tool that isn't in `connections` may still be connected. */
  unreadable: boolean
  /** Null for an Admin, who takes the step themselves; else who a Member asks. */
  admins: readonly string[] | null
}

/** What a card gives `cansOf`: its problem, its next step and the records it lists. */
export interface CanCard { kind: ProblemKey; next: string; sources: StoredTodayItem['sources'] }

/** The step that adds a permission, as the end of "Ask Sam to ...". */
const addPermission = (scope: string) => `add the ${scope} permission to Inhouse’s write app in Shopify and approve it for the store`

const step = (key: StepKey, tool: CheckTool, action: string): Step => ({ key, tool, action })

/** `person`: the agent can't do this one, a person can. `unknown`: a fact it turns on isn't stored. */
type Verdict = Step | 'ok' | 'person' | 'unknown'

/** Whether a connection can be used at all. */
function usable(c: HubConnection, tool: CheckTool): Step | 'ok' | 'unknown' {
  const name = CHECK_TOOL_NAMES[tool]
  if (c.paused) return step('resume', tool, `resume ${name} in Plugins > Connectors`)
  switch (c.state) {
    case 'live': return 'ok'
    case 'waiting_signin': case 'waiting_key': return step('connect', tool, `finish connecting ${name}`)
    case 'sign_in_again': case 'needs_key': return step('reconnect', tool, `reconnect ${name}`)
    case 'needs_review': return step('tools', tool, `review what ${name} may do in Plugins > Connectors`)
    // The tool itself is down: no step of anyone's here brings it back.
    case 'unavailable': return 'unknown'
  }
}

/** Through several connections of one tool, the best answer: one that works, else a step someone can take. */
const best = (of: readonly Verdict[]): Verdict =>
  of.find(v => v === 'ok') ?? of.find(v => typeof v === 'object') ?? of.find(v => v === 'unknown') ?? 'person'

/** `use` over each of the viewer's connections of `tool`; `none` when it isn't connected. */
function through(f: CanFacts, tool: CheckTool, none: Verdict, use: (c: HubConnection) => Verdict): Verdict {
  if (f.connections === null) return 'unknown'
  const mine = f.connections.filter(c => c.logo === tool)
  if (mine.length === 0) return f.unreadable ? 'unknown' : none
  return best(mine.map(c => { const u = usable(c, tool); return u === 'ok' ? use(c) : u }))
}

const connect = (tool: CheckTool): Step => step('connect', tool, `connect ${CHECK_TOOL_NAMES[tool]}`)

function readable(f: CanFacts, tool: CheckTool): Verdict {
  if (tool !== 'shopify') return through(f, tool, connect(tool), () => 'ok')
  // The check that made the card read the store, and no disconnect or pause was ever written.
  if (f.shopify === null) return 'ok'
  if (!f.shopify.connected) return step('reconnect', tool, 'reconnect Shopify')
  return f.shopify.paused ? step('resume', tool, 'resume Shopify in Plugins > Connectors') : 'ok'
}

/** `reads`: the kind's tools. What it read from another of them goes into the write, which takes trust. */
function able(f: CanFacts, need: KindNeed, reads: readonly CheckTool[]): Verdict {
  if (need.by === 'reading') return 'ok'
  if (need.by === 'person') return 'person'
  if (need.by === 'operation') {
    if (!f.allowed.has(need.operation)) return step('allow', 'shopify', `allow “${operationData(need.operation).title}” in Plugins > Connectors > Shopify > Permissions`)
    if (f.shopify === null) return 'unknown'
    if (!f.shopify.writes) return step('write_app', 'shopify', 'have Inhouse’s write app set up for the store')
    const scope = f.scopes === null ? f.missing.get(need.operation) : f.scopes.includes(need.scope) ? undefined : need.scope
    return scope === undefined ? 'ok' : step('permission', 'shopify', addPermission(scope))
  }
  const { tool, names } = need
  return through(f, tool, need.orCopy ? 'person' : connect(tool), c => {
    const has = c.tools.filter(t => names.includes(t.name) && t.hidden !== 'gone' && t.hidden !== 'rejected')
    // A complete list without the tool: this account can't do it, whatever is switched on.
    if (has.length === 0) return c.list?.complete === true ? 'person' : 'unknown'
    if (!has.some(t => (t.mode === 'write' || t.mode === 'ask') && t.hidden === null)) return step('tools', tool, turnOnTool(need, { name: has[0]!.name, title: has[0]!.title ?? null }))
    if (!c.trusted && reads.some(t => t !== tool)) return step('trust', tool, `share your other tools’ data with ${CHECK_TOOL_NAMES[tool]} in Plugins > Connectors`)
    return 'ok'
  })
}

/** What the button on a card of this kind can do, or null when a fact it turns on isn't known. `action`: what it does, when that isn't the kind's own. */
export function canDo(kind: ProblemKey, f: CanFacts, { label, need }: Pick<KindAction, 'label' | 'need'> = KIND_ACTIONS[kind]): TodayCan | null {
  const reads = PROBLEM_KINDS[kind].tools
  const verdicts = [...reads.map(t => readable(f, t)), able(f, need, reads)]
  const blocked = verdicts.find(v => typeof v === 'object')
  if (blocked !== undefined) {
    return { mode: 'needs_setup', label, step: { key: blocked.key, tool: blocked.tool, by: f.admins === null ? 'you' : 'admin', text: `${doOrAsk(f.admins, blocked.action)}.` } }
  }
  if (verdicts.includes('unknown')) return null
  return { mode: verdicts.includes('person') ? 'guide' : 'agent', label }
}

/** Past this many, the card's own list names them. */
const NAMED_MAX = 3
const nameList = new Intl.ListFormat('en-GB', { type: 'conjunction' })

/**
 * What a card says once all it lists was stopped, or null. A list that is full may leave out a record that wasn't, so
 * nothing is said of it.
 */
export function stoppedText(card: CanCard, rows: readonly StopRow[]): string | null {
  const { need, stop } = KIND_ACTIONS[card.kind]
  if (stop === undefined || need.by !== 'operation' || card.sources.length === 0 || card.sources.length >= SOURCES_MAX) return null
  const stopped = stoppedNames(rows, need.operation, stop.undo)
  const names = [...new Set(card.sources.map(s => s.n.trim()))]
  if (!names.every(n => stopped.has(n))) return null
  return `${stop.was} on ${names.length > NAMED_MAX ? 'everything listed here' : nameList.format(names)}. What’s left is to ${stop.left}.`
}

/** The change that stops a kind's problem and the one that undoes it, where it has them. */
const stopOf = (kind: ProblemKey): { stop: string; undo: string }[] => {
  const { need, stop } = KIND_ACTIONS[kind]
  return need.by === 'operation' && stop !== undefined ? [{ stop: need.operation, undo: stop.undo }] : []
}

const NONE_RESTOCKED: Restocked = { added: 0, unclear: 0 }

/** What a card's button can do: its kind's, unless what that would stop was stopped already. `restocked`: the units earlier fixes of these returns added to stock. */
export function cardCan(card: CanCard, f: CanFacts, rows: readonly StopRow[], restocked = NONE_RESTOCKED): TodayCan | null {
  const stopped = stoppedText(card, rows)
  const can = stopped === null ? canDo(card.kind, f) : canDo(card.kind, f, { label: LEFT_LABEL, need: { by: 'reading' } })
  if (can?.mode !== 'agent') return can
  const { added, unclear } = restocked
  if (card.kind === RESTOCKED_KIND && added + unclear > 0) {
    const units = (n: number) => `${n} ${n === 1 ? 'unit' : 'units'} to stock in a fix of this`
    const said = added === 0 ? `may have added ${units(unclear)}` : `already added ${units(added)}${unclear === 0 ? '' : `, and may have added ${unclear} more`}`
    return { ...can, text: `Inhouse ${said}. Shopify keeps listing those returns, and processing one puts its units in stock again. For units already added, process the return in Shopify without restocking.` }
  }
  // Tagging still works, so a missing permission to hold is said, and stops nothing.
  const { scopes } = f
  const noHold = KIND_ACTIONS[card.kind].holds === true && f.allowed.has(HOLD_ORDERS.operation) && scopes !== null && !HOLD_ORDERS.scopes.some(s => scopes.includes(s))
  if (stopped === null && !noHold) return can
  const said = stopped ?? `${card.next.replace(/\.$/, '')}.`
  return { ...can, text: noHold ? `${said} Orders can’t be put on hold yet. ${doOrAsk(f.admins, addPermission(HOLD_ORDERS.scopes[0]))}.` : said }
}

/**
 * How long a refusal for a missing permission is believed: the store's owner can add the permission in Shopify, and
 * nothing tells Inhouse until the next change goes out.
 */
const REFUSAL_BELIEVED_MS = 86_400_000

/** By built-in change, the permission its newest try (a batch's items too) was refused for. One sent since clears it. Of two refused at one time, the first made (`rowid`) speaks. */
async function missingPermissions(db: D1Database, operations: readonly string[], sinceMs: number): Promise<Map<string, string>> {
  const rows = await all<{ operation: string; scope: string | null }>(db, stmt(
    `SELECT operation, scope FROM (
       SELECT a.operation, a.state, COALESCE(json_extract(a.result_json, '$.missingScope'), json_extract(a.result_json, '$.part.missingScope')) AS scope, a.updated_at_ms AS at_ms, a.rowid AS made FROM outbox_actions a
         WHERE a.kind = 'single' AND a.updated_at_ms > ?1 AND a.operation IN (SELECT value FROM json_each(?2))
       UNION ALL
       SELECT a.operation, i.state, COALESCE(json_extract(i.result_json, '$.missingScope'), json_extract(i.result_json, '$.part.missingScope')), a.updated_at_ms, a.rowid FROM outbox_actions a JOIN outbox_items i ON i.action_id = a.id
         WHERE a.kind = 'batch' AND a.updated_at_ms > ?1 AND a.operation IN (SELECT value FROM json_each(?2)))
     WHERE state = 'sent' OR scope IS NOT NULL ORDER BY at_ms DESC, scope IS NOT NULL, made`, sinceMs, JSON.stringify(operations)))
  const newest = new Map<string, string | null>()
  for (const r of rows) if (!newest.has(r.operation)) newest.set(r.operation, r.scope)
  return new Map([...newest].flatMap(([o, scope]) => (scope === null ? [] : [[o, scope] as const])))
}

/** The connections this viewer's own task could use: everyone's and theirs. A hub that can't answer leaves Today open. */
async function connectionsFor(hub: Pick<ConnectGateway, 'listConnections'> | undefined, viewerId: string | null, nowMs: number): Promise<Pick<CanFacts, 'connections' | 'unreadable'>> {
  if (hub === undefined) return { connections: null, unreadable: false }
  try {
    const answer = plainAnswer(await hub.listConnections({ kind: 'server', job: 'today', requestId: await hashId('tcn_', `${viewerId}|${nowMs}`) }))
    if (!answer.ok) throw new Error(`the hub's connection list failed (${answer.error.code})`)
    const read = answer.value.map(e => HubConnectionSchema.safeParse(e))
    return {
      connections: read.flatMap(p => (p.success && (p.data.owner === null || p.data.owner === viewerId) ? [p.data] : [])),
      unreadable: read.some(p => !p.success),
    }
  } catch (err) {
    console.error({ event: 'today_can_hub_failed', error: safeError(err) })
    return { connections: null, unreadable: false }
  }
}

const AccountsSchema = z.array(z.object({ accountId: z.string(), writeScopes: z.array(z.string()).optional() }))

/** The permissions the store gave the write app, in the hub's words; null when it doesn't say or can't answer. */
async function grantedScopes(hub: Pick<ConnectGateway, 'listAccounts'> | undefined, nowMs: number): Promise<string[] | null> {
  if (hub === undefined) return null
  try {
    const answer = plainAnswer(await hub.listAccounts({ kind: 'server', job: 'today', requestId: await hashId('tcs_', String(nowMs)) }))
    if (!answer.ok) throw new Error(`the hub's account list failed (${answer.error.code})`)
    return AccountsSchema.parse(answer.value).find(a => a.accountId === ACCOUNT_IDS.shopify)?.writeScopes ?? null
  } catch (err) {
    console.error({ event: 'today_can_scopes_failed', error: safeError(err) })
    return null
  }
}

/** The first names a Member asks. */
export const askableAdmins = async (db: D1Database): Promise<string[]> => adminNames(await all<{ name: string; role: 'admin'; status: 'active' }>(db, stmt(
  "SELECT name, role, status FROM members WHERE kind = 'person' AND role = 'admin' AND status = 'active' AND name IS NOT NULL ORDER BY id",
)))

/** What the button on each card can do, by card id. A card whose answer isn't known is left out. */
export async function cansOf(
  { db, hub, accounts }: { db: D1Database; hub?: Pick<ConnectGateway, 'listConnections'> | undefined; accounts?: Pick<ConnectGateway, 'listAccounts'> | undefined },
  cards: ReadonlyMap<string, CanCard>, viewer: { id: string | null; admin: boolean }, nowMs: number,
): Promise<Record<string, TodayCan>> {
  if (cards.size === 0) return {}
  const kinds = [...new Set([...cards.values()].map(c => c.kind))]
  const operations = kinds.flatMap(k => { const { need } = KIND_ACTIONS[k]; return need.by === 'operation' ? [need.operation] : [] })
  const [row, pauses, allowed, listed, admins, scopes] = await Promise.all([
    first<{ last_state: string; connected_at_ms: number | null; disconnected_at_ms: number | null; shop: string | null }>(db, stmt('SELECT last_state, connected_at_ms, disconnected_at_ms, shop FROM connector_accounts WHERE account_id = ?', ACCOUNT_IDS.shopify)),
    connectorAccountStore({ db }).lastPauses(),
    all<{ operation: string }>(db, stmt('SELECT operation FROM permission_ceiling WHERE enabled = 1')),
    connectionsFor(hub, viewer.id, nowMs),
    viewer.admin ? null : askableAdmins(db),
    operations.length === 0 ? null : grantedScopes(accounts, nowMs),
  ])
  const facts: CanFacts = {
    shopify: row && {
      connected: row.last_state === 'connected' && row.connected_at_ms !== null && (row.disconnected_at_ms === null || row.disconnected_at_ms < row.connected_at_ms),
      paused: Object.hasOwn(pauses, ACCOUNT_IDS.shopify),
      // The hub's own word at the start of any turn that may change something: no store named, no write app.
      writes: row.shop !== null,
    },
    allowed: new Set(allowed.map(c => c.operation)),
    scopes,
    missing: operations.length === 0 || scopes !== null ? new Map() : await missingPermissions(db, operations, Math.max(nowMs - REFUSAL_BELIEVED_MS, row?.connected_at_ms ?? 0)),
    ...listed,
    admins,
  }
  const stops = kinds.flatMap(stopOf)
  const shop = row?.shop ?? null
  const rows = stops.length === 0 || shop === null ? [] : await stopRows(db, stops, shop, nowMs)
  const restocked = shop === null || !kinds.includes(RESTOCKED_KIND) ? NONE_RESTOCKED : unitsRestocked(await restocksSent(db, shop, nowMs))
  return Object.fromEntries([...cards].flatMap(([id, card]) => { const can = cardCan(card, facts, rows, restocked); return can ? [[id, can]] : [] }))
}

/** Whether all a stored card lists was stopped already, as the card itself says it: a fix's first message says so too. */
export async function stopWasSent(db: D1Database, { kind, itemId }: { kind: ProblemKey; itemId: string }, nowMs: number): Promise<boolean> {
  const stops = stopOf(kind)
  if (stops.length === 0) return false
  const row = await first<{ item_json: string; shop: string | null }>(db, stmt(
    'SELECT item_json, (SELECT shop FROM connector_accounts WHERE account_id = ?) AS shop FROM today_items WHERE id = ?', ACCOUNT_IDS.shopify, itemId))
  if (row === null || row.shop === null) return false
  return stoppedText({ ...StoredTodayItemSchema.parse(JSON.parse(row.item_json)), kind }, await stopRows(db, stops, row.shop, nowMs)) !== null
}

/** The restocks earlier fixes of this kind sent, for a new fix's first message; none for a kind that restocks nothing. */
export async function restocksBefore(db: D1Database, kind: ProblemKey, nowMs: number): Promise<Restock[]> {
  if (kind !== RESTOCKED_KIND) return []
  const row = await first<{ shop: string | null }>(db, stmt('SELECT shop FROM connector_accounts WHERE account_id = ?', ACCOUNT_IDS.shopify))
  return row === null || row.shop === null ? [] : restocksSent(db, row.shop, nowMs)
}
