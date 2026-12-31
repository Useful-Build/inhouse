// What `request` reads before it resolves and decides (N9, N10): the brand's connected accounts, its listed Slack
// channels, the ceiling, the grants that might cover the action and the "Allow once" count. D1 holds the account's
// generation (`connector_accounts.connected_at_ms`, the hub's own date copied in by M2-D's sync) and the Shopify write
// store's handle (`connector_accounts.shop`, likewise); the hub's SignIn state holds its pause and label, so those come
// through `hubAccounts` (the caller's binding; N12: the hub checks them again at the send).
import { OTHERS_READ } from '../slack/shared.ts'
import { all, first, stmt } from '../db/sql.ts'
import { memberHolder } from '../permissions/decide.ts'
import { MEMBERS_APPROVE_OPERATION, membersApproveTools } from '../permissions/members-approve.ts'
import { NUDGE_WINDOW_MS, OWN_ACCOUNT } from '../permissions/policy.ts'
import type { CeilingFacts, CeilingOperationKey, ConnectedAccountFacts, ConnectionFacts, DecideCtx, DecideFacts, GrantFacts, Resolved, ResolveFacts, WriteOperationKey } from '../permissions/types.ts'
import { DISCOUNT_DAYS_SETTING, DISCOUNT_USES_SETTING, discountLimits } from '../../shared/contract/settings-table.ts'
import { isCeilingOperation } from '../../shared/packs/installed.ts'
import { knownZone } from '../routines/brand.ts'
import { DEFAULT_TZ } from '../usage/month.ts'
import type { CardFactsAsk, CardFactsReader, CardFactsView } from './detail.ts'
import type { TakeQuote } from './spend.ts'
import { largestPriceDrop } from './sql.ts'
import { OPERATIONS } from './operations/index.ts'
import type { OperationConnector, OperationEntry } from './operations/types.ts'

/**
 * The hub's fixed account ids. Shopify's is fixed; Slack's is the brand's Slack connection (`mcp:<slug>`, open-tools T3b),
 * which the hub names in its accounts answer (connector `slack`), so it is read from there (`HubAccountFacts`).
 */
export const ACCOUNT_IDS = { shopify: 'shopify:store' } as const

/**
 * What the hub says about one account now: which built-in connector it carries, paused (or not active, which refuses
 * the same way), and the label a person reads. The shop handle and the generation are D1's (`connector_accounts`),
 * copied from the hub by M2-D's sync.
 */
export interface HubAccountFacts { accountId: string; connector: 'shopify' | 'slack'; paused: boolean; label: string }

const CONNECTOR_NAMES = { shopify: 'Shopify', slack: 'Slack' } as const

/** What the agent reads when a write is refused because its tool is switched off for the message. */
export function switchedOffText(connector: keyof typeof CONNECTOR_NAMES): string {
  if (connector === 'slack') return 'Slack is switched off for this message in the task’s tools, so nothing was asked or posted to Slack.'
  const name = CONNECTOR_NAMES[connector]
  return `${name} is switched off in this task, so nothing was asked or sent to ${name}.`
}

/**
 * The compiled connectors whose account the person switched off for the run's message (`connectionsOff`, the run's
 * grant). The hub is asked only when some connection is off.
 */
export async function connectorsSwitchedOff(
  hubAccounts: () => Promise<readonly HubAccountFacts[]>, off: readonly string[] | undefined,
): Promise<ReadonlySet<OperationConnector>> {
  if (off === undefined || off.length === 0) return new Set()
  return new Set((await hubAccounts()).filter(h => off.includes(h.accountId)).map(h => h.connector))
}

/**
 * Why `operation` is refused for this run: its connector's account is switched off for the message, or null when it
 * isn't. A runtime connection's tool (`mcp`) is switched off by its own account, where its tools are listed.
 */
