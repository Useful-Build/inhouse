// Stage 1 M2 (frozen by W0-A; M2-A fills the table, N9): one entry per write operation. The server types its table as
// `OperationTable` (each entry typed by its own key), so it and `WRITE_OPERATIONS` can't drift.
import type { z } from 'zod'
import type { WriteOperationKey } from '../../../shared/packs/installed.ts'
import type { ActionDetail } from '../../../shared/contract/actions.ts'
import type { ResolveFacts } from '../../permissions/types.ts'
import type { CardFactsView, FactsWanted } from '../detail.ts'

export type { WriteOperationKey }

/**
 * What an operation can do beyond its own record. Any flag set means an exact approval (N9). `unreviewed` (Stage 1 M4,
 * N46): a static flag for a tool no one at Inhouse reviewed (an MCP tool's write), whose effects can't be known; it
 * names guardrail `unreviewed`. False on every compiled operation.
 */
export interface Effects { money: boolean; customer: boolean; destructive: boolean; access: boolean; unreviewed: boolean }

/**
 * The tool an operation writes to: a compiled connector's account, or (Stage 1 M4, N46) a runtime connection, whose
 * account comes from `ResolveFacts.connections`, never from `accounts`. `inhouse`: no tool at all, a record Inhouse keeps.
 */
export type OperationConnector = 'shopify' | 'slack' | 'mcp' | 'inhouse'
/** The connectors with one fixed account each (`ResolveFacts.accounts`). */
export type AccountConnector = Exclude<OperationConnector, 'mcp' | 'inhouse'>

/**
 * A money amount in the shop's minor units (cents for USD, yen for JPY) and its ISO 4217 currency, upper case (N21).
 * Shown on the card, bound by the payload hash (it's in the arguments) and sent as it is.
 */
export interface MoneyAmount { minor: number; currency: string }

/** Stage 1 M3 (N24): a new grant's limits ("Always allow"), always under the ceiling. */
export interface GrantDefaults { perDay: number; unitsMax: number }

/**
 * Stage 1 M3 (N24): an operation's suggested limits. `grant`: a new grant's, or null for an operation no grant can cover
 * (any effect flag set, so every call is an exact approval; N24 leaves those blank). `ceiling`: what the ceiling page
 * suggests for a new row. Nothing is seeded from either.
 */
export interface OperationDefaults {
  grant: GrantDefaults | null
  ceiling: { perDayMax: number; unitsMax: number }
}

