// An action the agent proposed, as its card shows it, and the person's answers to it.
// The card's words (`title`, `lines`, `result`, `lapsed`) are the server's own. `can` is for display only: the answering
// update itself checks who may answer. An approved action goes out at once: there's no hold to count down.
import { z } from 'zod'
import { InstantSchema } from './common.ts'
import { ChatIdSchema } from './chat-ids.ts'
import { MemberIdSchema } from './members.ts'
import { DefHashSchema, ServerToolNameSchema } from './connections.ts'
import { cleanOwnWords } from '../question-answers.ts'
import { SPEND_MAKES } from '../spend.ts'
import { GuardrailSchema, PermissionIdSchema, RowIfRevSchema, WriteToolRefSchema } from './permissions.ts'

/** An outbox action's id: `ac_` + 128 random bits (`a_` is an Activity line's). */
export const ActionIdSchema = z.string().regex(/^ac_[A-Za-z0-9_-]{22}$/)

/** The outbox row's state (`outbox_actions.state`). */
export const ActionStateSchema = z.enum(['waiting', 'approved', 'sending', 'sent', 'failed', 'needs_check', 'undone', 'denied', 'withdrawn', 'expired'])
export type ActionState = z.infer<typeof ActionStateSchema>

/** `ask`: Allow once, Always allow or No. `exact`: Approve or No (a guardrail applies; never Always allow). */
export const ActionKindSchema = z.enum(['ask', 'exact'])
export type ActionKind = z.infer<typeof ActionKindSchema>

/**
 * Who answers the card. `person`: the one approver the row names (the asker, for an ordinary card). `admins`:
 * any active admin, first answer wins (an operation a member may not approve, such as a refund). Single actions only:
 * a batch is always `person` (money and destructive operations never collect into one).
 */
export const ActionApproverKindSchema = z.enum(['person', 'admins'])
export type ActionApproverKind = z.infer<typeof ActionApproverKindSchema>

/** The most items one batch holds (the ceiling's `batch_max` is 1 to this). */
export const BATCH_ITEMS_MAX = 500
/** How many of a batch's item lines the card itself carries; the rest page through the items route. */
export const BATCH_FIRST_LINES = 10

// ---------- Card details: who and how much, beside the ids ----------

/** Text of at most `max` code points, as the server cuts it (server/outbox/detail.ts `cardText`): `.max` counts an emoji as two. */
const cutText = (max: number) => z.string().refine(s => [...s].length <= max, `at most ${max} code points`)

/** The longest text a detail row holds, in code points (cleaned and cut by the server, server/outbox/detail.ts). */
export const DETAIL_TEXT_MAX = { order: 40, customer: 80, product: 120, sku: 64 } as const

/**
 * One row of what a card or an item is about, read from the connected store when the agent asked (display only: the
 * agent never sees these). `ref` is always there; each other field only when the store answered it:
 * - `order`: the order's name as the shop shows it ("#3901"); `customer`: its customer's name ("Alex Moore");
 * - `amount`: the money that matters, already formatted ("$642.10": the order's total, or a refund's amount) with its
 *   ISO 4217 `currency`;
 * - `product`: a draft-order line's product and variant ("Linen shirt, M"), its `sku` and `quantity`; on a "Payment 1" row,
 *   the payment a refund goes back to ("Gift card"), its share in `amount`;
 * - `notFound`: the store has no such order or product now (deleted, or the id is wrong): show the id and say so.
 * The text is the store's, cleaned: no control or bidi characters, no links, no markup, cut to `DETAIL_TEXT_MAX`.
 */
export const ActionDetailRowSchema = z.object({
  /** What the ids say, in server words ("Order 9001", "Variant 7001"): always there, so a row stands on its own. */
  ref: z.string().max(60),
  order: cutText(DETAIL_TEXT_MAX.order).optional(),
  customer: cutText(DETAIL_TEXT_MAX.customer).optional(),
  amount: z.string().max(40).optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  product: cutText(DETAIL_TEXT_MAX.product).optional(),
  sku: cutText(DETAIL_TEXT_MAX.sku).optional(),
  quantity: z.number().int().min(1).optional(),
  notFound: z.literal(true).optional(),
}).strict()
export type ActionDetailRow = z.infer<typeof ActionDetailRowSchema>