export async function operationSwitchedOff(
  operation: WriteOperationKey, hubAccounts: () => Promise<readonly HubAccountFacts[]>, off: readonly string[] | undefined,
): Promise<string | null> {
  const connector = OPERATIONS[operation].connector
  if (connector === 'mcp' || connector === 'inhouse') return null
  return (await connectorsSwitchedOff(hubAccounts, off)).has(connector) ? switchedOffText(connector) : null
}

export interface OutboxFacts {
  resolveFacts(nowMs: number): Promise<ResolveFacts>
  decideFacts(r: Resolved, ctx: DecideCtx): Promise<DecideFacts>
  /**
   * Stage 1 M3 (card details, #488): what the card shows beside the ids, read from the store (detail.ts); null when the
   * caller has no reader (absent) or the store didn't answer. Display only.
   */
  cardFacts?(req: CardFactsAsk): Promise<CardFactsView | null>
  /** The quote a connected tool's call stands for, marked used (spend.ts). Absent: every spend's price is unknown. */
  takeQuote?: TakeQuote
}

/** The brand's time zone (`g:tz`), for the day a use counts toward (N10). A stored value no runtime knows throws. */
export async function brandTimeZone(db: D1Database): Promise<string> {
  const row = await first<{ value_json: string }>(db, stmt("SELECT value_json FROM settings WHERE owner = 'brand' AND key = 'g:tz'"))
  if (!row) return DEFAULT_TZ
  const v: unknown = JSON.parse(row.value_json)
  if (v === null) return DEFAULT_TZ
  if (typeof v !== 'string' || !knownZone(v)) throw new Error('outbox: the brand time zone is not one this runtime knows')
  return v
}

/** The brand's limits on a new discount code now. With no ceiling row the operation is off, and refused for that. */
export async function discountLimitsNow(db: D1Database): Promise<ResolveFacts['discounts']> {
  const [ceiling, rows] = await Promise.all([
    first<{ units_max: number }>(db, stmt("SELECT units_max FROM permission_ceiling WHERE operation = 'shopify.discount.create'")),
    all<{ key: string; value_json: string }>(db, stmt("SELECT key, value_json FROM settings WHERE owner = 'brand' AND key IN (?, ?)", DISCOUNT_USES_SETTING, DISCOUNT_DAYS_SETTING)),
  ])
  return { percentMax: ceiling?.units_max ?? 100, ...discountLimits(Object.fromEntries(rows.map(r => [r.key, JSON.parse(r.value_json) as unknown]))) }
}

type AccountRow = { account_id: string; last_state: string; connected_at_ms: number | null; disconnected_at_ms: number | null; shop: string | null; currency: string | null }
type CeilingRow = {
  operation: string; enabled: number; per_day_max: number; lowered_rev: number; units_max: number; bulk_threshold: number; batch_max: number; rev: number
}
type GrantRow = {
  id: string; holder: string; account_id: string; account_gen: number; operation: WriteOperationKey; scope_key: string; per_day: number; units_max: number
  policy_rev: number; granted_role: 'member' | 'admin'; ceiling_rev: number; revoked_at_ms: number | null
  routine_id: string | null; instruction_sha: string | null
}

/** A routine grant's instruction digest; one without it is a bug (never read as a person's grant). */
const shaOf = (g: GrantRow): string => {
  if (g.instruction_sha === null) throw new Error(`outbox: routine grant ${g.id} has no instruction digest`)
  return g.instruction_sha
}

const DEFAULT_LABEL = { shopify: 'Shopify', slack: 'Slack' } as const

function accountFacts(connector: 'shopify' | 'slack', row: AccountRow | undefined, hub: HubAccountFacts | undefined): ConnectedAccountFacts | null {
  if (!row) return null
  // Connected now: the last state says so and no disconnect came after the connect (claim-guard.ts checks the same).
  const connected = row.last_state === 'connected' && row.connected_at_ms !== null
    && (row.disconnected_at_ms === null || row.disconnected_at_ms < row.connected_at_ms)
  return {
    accountId: row.account_id,
    connectedAtMs: row.connected_at_ms,
    connected,
    // An account the hub didn't name is treated as paused: refused, never assumed open.
    paused: hub ? hub.paused : true,
    label: hub?.label ?? DEFAULT_LABEL[connector],
    shop: connector === 'shopify' ? row.shop : null,
    // Stage 1 M3-S2: the write store's currency, copied from the hub like the handle (0790).
    currency: connector === 'shopify' ? row.currency : null,
  }
}