/** What every entry has, whatever it can do. */
export interface OperationBase<A> {
  key: WriteOperationKey
  /** The tool name the agent calls: 'shopify_order_tag_add', 'slack_channel_post'. */
  tool: string
  /** What the actions server lists. */
  description: string
  /**
   * Stage 1 M7-K (N77): what the operation does, in the system prompt's words (prompt/actions.ts, the acting line). Server
   * only: prompt text never goes into the shared data the browser bundles. A change is a prompt change (a new
   * SYSTEM_PROMPT_VERSION with eval results).
   */
  promptWords: string
  /** Strict. */
  args: z.ZodType<A>
  connector: OperationConnector
  /**
   * The permission scope, or the refusal `resolve` gives: `not_listed` (the channel or other target isn't one the brand
   * listed); Stage 1 M3-S2: `invalid_args` (an argument the brand's account can't take, such as a refund in another
   * currency than the shop's), `over_limit` (past a limit an Admin sets that isn't a count, such as the largest price drop or how long a discount code may last) and `account_unavailable` (the account lacks a fact the operation needs, such as the shop's
   * currency).
   */
  scope(a: A, f: ResolveFacts): ScopeOf | Promise<ScopeOf>
  /**
   * The limit an Admin sets that this call is past, beyond its units: `words` say it as it is now ("A new discount code can
   * take at most 50% off"), `ask` what to do about it where no Admin's change would help (a date that has passed). Null when
   * it's within. The waiting card and the yes read it (past-limit.ts).
   */
  pastLimit?(a: A, f: Pick<ResolveFacts, 'discounts' | 'nowMs'>): { words: string; ask?: string } | null
  /** Records the call touches: more than the ceiling's `bulk_threshold` is an exact approval (`bulk`). */
  records(a: A): number
  /** What the daily count and `units_max` count (orders, stock units, minor currency units, posts). */
  units(a: A): number
  /**
   * Stage 1 M3 (N21): what `units` counts, in the person's words: "orders", "stock units", "posts". A money operation's
   * units are the shop's minor currency units, shown through `amount` and the shop's currency, never by this label.
   */
  unitsLabel: string
  /**
   * Stage 1 M3 (N21, N22): how one call over the bulk threshold (or a multi-record call under a grant) splits into a
   * batch's items, one hub call each, in order. Each item is the operation's own arguments for one record (so the
   * strict `args`, `records`, `units` and the hub's own check apply to it unchanged), and the items' units add up to
   * the call's. Absent for an operation whose call is always one record. A call that joins a collecting batch is never
   * split: it is one item holding the whole call (at most `bulk_threshold` records), one hub call (`OutboxItemRow`).
   */
  items?(a: A): A[]
  /**
   * Stage 1 M3 (N21): one item's line on a batch card and in the full list: its destination and every material argument,
   * in server words ("Order 1042 (store-a): add “VIP” and “rush”"). Nothing a person approves may be cut from it.
   */
  itemLine(item: A, f: ResolveFacts): string
  /**
   * Stage 1 M3 (card details, #488): the store records a card of this call names, for the facts a person sees beside the
   * ids (detail.ts). Absent for an operation with none to read (a Slack post, a stock change).
   */
  facts?(a: A): FactsWanted
  /**
   * Stage 1 M3 (card details): the call's (or one item's) detail rows from the store's answer, or null when it didn't
   * answer for every id. Display only: never part of `card`, `itemLine` or anything else the agent reads.
   */
  detail?(a: A, f: CardFactsView): ActionDetail | null
  /**
   * What the store already says is wrong with this call, in the agent's words: it's then refused before a person is
   * asked, so nobody approves what couldn't go out. Null when nothing is. The send checks again.
   */
  problem?(a: A, f: CardFactsView): string | null
  /**
   * What only one step of a card may take, by name: each step is checked against the store as it is now, so a second one
   * can't see what the first will use up, and would fail after it went out.
   */
  oncePerCard?(a: A): string[]
  /** What the agent is told when a step takes what an earlier one took. Absent: the words for a refund's line or shipping. */
  oncePerCardRefusal?: string
  /**
   * Stage 1 M3 (#575): the quiet note a card shows when the store couldn't be read for this call ("Product names couldn't
   * be read."), in place of rows. Absent: no note (the card shows its ids only). The request goes ahead either way.
   */
  unreadNote?: string
  /**
   * Stage 1 M3-U (N33): one item as a row of the batch card and its full list: the record, the change and, where it has
   * one, its amount or quantity. Server words; the item's `line` stays the full form. Every operation that coalesces
   * defines it (operations.test.ts).
   */
  itemRow?(item: A): { ref: string; change: string; amount?: string }
  /**
   * Stage 1 M3-U: the rows' column heads, in the person's words, for an operation whose batch shows as a table (its rows
   * carry quantities or money: stock). Left out, the batch is a plain list, whatever its rows carry.
   */
  rowHeads?: { ref: string; change: string; amount: string }
  /**
   * Stage 1 M3-U (N33): a batch card's title, what happens with its count ("Tag 450 orders as “VIP”"). `same` is an item's
   * arguments when every item of the batch has the same value at `titleKey` (a JSON path, such as the tags), else null.
   */
  batchTitle?(c: { records: number; units: number }, same: A | null): string
  titleKey?: string
  /** M2: no automatic resend. */
  idempotent: false
  /**
   * Set on a change that affects a customer (`effects.customer`, so an exact approval every time) without telling them:
   * its card and Settings don't say it reaches them. Never changes who approves it or how.
   */
  customerNotTold?: true
  /** It puts a hold on an order, or releases one; its args name the order as `orderId`. Today never says a held order is done. */
  holdsOrder?: 'place' | 'release'
  /**
   * How two waiting cards of this operation are like requests (like.ts). `record`: the argument that names what a call is
   * for ("orderIds"); every other argument must be the same. `what`: those others in words, so two groups never read the
   * same. Absent: this operation's cards are never like another's.
   */
  like?: { record: string; what(a: A): string }
  /** Server words only. */
  card(a: A, f: ResolveFacts): { title: string; lines: string[] }
  /**
   * Stage 2 A4: what "Always allow" on this call's card covers, in server words (operations.test.ts: every operation a
   * grant can cover defines it). The card adds the real daily limit (card.ts `alwaysCoversText`).
   */
  always?(a: A, f: ResolveFacts): AlwaysWords
  /**
   * Stage 2 A4: where a grant applies, in the Permissions list's words, from the arguments of the card that made it
   * (`permission_grants.source_action`), for an operation whose scope key names nothing a person can read (the tag
   * set's digest). Absent: the shop, or the channel.
   */
  grantWhere?(shop: string, a: A): string
  /**
   * Stage 2 A4 (review round 1): the scope calls collect under, when coarser than the grant's (a tag call: its shop, its
   * tags aside), so calls on many tag sets share one collecting card and the chat's caps still bound them. Absent: the
   * scope itself. Never what a grant covers.
   */
  collectScope?(scope: Readonly<Record<string, string>>): Record<string, string>
}

/** A scope, or the refusal `resolve` gives. */
export type ScopeOf = Record<string, string> | { refuse: 'not_listed' | 'invalid_args' | 'account_unavailable' | 'over_limit'; detail?: string }

/** A noun for one and for more than one: "unit", "units". */
export interface Noun { one: string; many: string }