/** The most rows a card's details hold. */
export const ACTION_DETAIL_ROWS_MAX = 100
/**
 * A card's or an item's detail rows, in the order of its ids: one per order (a tag call, a refund), or one per line (a
 * draft order). Absent when nothing was read and the operation has nothing to say about it. `note`: server words
 * for a card whose facts couldn't be read ("Product names couldn't be read.") or whose order the write app can't reach, or for what a person has to know of them (a
 * refund someone has to pay by hand), shown quietly under any rows. Rows, a note or both, never neither.
 */
export const ActionDetailSchema = z.object({
  rows: z.array(ActionDetailRowSchema).max(ACTION_DETAIL_ROWS_MAX),
  note: z.string().max(120).optional(),
}).strict().refine(d => d.rows.length > 0 || d.note !== undefined, { message: 'rows or a note', path: ['rows'] })
export type ActionDetail = z.infer<typeof ActionDetailSchema>
/**
 * One item as a row of the batch card and its full list, in server words: the record it changes
 * (`ref`, "#3901"), the change ("add VIP"), and its amount or quantity when it has one ("+20", "$24.90"). Nothing a
 * person approves is cut from the item's `line`; the row is its short form.
 */
export const ActionItemRowSchema = z.object({ ref: z.string(), change: z.string(), amount: z.string().optional() })
export type ActionItemRow = z.infer<typeof ActionItemRowSchema>

/** The rows' column heads, in the person's words ("Item", "Where", "Stock"), for rows with amounts. */
export const ActionItemHeadsSchema = z.object({ ref: z.string(), change: z.string(), amount: z.string() })

/**
 * A batch card's list, as the card holds it. `itemCount` is the tip (the items on the card now);
 * `firstLines` the first 10 items' lines (destination and material arguments, server words); `totals` sum items 1 to
 * `itemCount` in the person's words ("120 orders", "+2,400 stock units"). `amount` is a money total already formatted by
 * the server ("$24.90 (USD)"); a batch never moves money today, so it's set by no operation yet.
 */
export const ActionBatchSchema = z.object({
  /** 0 only for a batch whose every item moved to a new card before any was sent (the old card lapses in place). */
  itemCount: z.number().int().min(0).max(BATCH_ITEMS_MAX),
  firstLines: z.array(z.string()).max(BATCH_FIRST_LINES),
  /** The same first items as rows. */
  firstRows: z.array(ActionItemRowSchema).max(BATCH_FIRST_LINES),
  /**
   * The rows' column heads, set only for an operation whose rows are a table (stock and money: the amounts in their own
   * column, the total in the header). Absent, the rows are a plain list.
   */
  heads: ActionItemHeadsSchema.optional(),
  totals: z.object({
    records: z.number().int().min(0),
    units: z.number().int().min(0),
    unitsLabel: z.string(),
    amount: z.string().optional(),
  }),
  /**
   * The first lines' details, one per entry of `firstLines` in the same order (null where an
   * item has none). Absent on a card built before details existed.
   */
  firstDetails: z.array(ActionDetailSchema.nullable()).max(BATCH_FIRST_LINES).optional(),
  /**
   * How many of the items didn't go out, set only when some failed (a batch that ended `sent` with failures says so here,
   * so a client can keep its card in view without reading the full list). Absent: none failed.
   */
  failedCount: z.number().int().min(1).max(BATCH_ITEMS_MAX).optional(),
  /** How many of a `sent` batch's items never ran because it was stopped first. Never counted in `failedCount`: those were tried and refused. */
  notRunCount: z.number().int().min(1).max(BATCH_ITEMS_MAX).optional(),
})

/** How much of a quote's own text a card keeps, in code points. */
export const SPEND_TEXT_MAX = { what: 300, model: 80 } as const
/**
 * A spend, from the tool's own quote (or, with none, from the call's own arguments): outside text, cleaned and capped,
 * shown as plain values and never as the app's words. `price` only while the quote still stands: past `until` a waiting
 * card must not show it. Without one, `quote` says why when there was a quote: `old`, it was used or is out of date;
 * `lost`, the call names a quote the server holds no answer for. `maybe`: the call may spend and isn't sure to: no
 * review says the tool spends and the call carries what reads as a quote's id, or the review says it only may.
 */
export const ActionSpendSchema = z.object({
  makes: z.enum(SPEND_MAKES),
  what: cutText(SPEND_TEXT_MAX.what).optional(),
  model: cutText(SPEND_TEXT_MAX.model).optional(),
  count: z.number().int().min(1).optional(),
  price: z.object({ credits: z.number().min(0), balance: z.number().min(0).optional(), after: z.number().min(0).optional(), until: InstantSchema }).strict().optional(),
  quote: z.enum(['old', 'lost']).optional(),
  maybe: z.literal(true).optional(),
}).strict()