/**
 * Stage 1 M4-W2 (N46): `connections` reads the runtime connections and their confirmed write tools from the hub now
 * (BrandAgent's `writeTools`, ConnectGateway.listWriteTools). Left out (every caller but the actions route), there are
 * none, so a connection's write is refused (`account_unavailable`).
 */
export function outboxFacts(d: {
  db: D1Database; hubAccounts: () => Promise<readonly HubAccountFacts[]>; cardFacts?: CardFactsReader; connections?: () => Promise<readonly ConnectionFacts[]>; takeQuote?: TakeQuote
}): OutboxFacts {
  const { db } = d
  return {
    ...(d.cardFacts ? { cardFacts: d.cardFacts } : {}),
    ...(d.takeQuote ? { takeQuote: d.takeQuote } : {}),

    async resolveFacts(nowMs) {
      // The hub's word first: reading it copies the hub's connection date and shop into `connector_accounts` (M2-D), so
      // the rows are read only after that write, never beside it (the first request after a connect would see the old row).
      const hub = await d.hubAccounts()
      // Slack's account is whichever connection the hub names as the brand's Slack now (none: Slack isn't connected).
      const slackId = hub.find(h => h.connector === 'slack')?.accountId ?? null
      const ids = [ACCOUNT_IDS.shopify, ...(slackId !== null ? [slackId] : [])]
      const [rows, channels, connections, priceDrop, discounts] = await Promise.all([
        all<AccountRow>(db, stmt(`SELECT account_id, last_state, connected_at_ms, disconnected_at_ms, shop, currency FROM connector_accounts WHERE account_id IN (${ids.map(() => '?').join(', ')})`, ...ids)),
        all<{ channel_id: string; name: string }>(db, stmt('SELECT channel_id, name FROM notify_channels WHERE removed_at_ms IS NULL ORDER BY channel_id')),
        d.connections ? d.connections() : Promise.resolve([] as readonly ConnectionFacts[]),
        largestPriceDrop(db),
        discountLimitsNow(db),
      ])
      const row = (id: string) => rows.find(r => r.account_id === id)
      const hubOf = (id: string) => hub.find(h => h.accountId === id)
      return {
        nowMs,
        accounts: {
          shopify: accountFacts('shopify', row(ACCOUNT_IDS.shopify), hubOf(ACCOUNT_IDS.shopify)),
          slack: slackId !== null ? accountFacts('slack', row(slackId), hubOf(slackId)) : null,
        },
        listedChannels: channels.map(c => ({ id: c.channel_id, name: c.name })),
        // Stage 1 M4-W2 (N46): the hub's word on the runtime connections now, never the D1 copy.
        connections,
        largestPriceDrop: priceDrop,
        discounts,
      }
    },

    async decideFacts(r, ctx) {
      const holders = ctx.asker ? [memberHolder(ctx.asker.memberId), 'brand'] : ['brand']
      const [ceilings, grants, once, marked] = await Promise.all([
        all<CeilingRow>(db, stmt('SELECT operation, enabled, per_day_max, lowered_rev, units_max, bulk_threshold, batch_max, rev FROM permission_ceiling')),
        // What a person always allows is for work only they steer. In a task others read, others' words are in it too, so it asks.
        all<GrantRow>(db, stmt(
          `SELECT id, holder, account_id, account_gen, operation, scope_key, per_day, units_max, policy_rev, granted_role, ceiling_rev, revoked_at_ms,
             routine_id, instruction_sha
           FROM permission_grants WHERE revoked_at_ms IS NULL AND operation = ? AND account_id = ? AND holder IN (${holders.map(() => '?').join(', ')}) AND (holder = 'brand' OR NOT ${OTHERS_READ})`,
          r.operation, r.accountId, ...holders, ctx.chatId,
        )),
        // "Allow once" answers: an `ask` card this member approved for this operation and scope, with no grant.
        ctx.asker
          ? first<{ n: number }>(db, stmt(
            `SELECT COUNT(*) AS n FROM outbox_actions WHERE asked_by = ? AND approved_by = ? AND operation = ? AND scope_key = ?
               AND verdict = 'ask' AND grant_id IS NULL AND approved_at_ms >= ?`,
            ctx.asker.memberId, ctx.asker.memberId, r.operation, r.scopeKey, ctx.nowMs - NUDGE_WINDOW_MS,
          ))
          : Promise.resolve({ n: 0 }),
        // "Members can use changes": the marked tools, read now, and only for the one operation that reads them.
        r.operation === MEMBERS_APPROVE_OPERATION ? membersApproveTools(db) : Promise.resolve(null),
      ])
      const ceiling: Partial<Record<CeilingOperationKey, CeilingFacts>> = {}
      for (const c of ceilings) {
        // Only the operations on the ceiling: a stale row for the connected tools' write (it has none) is never a fact.
        if (!isCeilingOperation(c.operation)) continue
        ceiling[c.operation] = {
          enabled: c.enabled === 1, perDayMax: c.per_day_max, loweredRev: c.lowered_rev, unitsMax: c.units_max, bulkThreshold: c.bulk_threshold,
          batchMax: c.batch_max, rev: c.rev,
        }
      }
      return {
        ceiling,
        grants: grants.map((g): GrantFacts => ({
          id: g.id, holder: g.holder, accountId: g.account_id, accountGen: g.account_gen, operation: g.operation, scopeKey: g.scope_key,
          perDay: g.per_day, unitsMax: g.units_max, policyRev: g.policy_rev, grantedRole: g.granted_role, ceilingRev: g.ceiling_rev,
          revokedAtMs: g.revoked_at_ms,
          // Stage 2 S-41: a routine grant's routine and instruction digest (both set together, 0895).
          routine: g.routine_id === null ? null : { id: g.routine_id, instructionSha: shaOf(g) },
        })),
        allowOnceCount: once?.n ?? 0,
        membersApprove: marked,
      }
    },
  }
}