/**
 * Stage 2 A4: "Always allow" in words, without its limits: `what` it covers ("tagging orders “VIP”"), the noun of its
 * daily count where the words don't already name it (`unit`: units for stock), the noun of its largest single call where
 * a call can hold more than one (`perCall`: orders, units), and a sentence after (`note`: "Other tags still ask."). The
 * card puts them together with the limits: "tagging orders “VIP”, up to 50 a day, 5 orders at a time. Other tags still
 * ask."
 */
export interface AlwaysWords { what: string; unit?: Noun; perCall?: Noun; note?: string }

/** Neither money nor a destructive effect, and reviewed. */
type Harmless = Effects & { money: false; destructive: false; unreviewed: false }

/**
 * Stage 1 M3 (section 0, N21, N22, N25): what an operation's effects and approver force, checked by the compiler (and
 * again over the table in operations.test.ts). Money, destructive and admin-only (`memberMay: false`) operations never
 * coalesce, so no batch ever needs an admin and none moves money; money defines `amount`; destructive isn't reversible;
 * money and destructive name no grant defaults.
 *
 * - `memberMay`: false means a member's call is an exact card for any active admin (N25, M3-X).
 * - `coalesces` (N22): whether calls of this kind may collect into one batch card (a 6th waiting card, or a call past its
 *   grant's count). When false, the 6th waiting card of the kind in a chat is refused `too_many_waiting`.
 * - `amount` (N21): a money operation's amount, shown, bound and sent.
 * - Stage 1 M4 (N46): an `unreviewed` operation is admins only, exact only and never a batch (`UnreviewedClass`).
 *
 * These are the classes of a reviewed operation (a compiled one, on an account connector).
 */
type ReviewedClass<A> =
  | { effects: Harmless; memberMay: true; reversible: boolean; coalesces: boolean; amount?: undefined; defaults: OperationDefaults }
  | { effects: Harmless; memberMay: false; reversible: boolean; coalesces: false; amount?: undefined; defaults: OperationDefaults }
  | { effects: Effects & { money: true; destructive: false; unreviewed: false }; memberMay: boolean; reversible: boolean; coalesces: false; amount(a: A, f: ResolveFacts): MoneyAmount; defaults: OperationDefaults & { grant: null } }
  | { effects: Effects & { money: false; destructive: true; unreviewed: false }; memberMay: boolean; reversible: false; coalesces: false; amount?: undefined; defaults: OperationDefaults & { grant: null } }
  | { effects: Effects & { money: true; destructive: true; unreviewed: false }; memberMay: boolean; reversible: false; coalesces: false; amount(a: A, f: ResolveFacts): MoneyAmount; defaults: OperationDefaults & { grant: null } }
/**
 * A reviewed operation's row on the ceiling page: `pageLine`, its line there in plain words (api/ceiling-store.ts; the
 * page's own, where `description` is the agent's), beside its suggested `defaults`.
 */
type OnTheCeiling = { pageLine: string }
// Stage 1 M4 (N46): an unreviewed tool's write (`mcp.tool.call`, M4-W2). Its only flag is `unreviewed` (nothing about
// the tool is known, so no other effect is claimed or needed), only admins approve it, it never collects into a batch,
// no grant covers it, and it isn't reversible. It has no ceiling row, so no page line and no suggested ceiling: the
// tool's own mode and an OK for each call govern it.
type UnreviewedClass =
  { effects: Effects & { money: false; customer: false; destructive: false; access: false; unreviewed: true }; memberMay: false; reversible: false; coalesces: false; amount?: undefined; defaults: { grant: null; ceiling?: undefined }; pageLine?: undefined }

/**
 * A purchase order kept in Inhouse: the money flag makes every call an exact approval no grant covers. Nothing leaves
 * Inhouse, so a member may approve it, and closing the order takes it back. It has no ceiling row, so no page line.
 */
type OwnClass<A> =
  { effects: Effects & { money: true; customer: false; destructive: false; access: false; unreviewed: false }; memberMay: true; reversible: true; coalesces: false; amount(a: A, f: ResolveFacts): MoneyAmount; defaults: { grant: null; ceiling?: undefined }; pageLine?: undefined }

/** The connector goes with the class: a reviewed operation writes to an account connector, an unreviewed one to `mcp`, never the other way. */
export type OperationClass<A> = (ReviewedClass<A> & OnTheCeiling & { connector: AccountConnector }) | (UnreviewedClass & { connector: 'mcp' }) | (OwnClass<A> & { connector: 'inhouse' })

export type OperationEntry<A = unknown> = OperationBase<A> & OperationClass<A>

/** One entry per operation, each under its own key (`entry.key` is its record key). */
export type OperationTable = { readonly [K in WriteOperationKey]: OperationEntry & { key: K } }

/** Whether an operation has a row on the ceiling and a connected account behind it: neither a connected tool's write nor Inhouse's own has. */
export const onCeiling = (e: { connector: OperationConnector }): e is { connector: AccountConnector } => e.connector !== 'mcp' && e.connector !== 'inhouse'