/**
 * One step of a whole fix, as its card shows it. `waiting`: the card waits for its answer. `queued`: approved, behind the
 * steps before it. `sending`: on its way out. `done`: it did what was approved, or the store was already that way.
 * `failed`: it didn't, or not all of it did (`partDone`). `needs_check`: a person says what became of it, or that they've seen which part was done (`partDone`). `not_run`: it never went out.
 */
export const ActionStepStateSchema = z.enum(['waiting', 'queued', 'sending', 'done', 'failed', 'needs_check', 'not_run'])
export type ActionStepState = z.infer<typeof ActionStepStateSchema>

export const ActionStepSchema = z.object({
  /** Its place, from 1. The steps run in this order, one at a time. */
  n: z.number().int().min(1),
  /** The step's own action: what `resolve` and `items` take for this step, `resolve` with this `rev`. Never the card's answer. */
  id: ActionIdSchema,
  rev: z.number().int().min(1),
  state: ActionStepStateSchema,
  title: z.string(),
  /** Every detail that goes out, in server words (a batch's first items; `batch` says how many there are). */
  lines: z.array(z.string()),
  /** The step in one line, for a list. */
  summary: z.string(),
  tool: WriteToolRefSchema,
  records: z.number().int().min(0),
  reachesCustomer: z.boolean(),
  reversible: z.boolean(),
  guardrail: GuardrailSchema.optional(),
  /** Beside guardrail `unreviewed`: Inhouse reviewed this connected tool, so it asks by its level and the card doesn't say nobody reviewed it. Absent: not reviewed, or a card from before. */
  reviewed: z.literal(true).optional(),
  batch: ActionBatchSchema.optional(),
  detail: ActionDetailSchema.optional(),
  /** What came of it, in server words, once it ran. */
  result: z.string().optional(),
  /**
   * Only part of the step was done, and `result` says which: `needs_check` until a person has seen it (`resolve` takes `sent`
   * alone; for a batch, on each such item), `failed` from then on, never `done`. A batch some of whose items went out and
   * others didn't is so from its end, with nothing to see first. The steps behind it never run.
   */
  partDone: z.literal(true).optional(),
  /** Why it didn't run, in server words, when it was stopped rather than declined. */
  lapsed: z.string().optional(),
  /** This viewer may say whether this unclear step went out. */
  canResolve: z.boolean(),
  /** A batch going out whose unsent items this viewer may stop: `stop` takes this step's `id` and `rev`. */
  canStop: z.literal(true).optional(),
})
export type ActionStep = z.infer<typeof ActionStepSchema>

/** The steps of a whole fix on one card, in order, and how many are in each state now. `failed` and `unclear` include a step that was only partly done. `notRun` counts those that never went out, whatever stopped them. */
export const ActionStepsSchema = z.object({
  items: z.array(ActionStepSchema).min(1).max(BATCH_FIRST_LINES),
  counts: z.object({ done: z.number().int().min(0), failed: z.number().int().min(0), unclear: z.number().int().min(0), notRun: z.number().int().min(0) }),
})