/**
 * Stage 1 M3 (card details, #488): the store's facts for a call whose operation names any (its orders, its draft lines'
 * variants, its discount code), read from the write store the action is for; null when it names none or the store didn't answer.
 */
export async function cardFactsFor(facts: OutboxFacts, entry: OperationEntry, r: Resolved, shop: string | null): Promise<CardFactsView | null> {
  if (!facts.cardFacts || !entry.facts || !(entry.detail || entry.problem) || entry.connector !== 'shopify' || shop === null || r.accountId !== ACCOUNT_IDS.shopify) return null
  const wanted = entry.facts(r.args)
  if (wanted.orderIds.length === 0 && wanted.variantIds.length === 0 && wanted.stock === undefined && wanted.discountCode === undefined) return null
  return facts.cardFacts({ accountId: ACCOUNT_IDS.shopify, expect: { connectedAtMs: r.accountGen, shop }, ...wanted })
}

/** The account a resolved call writes to, as its card names it; null when the operation has none now. A connection's has no store to read facts from. */
export function accountOf(entry: OperationEntry, r: Resolved, rf: ResolveFacts): { label: string; shop: string | null } | null {
  if (entry.connector === 'inhouse') return { label: OWN_ACCOUNT.label, shop: null }
  if (entry.connector !== 'mcp') return rf.accounts[entry.connector]
  const c = rf.connections.find(x => x.accountId === r.accountId)
  return c ? { label: c.label, shop: null } : null
}