export const ActionCardSchema = z.object({
  id: ActionIdSchema,
  rev: z.number().int().min(1),
  kind: ActionKindSchema,
  state: ActionStateSchema,
  title: z.string(),
  lines: z.array(z.string()),
  tool: WriteToolRefSchema,
  records: z.number().int().min(0),
  /** The customer is contacted or sees it. False beside guardrail `customer` when it only affects them (an order's hold). */
  reachesCustomer: z.boolean(),
  reversible: z.boolean(),
  guardrail: GuardrailSchema.optional(),
  /** As a step's. */
  reviewed: z.literal(true).optional(),
  /** Null for a viewer who may not open the chat (an admin in Approvals). */
  chatId: ChatIdSchema.nullable(),
  /** Its task's thread is in a Slack channel, where everyone reads what comes of the answer. */
  inChannel: z.literal(true).optional(),
  askedBy: MemberIdSchema,
  askedAt: InstantSchema,
  /** When the hold ends and the send may start (an approved action). */
  sendAt: InstantSchema.optional(),
  /** The server's clock when it built the card. */
  serverNow: InstantSchema,
  /** The outcome in server words (sent, with the safe ref, or for a connected tool its connection's name; or the failure). */
  result: z.string().optional(),
  /** A connected tool's call that went out and whose tool answered with an error: `sent`, never sent again, and not a success. */
  toolError: z.literal(true).optional(),
  /**
   * Only part of the action was done, and `result` says which. While it needs a check the person can only say they've seen
   * it (`resolveAction` takes `sent` alone); after that it's `sent`, and still not a success. A call that also had an
   * unclear order has it once a person said whether that one went out, `sent` or `failed` as they said.
   */
  partDone: z.literal(true).optional(),
  /** Why an approval lapsed, in server words (paused, the account changed, the grant was removed); while `sending`, that the rest of it was stopped. */
  lapsed: z.string().optional(),
  /**
   * A declined card whose approver asked for a change: what they asked for, in their own words.
   * Text, never markup. Only for a viewer who may answer the card or who asked for it: absent for any other Admin.
   */
  changeNote: z.string().optional(),
  /**
   * The permission the action ran under ("Always allow"), so "Stop allowing this" names that one. Only for
   * a viewer who may remove it (its holder, the asker, or an admin).
   */
  permissionId: PermissionIdSchema.optional(),
  /**
   * `withdraw`: the asker may take back a card someone else answers (an admins card).
   * `stopRest`: a bulk change is going out with items still unsent, and this viewer asked for it or approved it. On a whole
   * fix, one of its steps is that (`canStop`).
   */
  can: z.object({
    allowOnce: z.boolean(), alwaysAllow: z.boolean(), approve: z.boolean(), deny: z.boolean(), undo: z.boolean(), resolve: z.boolean(), withdraw: z.boolean(), stopRest: z.boolean().optional(),
  }),
  /** Offer Always allow first: this person said Allow once 3 times for this operation and scope in 30 days. */
  nudgeAlways: z.boolean(),
  /**
   * What "Always allow" covers, in server words, the line above the card's buttons after "Always allow
   * covers": "tagging orders VIP, up to 50 a day. Other tags still ask." The daily limit is the real one (the grant's
   * under the ceiling). Set on an ask card of an operation a grant can cover.
   */
  alwaysCovers: z.string().optional(),
  /**
   * A routine's ask card: its Always allow is "Always allow for this routine", a grant for that routine only
   * (other routines and chats still ask; a new instruction ends it). Absent on every other card.
   */
  alwaysForRoutine: z.literal(true).optional(),
  /**
   * Only on the card an answer returns, when "Always allow for this routine" made no permission because the
   * routine's instruction changed since the card was made: the answer stood as Allow once, and the routine asks again.
   */
  routineChanged: z.literal(true).optional(),
  /**
   * A routine's card: the routine whose run drafted it ("From Weekly sales report, today 7:30 AM") and when that run
   * started (else was due), and, only for a viewer who may read that run (the routine principal's chat, read through
   * route 175), the run's chat to open it. Absent on every other card.
   */
  routineRun: z.object({ routineId: z.string().min(1), routineName: z.string(), runChatId: z.string().min(1).optional(), runAt: InstantSchema.optional() }).optional(),
  /** A change that went ahead with nobody asked (an Always allow, or a tool set to On): it was never a card to approve. */
  unasked: z.literal(true).optional(),
  /** Set only for a batch (one action with an item list). */
  batch: ActionBatchSchema.optional(),
  /**
   * Set only for a whole fix: its ordered steps, answered together. The card's own `state` is then the group's (`sending`
   * until the last step ends, `sent` when every step is done, `failed` when some went out and not all of it is done), its
   * `rev` moves with any step, and its answer names how many steps were shown (`steps` in the answer).
   */
  steps: ActionStepsSchema.optional(),
  /** A single action's detail rows (a batch's are its items'). */
  detail: ActionDetailSchema.optional(),
  /**
   * A connected tool's card on Needs approval (guardrail `unreviewed`), for an Admin who may approve it: the tool's own name
   * and the definition the card was made for, so "Always allow this tool" sets that tool's level (route 169), never a grant.
   */
  levelTool: z.object({ name: ServerToolNameSchema, defHash: DefHashSchema }).strict().optional(),
  /**
   * A connected tool's call in plain words, for Activity only (shared/plain-tool-call.ts): Activity says the card's own
   * `title`, and this one's only where that holds the tool's id. `reads`: its name says it only reads, so Activity leaves it out. `result`: a
   * sent call's outcome, the card's own ("Sent."). Absent on every other card.
   */
  plain: z.object({ title: z.string(), reads: z.boolean(), result: z.string().optional() }).strict().optional(),
  /**
   * A line said first on a card, over its inputs. The server sends none: a connected tool's card says its call only as
   * its title and `lines`. The client fills it for a whole fix's opened step (its summary) and for the demo's card
   * drafted with a change.
   */
  says: z.string().optional(),
  /** What a connected tool's call that spends makes and costs. Absent on a call that doesn't spend, and on a card stored before. */
  spend: ActionSpendSchema.optional(),
  /**
   * A connected tool's call that moves real money, not credits, so it has no `spend`. Beside `spend` and not in it: that
   * schema is strict, so a tab still on an older build would refuse every card in the list; here it drops the field.
   */
  movesMoney: z.literal(true).optional(),
  /** Beside `movesMoney`: the call itself moves nothing, but the service bills the account for running it. A field of its own for the same reason. */
  billedToRun: z.literal(true).optional(),
  /** A purchase order's products, for its table (`lines` says the same as text). Costs in the currency's minor units. `deliveryDays`: its day counts from the approval (shared/purchase-order.ts). */
  purchaseOrder: z.object({
    supplier: z.string(), currency: z.string().regex(/^[A-Z]{3}$/), expectedOn: z.iso.date(), deliveryDays: z.number().int().min(1).optional(),
    lines: z.array(z.object({ sku: z.string().nullable(), title: z.string(), quantity: z.number().int().min(1), unitCost: z.number().int().min(1) })).min(1),
  }).optional(),
  /**
   * Waiting cards with the same `key` ask for the same change on another record, so one answer may go to each of them
   * (Approvals' groups). Only on a card this viewer can answer that needn't be answered alone (shared/alone.ts), never on
   * one in doubt. `records`: what this card is for; two cards for one record never share an answer, or its stock would be
   * added twice on one yes. `what`: the change in server words ("tagging orders “Wholesale”").
   */
  like: z.object({ key: z.string().min(1), records: z.array(z.string().min(1)).min(1), what: z.string().min(1) }).optional(),
  /** Who answers it. */
  approverKind: ActionApproverKindSchema,
  /** Whom a waiting card waits for, in server words ("an admin"), for a viewer who can't answer it. */
  waitingFor: z.string().optional(),
})
export type ActionCard = z.infer<typeof ActionCardSchema>

/** `actions(filter)`: the cards this person may see, newest first, narrowed to some states or one chat. */
export const ActionFilterSchema = z.object({
  states: z.array(ActionStateSchema).min(1).max(10).optional(),
  chatId: ChatIdSchema.optional(),
}).strict()
export type ActionFilter = z.infer<typeof ActionFilterSchema>

export const ActionsListSchema = z.object({ items: z.array(ActionCardSchema) })
export type ActionsList = z.infer<typeof ActionsListSchema>

/** `once` and `always` answer an `ask` card, `approve` an `exact` one; `deny` either. */
export const ActionChoiceSchema = z.enum(['once', 'always', 'approve', 'deny'])
export type ActionChoice = z.infer<typeof ActionChoiceSchema>

/**
 * What a batch answer says it saw. `upTo`: the items it covers, 1 to `upTo` (at most the tip
 * when it answers); `totals`: those items' records and units as the card showed them. The server refuses the answer
 * (`totals_changed`) when they don't match the stored items 1 to `upTo`. Required for a batch, for Approve and No
 * alike, refused for a single action (the server checks which the row is). Either way, items after `upTo` (added while
 * the card was open) move to a new collecting card that needs its own answer: a No covers only what it saw.
 */
export const ActionAnswerTotalsSchema = z.object({ records: z.number().int().min(0), units: z.number().int().min(0) }).strict()
export type ActionAnswerTotals = z.infer<typeof ActionAnswerTotalsSchema>

/**
 * Where the person answered: the card in its chat, or the Approvals page. Accepted and ignored since approvals stopped
 * holding (2026-12-11): a tab opened before that release still sends it, and the answer's schema is strict.
 */
export const AnswerFromSchema = z.enum(['chat', 'approvals'])
export type AnswerFrom = z.infer<typeof AnswerFromSchema>

/**
 * `POST /api/actions/:id/answer`. `upTo` and `totals` come together or not at all. `changeNote`: with `deny` only, what the
 * approver wants changed, already clean (shared/question-answers.ts `ownWords`, at most `QUESTION_ANSWER_MAX_CHARS`): the
 * card is declined, and the agent drafts it again with that change as a new card. `steps`: how many steps the card showed,
 * required to answer a whole fix (one answer covers them all, against `ifRev`) and refused for any other card, so a client
 * that doesn't show the steps can't approve them.
 */
export const AnswerActionInputSchema = z.object({
  choice: ActionChoiceSchema,
  ifRev: RowIfRevSchema,
  upTo: z.number().int().min(1).max(BATCH_ITEMS_MAX).optional(),
  totals: ActionAnswerTotalsSchema.optional(),
  steps: z.number().int().min(1).max(BATCH_FIRST_LINES).optional(),
  from: AnswerFromSchema.optional(),
  changeNote: z.string().refine(cleanOwnWords, { message: 'Empty, too long, or with hidden characters or spaces at either end' }).optional(),
}).strict().refine(a => (a.upTo === undefined) === (a.totals === undefined), { message: 'upTo and totals come together', path: ['totals'] })
  .refine(a => a.changeNote === undefined || a.choice === 'deny', { message: 'A change note goes with deny only', path: ['changeNote'] })

/** What a person says about a "Needs a check" action. */
export const ActionResolutionSchema = z.enum(['sent', 'failed'])
export type ActionResolution = z.infer<typeof ActionResolutionSchema>

/**
 * `resolveAction(id, ifRev, outcome)`: `needs_check` to `sent` or `failed`. `item`: a batch's unclear
 * items are resolved one at a time, by position; the batch ends `sent` or `failed` once none is unclear. Required for a
 * batch, refused for a single action.
 */
export const ResolveActionInputSchema = z.object({
  outcome: ActionResolutionSchema,
  ifRev: RowIfRevSchema,
  item: z.number().int().min(1).max(BATCH_ITEMS_MAX).optional(),
}).strict()

/** The asker takes back a waiting card (`can.withdraw`). */
export const WithdrawActionInputSchema = z.object({ ifRev: RowIfRevSchema }).strict()

/** Someone stops the rest of a bulk change going out (`can.stopRest`): the card's `id` and `rev`, or on a whole fix its step's (`canStop`). */
export const StopActionInputSchema = z.object({ ifRev: RowIfRevSchema }).strict()

// ---------- A batch's items ----------

/**
 * One item's state (`outbox_items.state`): `pending` until its claim; `sending` while its hub call runs; then `sent`,
 * `failed` or `needs_check`; `withdrawn` when it can never be approved (the asker removed, the chat deleted). An item
 * moved to a new card keeps its id and is `pending` there.
 */
export const ActionItemStateSchema = z.enum(['pending', 'sending', 'sent', 'failed', 'needs_check', 'withdrawn'])
export type ActionItemState = z.infer<typeof ActionItemStateSchema>

/** One item as the full list shows it: its position in the batch, its line (server words) and its outcome. */
export const ActionItemSchema = z.object({
  n: z.number().int().min(1).max(BATCH_ITEMS_MAX),
  line: z.string(),
  /** Its short form as a row. */
  row: ActionItemRowSchema,
  state: ActionItemStateSchema,
  /** The outcome in server words, once it has one (sent with its safe ref, or the failure). */
  result: z.string().optional(),
  /**
   * Only part of the item was done, and `result` says which. While it needs a check the person can only say they've seen it
   * (`resolve` takes `sent` alone), whatever its batch's other items still need; it stays set after that.
   */
  partDone: z.literal(true).optional(),
  /** The item's detail rows ("#3901 · Alex Moore · $642.10"). */
  detail: ActionDetailSchema.optional(),
})
export type ActionItem = z.infer<typeof ActionItemSchema>

/** Items per page of `GET /api/actions/:id/items`. */
export const ACTION_ITEMS_PAGE = 100

/** `GET /api/actions/:id/items?after=n`: items after position `n` (0 for the first page), arriving as query text. */
export const ActionItemsQuerySchema = z.object({ after: z.coerce.number().int().min(0).max(BATCH_ITEMS_MAX).default(0) }).strict()

/** One page of a batch's items, in order. `next`: the `after` for the next page; absent on the last. */
export const ActionItemsPageSchema = z.object({
  items: z.array(ActionItemSchema).max(ACTION_ITEMS_PAGE),
  next: z.number().int().min(1).max(BATCH_ITEMS_MAX).optional(),
})
export type ActionItemsPage = z.infer<typeof ActionItemsPageSchema>
