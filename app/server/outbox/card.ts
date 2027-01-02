// An outbox row as its card shows it (N15, N18): server words only, `can` for display (the answering update checks who
// may answer itself). The asker sees the card with its chat; an admin sees another person's card's facts, never the
// chat (`chatId: null`), and may resolve a "Needs a check".
// Stage 1 M3-X (N25): an admins card (`approver_kind = 'admins'`) is any active admin's to answer: its member asker sees
// it in their chat waiting for an admin (`waitingFor`) and may withdraw it, never answer it; admins see its facts in
// Approvals, never the chat.
import type { ActionCard, ActionDetail, ActionKind, ActionState } from '../../shared/contract/actions.ts'
import { ActionCardSchema } from '../../shared/contract/actions.ts'
import type { MemberRole } from '../../shared/contract/members.ts'
import { CONNECTED_TOOL_OPERATION, OWN_OPERATION } from '../../shared/packs/installed.ts'
import { plainToolCall } from '../../shared/plain-tool-call.ts'
import { operationEntry } from './operations/index.ts'
import { PurchaseOrderArgsSchema } from './operations/purchase-order-create.ts'
import type { AlwaysWords, Noun } from './operations/types.ts'
import { all, stmt } from '../db/sql.ts'
import type { OutboxActionRow, OutboxItemRow } from './types.ts'
import { SWITCH_APPROVER } from '../permissions/policy.ts'
import type { ResolveFacts } from '../permissions/types.ts'
import { likeOf } from './like.ts'
import { hasOwnLimit, offText, pastOwnLimit } from './past-limit.ts'
import { batchSummaries, storedDetail } from './batch/rows.ts'
import { groupCard } from './group/card.ts'
import { stepsOf } from './group/read.ts'
import type { BatchSummary } from './batch/rows.ts'
import { cardSpend } from './spend.ts'
import type { StoredSpend } from './spend.ts'
import { batchMovedText, batchTitle, failedText, DAY_PASSED, dropTooDeepText, LAPSE_TEXT, LIMIT_RAISED_TEXT, REST_STOPPED_TEXT, needsCheckText, NO_NAMES, NOW_READS_TEXT, nowReads, ORDER_DAY_PASSED_TEXT, ORDER_FAILED_TEXT, ORDER_MADE_TEXT, ORDER_NEEDS_CHECK_TEXT, orderNamesOf, partDoneText, SENT_TEXT, sentText, WAITING_FOR_ADMIN, WITHDRAWN_TEXT } from './words.ts'
import type { OrderNames } from './words.ts'
import { discountLimitsNow, largestPriceDrop } from './sql.ts'
import type { LapseReason } from './sql.ts'
import { readByOthers } from '../slack/shared.ts'
import { fixChatsOf } from '../today/fixes.ts'
import { mayReadRunChat, runsOfChats } from '../routines/run-access.ts'
import type { RunOfChat } from '../routines/run-access.ts'

/**
 * What the request stored for the card (`card_json`): the operation's own words, the tool's label and the nudge, and
 * (Stage 2 A4) what "Always allow" covers, for an operation a grant can cover (absent on a card stored before).
 */
export interface StoredCard {
  title: string; lines: string[]; label: string; nudge: boolean; always?: AlwaysWords
  /**
   * A connected tool's call made only because the tool was on Needs approval (its mode `ask` at the request, through the
   * agent's own write tool): never a script's proposal or an `approval_request`, which card whatever the level. Only such
   * a card offers "Always allow this tool". Absent on every other card, and on one stored before.
   */
  askMode?: true
  /** A connected tool's call that only reads (the hub's class at the request), so nothing of it needs taking back. Absent on every other card, and on one stored before. */
  reads?: true
  /** A connected tool's call on a tool Inhouse reviewed. Absent on every other card, and on one stored before. */
  reviewed?: true
  /** What a call that spends makes and costs (spend.ts). Absent on every other card, and on one stored before. */
  spend?: StoredSpend
}

/** "50 orders", "1 order"; just the number with no noun. */
const counted = (n: number, noun?: Noun): string => `${n.toLocaleString('en-US')}${noun ? ` ${n === 1 ? noun.one : noun.many}` : ''}`

/**
 * Stage 2 A4 (Fable M5, Neon 5): what "Always allow" covers, with the real limits, the words after "Always allow
 * covers": "tagging orders “VIP”, up to 50 a day, 5 orders at a time. Other tags still ask.", "restocking, up to 200
 * units a day, 50 units at a time.". Each limit is the grant's own under the ceiling's (the lower of the two): `perDay`
 * the day's count, `unitsMax` the largest single call (said only where a call can hold more than one, `perCall`).
 */
export function alwaysCoversText(w: AlwaysWords, limits: { perDay: number; unitsMax: number }, forRoutine = false): string {
  const perCall = w.perCall ? `, ${counted(limits.unitsMax, w.perCall)} at a time` : ''
  // Stage 2 S-41: "Always allow for this routine" says where it stops: other routines and chats still ask, and a new
  // instruction ends it.
  const only = forRoutine ? ', in this routine only' : ''
  const ends = forRoutine ? ` ${ROUTINE_ALWAYS_NOTE}` : ''
  return `${w.what}, up to ${counted(limits.perDay, w.unit)} a day${perCall}${only}.${w.note ? ` ${w.note}` : ''}${ends}`
}

/** Stage 2 S-41: the last sentence of a routine card's "Always allow for this routine" line. */
export const ROUTINE_ALWAYS_NOTE = 'It ends if the routine’s instruction changes.'

/** An operation's ceiling row as "Always allow"'s words and a waiting card's limits read it. */
export interface CeilingLimits { enabled: boolean; perDayMax: number; unitsMax: number }

/** The brand's limits now that aren't on the ceiling: its largest price drop and a discount code's. Each is read only when a waiting card needs it. */
interface BrandLimits { priceDropMax?: number; discounts?: ResolveFacts['discounts'] }

export interface Viewer { memberId: string; role: MemberRole }

/** Stage 1 M3-X (N25): an admins card's `approver`: no person, any active admin answers it. */
export const ADMINS_APPROVER = 'role:admin'

/**
 * Which buttons the card has. A `run` row that lapsed back to waiting is asked like any other. Stage 2 S-41: a routine's
 * card is an ask card ("Allow once", "Always allow for this routine") when it carries its routine (`routine_id`, set
 * only while the routine was live and unchanged since its run started); a routine's card without one (made before 0895,
 * or after the routine changed) stays an exact approval, as M2-A made every routine's card. A connected tool's `run`
 * row is the switch's (decision 0033: no grant ever backs one, switch.ts): it lapses to withdrawn, never to waiting, and
 * were it ever read as a card it is exact, never an ask card whose "Always allow" no grant can cover.
 */
export const kindOf = (row: Pick<OutboxActionRow, 'verdict' | 'origin' | 'kind' | 'routine_id' | 'operation'>): ActionKind =>
  row.verdict === 'exact' || (row.origin === 'routine' && row.routine_id === null) || row.kind === 'batch'
    || (row.verdict === 'run' && operationEntry(row.operation)?.connector === 'mcp') ? 'exact' : 'ask'

const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })

/** Whether a sent row's connected tool answered with an error of its own: it went out, and it didn't work. */
export const toolErrorOf = (row: Pick<OutboxActionRow, 'state' | 'result_json'>): boolean =>
  row.state === 'sent' && row.result_json !== null && (JSON.parse(row.result_json) as { toolError?: unknown }).toolError === true

/** Why the send withdraws an approved action itself (claim.ts `whyRefused`), its approval cleared, with no card in between. */
const WITHDRAWN_AT_SEND: ReadonlySet<string | null> = new Set<LapseReason>(['account_changed', 'policy_changed', 'asker_removed'])
/** Withdrawn while it waited as a card: one withdrawn before that keeps its approval or has a reason of the send's. An On tool's change is withdrawn, never sent back to wait. */
const withdrawnAsCard = (row: Pick<OutboxActionRow, 'state' | 'approved_by' | 'operation' | 'lapsed_reason'>): boolean =>
  row.state === 'withdrawn' && row.approved_by === null && row.operation !== CONNECTED_TOOL_OPERATION && !WITHDRAWN_AT_SEND.has(row.lapsed_reason)

/**
 * Whether the action went ahead with nobody asked: allowed by a grant ("Always allow") or an On tool, and never sent back
 * to wait for a person (a lapse can turn a grant's row into a card, and then a person's answer approves it).
 */
export const wentUnasked = (row: Pick<OutboxActionRow, 'verdict' | 'state' | 'approved_by' | 'operation' | 'lapsed_reason'>): boolean =>
  row.verdict === 'run' && !['waiting', 'denied', 'expired'].includes(row.state) && !withdrawnAsCard(row)
    && (row.approved_by === null || row.approved_by === SWITCH_APPROVER || row.approved_by.startsWith('grant:'))

/**
 * A connected tool's sent call as a person reads it, by the connection's name. Its stored ref is the hub's own name for the
 * tool ("notion_notion_fetch ran"), kept for the agent and the audit, so it's never shown.
 */
const toolSentText = (row: OutboxActionRow, label: string, names: OrderNames = NO_NAMES): string =>
  toolErrorOf(row) ? `It didn't work. ${label} answered with an error.` : partDoneText(row.state, row.result_json, names) ?? SENT_TEXT

function resultText(row: OutboxActionRow, detail: ActionDetail | null, label: string): string | undefined {
  if (row.state === 'sent' && row.operation === CONNECTED_TOOL_OPERATION && row.kind !== 'batch') return toolSentText(row, label, orderNamesOf(detail))
  if (row.operation === OWN_OPERATION) {
    if (row.state === 'sent') return (JSON.parse(row.result_json ?? '{}') as { ref?: string }).ref ?? ORDER_MADE_TEXT
    return row.state === 'failed' ? (row.error_code === DAY_PASSED ? ORDER_DAY_PASSED_TEXT : ORDER_FAILED_TEXT) : row.state === 'needs_check' ? ORDER_NEEDS_CHECK_TEXT : undefined
  }
  if (row.state === 'sent') return sentText(row.result_json, orderNamesOf(detail))
  if (row.state === 'failed') return failedText(row.result_json, orderNamesOf(detail))
  // #487: a partly-sent call's groups (which orders went out, were refused or are unclear), when the hub named them.
  if (row.state === 'needs_check') return needsCheckText(row.result_json, orderNamesOf(detail))
  return undefined
}

/** The tool a connected tool's call was scoped to (mcp-tool-call.ts `scope`); the card's schema checks its shape. */
function toolOfScope(scopeJson: string): { name: unknown; defHash: unknown } {
  const scope = JSON.parse(scopeJson) as { tool?: unknown; defHash?: unknown }
  return { name: scope.tool, defHash: scope.defHash }
}

/**
 * A connected tool's call in plain words, for Activity (shared/plain-tool-call.ts): from the tool the call was scoped to
 * and the connection's name. A sent call's outcome says whether the tool answered with an error, never its id.
 */
function plainOf(row: OutboxActionRow, label: string): NonNullable<ActionCard['plain']> | null {
  if (row.operation !== CONNECTED_TOOL_OPERATION || row.kind === 'batch') return null
  const { name } = toolOfScope(row.scope_json)
  if (typeof name !== 'string') return null
  const plain = plainToolCall(name, { slug: row.account_id.replace(/^mcp:/, ''), label })
  return row.state === 'sent' ? { ...plain, result: toolSentText(row, label, orderNamesOf(storedDetail(row.detail_json))) } : plain
}

/** The deepest price drop of a row's call, in percent (its scope's `drop`); 0 for one that lowers no price. */
const dropOfRow = (row: Pick<OutboxActionRow, 'scope_json'>): number => Number((JSON.parse(row.scope_json) as { drop?: string }).drop ?? 0)

/**
 * Why a waiting row can't be approved as it is: past the largest price drop, a discount code's limits or its end, or the
 * largest single call, as they are now, or its action switched off.
 */
function pastLimitText(row: OutboxActionRow, nowMs: number, batch?: BatchSummary, ceilings?: ReadonlyMap<string, CeilingLimits>, { priceDropMax, discounts }: BrandLimits = {}): string | undefined {
  if (row.state !== 'waiting' || row.expires_at_ms <= nowMs) return undefined
  if (priceDropMax !== undefined && dropOfRow(row) > priceDropMax) return dropTooDeepText(priceDropMax)
  const own = discounts === undefined ? null : pastOwnLimit(row, { discounts, nowMs })
  if (own !== null) return own
  if (ceilings === undefined) return undefined
  const ceiling = ceilings.get(row.operation)
  const off = offText(row, () => ceiling?.enabled === true)
  if (off !== null) return off
  // A limit on one call: a batch's is read against its largest call, as its answer reads it.
  return ceiling !== undefined && (batch?.largest ?? row.units) > ceiling.unitsMax ? LAPSE_TEXT.over_limit : undefined
}

/** Who may stop what's left of a batch going out: the person who asked, and the person who approved it (batch/stop-rest.ts says the same in its update). */
export const mayStopRest = (row: Pick<OutboxActionRow, 'asked_by' | 'approved_by'>, memberId: string): boolean =>
  row.asked_by === memberId || row.approved_by === memberId

/**
 * The card. A batch (Stage 1 M3-B, N33) also needs its first lines (`batch`, rows.ts `batchSummaries`): its title is its
 * call's own when it is one call's batch, else the count of its changes; its lines are its first 10 items'; its totals
 * are the row's (the items on the card now). `inFix`: every change in its task asks whatever is allowed (today/fixes.ts), so
 * it offers no "Always allow". `brand`: the brand's other limits now. A waiting card past one of them, past the largest
 * single call or switched off (`ceilings`) says so and offers no yes: the answer would refuse it (store.ts).
 */
export function cardOf(row: OutboxActionRow, viewer: Viewer, nowMs: number, batch?: BatchSummary, ceilings?: ReadonlyMap<string, CeilingLimits>, run?: RunOfChat, inFix = false, brand?: BrandLimits): ActionCard {
  const stored = JSON.parse(row.card_json) as StoredCard
  if (row.kind === 'batch' && batch === undefined) throw new Error(`outbox: batch ${row.id}'s card was asked for without its lines`)
  const entry = operationEntry(row.operation)
  if (!entry) throw new Error(`outbox: a stored action names no operation (${row.id})`)
  const admins = row.approver_kind === 'admins'
  // Who answers it: its approver, or for an admins card any admin (the answering update checks they're still active).
  const own = admins ? viewer.role === 'admin' : viewer.memberId === row.approver
  const asker = viewer.memberId === row.asked_by
  const waiting = row.state === 'waiting' && row.expires_at_ms > nowMs
  const kind = kindOf(row)
  const reason = row.lapsed_reason as LapseReason | null
  const ceiling = ceilings?.get(row.operation)
  const past = pastLimitText(row, nowMs, batch, ceilings, brand)
  const mayAllow = own && waiting && past === undefined
  const lapsed = past !== undefined ? past
    : reason === null ? undefined
    : waiting && reason === 'over_limit' ? LIMIT_RAISED_TEXT
    // #507: only a batch left with no item (every one moved on when it stopped) says its changes moved; a moved card its
    // asker then withdrew keeps its items and says nothing of the sort.
    : nowReads(row) ? NOW_READS_TEXT
    : row.state === 'withdrawn' ? WITHDRAWN_TEXT[reason] ?? (row.kind === 'batch' && row.items_n === 0 ? batchMovedText(LAPSE_TEXT[reason]) : undefined)
      : row.state === 'waiting' || row.state === 'expired' ? LAPSE_TEXT[reason]
        : row.state === 'sending' && reason === 'stopped' ? REST_STOPPED_TEXT : undefined
  // Stage 1 M3 (card details): a single action's own rows; a batch's are its items' (`firstDetails`, the items route).
  const detail = row.kind === 'batch' ? null : storedDetail(row.detail_json)
  const result = resultText(row, detail, stored.label)
  // Stage 2 A4: an ask card's "Always allow" says what it covers and its real limits: the grant it would make (the
  // operation's grant defaults) under the ceiling now. No ceiling row read: no words.
  const grant = entry.defaults.grant
  const offersAlways = kind === 'ask' && !inFix
  const alwaysCovers = offersAlways && row.kind !== 'batch' && stored.always && grant && ceiling !== undefined
    ? alwaysCoversText(stored.always, { perDay: Math.min(grant.perDay, ceiling.perDayMax), unitsMax: Math.min(grant.unitsMax, ceiling.unitsMax) }, row.origin === 'routine') : undefined
  // Stage 2 S-41: a routine's ask card offers "Always allow for this routine".
  const alwaysForRoutine = kind === 'ask' && row.origin === 'routine'
  // A connected tool on Needs approval: an Admin who may approve the card can also set the tool to Always allow, at the
  // definition this card was made for (the scope the outbox stored: its tool and hash). Never on a card the tool's level
  // didn't cause (a script's proposal, an `approval_request`, a tool already Always allow past its cap).
  const levelTool = row.operation === CONNECTED_TOOL_OPERATION && row.kind !== 'batch' && row.guardrail === 'unreviewed' && stored.askMode === true
    && viewer.role === 'admin' && own && waiting ? toolOfScope(row.scope_json) : null
  const plain = plainOf(row, stored.label)
  // The price as it stood when the person approved, or when the card ended without that; until then, as it stands now.
  const spend = stored.spend === undefined || stored.spend.money ? null : cardSpend(stored.spend, row.approved_at_ms ?? row.final_at_ms ?? nowMs)
  const card = ActionCardSchema.parse({
    id: row.id,
    rev: row.rev,
    kind,
    state: row.state,
    // Stage 1 M3-U (N33): a batch's title says what happens, with its count ("Tag 450 orders as “VIP”").
    title: batch === undefined ? stored.title
      : entry.batchTitle ? entry.batchTitle({ records: row.records, units: row.units }, batch.same)
        : row.tool_use_id !== null ? stored.title : batchTitle(row.items_n, stored.label),
    lines: batch === undefined ? stored.lines : batch.firstLines,
    tool: { accountId: row.account_id, label: stored.label },
    records: row.records,
    reachesCustomer: entry.effects.customer && entry.customerNotTold !== true,
    reversible: entry.reversible || stored.reads === true,
    ...(row.guardrail ? { guardrail: row.guardrail } : {}),
    ...(stored.reviewed ? { reviewed: true } : {}),
    // One door: only the asker's own chat. A routine's ask sits in the routine principal's run chat, which no person opens
    // (route 24), so its id goes to nobody.
    chatId: asker && row.origin !== 'routine' ? row.chat_id : null,
    askedBy: row.asked_by,
    askedAt: instant(row.created_at_ms),
    ...(row.state === 'approved' && row.send_at_ms !== null ? { sendAt: instant(row.send_at_ms) } : {}),
    serverNow: instant(nowMs),
    ...(result !== undefined ? { result } : {}),
    ...(toolErrorOf(row) ? { toolError: true } : {}),
    ...(partDoneText(row.state, row.result_json, NO_NAMES) !== null || (row.state === 'sent' && batch !== undefined && batch.inPart > 0) ? { partDone: true } : {}),
    ...(lapsed !== undefined ? { lapsed } : {}),
    // The approver's words to the agent, not a fact of the action: only for who may answer the card and who asked for it.
    ...(row.change_note !== null && (own || asker) ? { changeNote: row.change_note } : {}),
    ...(row.grant_id !== null && (asker || viewer.role === 'admin') ? { permissionId: row.grant_id } : {}),
    can: {
      allowOnce: mayAllow && kind === 'ask',
      alwaysAllow: mayAllow && offersAlways,
      approve: mayAllow && kind === 'exact',
      deny: own && waiting,
      // An approval goes out at once (timing.ts `holdMs`): there is nothing to take back, so Undo is never offered.
      undo: false,
      resolve: row.state === 'needs_check' && (own || viewer.role === 'admin'),
      // Stage 1 M3-X (N25): the asker takes back a waiting card someone else answers.
      withdraw: admins && asker && waiting,
      ...(row.state === 'sending' && batch !== undefined && batch.pending > 0 && mayStopRest(row, viewer.memberId) ? { stopRest: true } : {}),
    },
    nudgeAlways: mayAllow && offersAlways && stored.nudge,
    ...(alwaysCovers !== undefined ? { alwaysCovers } : {}),
    ...(alwaysForRoutine ? { alwaysForRoutine: true } : {}),
    ...(wentUnasked(row) ? { unasked: true } : {}),
    // The run a routine's card came from: its routine for anyone who sees the card, its chat only for one who may read it.
    ...(row.origin === 'routine' && run !== undefined
      ? {
        routineRun: {
          routineId: run.routine_id, routineName: run.routine_name, runAt: { iso: new Date(run.run_at_ms).toISOString(), ms: run.run_at_ms },
          ...(mayReadRunChat(run, viewer.memberId) ? { runChatId: run.chat_id } : {}),
        },
      }
      : {}),
    ...(batch !== undefined
      ? {
        batch: {
          itemCount: row.items_n, firstLines: batch.firstLines, firstRows: batch.firstRows, ...(entry.rowHeads ? { heads: entry.rowHeads } : {}),
          totals: { records: row.records, units: row.units, unitsLabel: entry.unitsLabel },
          ...(batch.failed > 0 ? { failedCount: batch.failed } : {}),
          // A batch declined or taken back ran none of its items, which its state says already.
          ...(row.state === 'sent' && batch.notRun > 0 ? { notRunCount: batch.notRun } : {}),
          ...(batch.firstDetails.some(x => x !== null) ? { firstDetails: batch.firstDetails } : {}),
        },
      }
      : {}),
    ...(detail !== null ? { detail } : {}),
    ...(levelTool !== null ? { levelTool } : {}),
    ...(plain !== null ? { plain } : {}),
    ...(spend !== null ? { spend } : {}),
    ...(stored.spend?.money ? { movesMoney: true } : {}),
    ...(stored.spend?.billed ? { billedToRun: true } : {}),
    ...(row.operation === OWN_OPERATION ? { purchaseOrder: PurchaseOrderArgsSchema.parse(JSON.parse(row.args_json)) } : {}),
    approverKind: row.approver_kind,
    ...(admins && waiting && !own ? { waitingFor: WAITING_FOR_ADMIN } : {}),
  })
  const like = likeOf(card, row, entry)
  return like === undefined ? card : { ...card, like }
}

/**
 * A routine run's actions (its chat's `routine` rows: a routine's card sits in its run's chat), newest first, only those
 * this person may see (`mayView` in store.ts: an Admin, or the asker or approver). Route 175 lists them beside the run.
 */
export const runActionRows = (db: D1Database, viewer: Viewer, chatId: string): Promise<OutboxActionRow[]> => all<OutboxActionRow>(db, stmt(
  `SELECT * FROM outbox_actions WHERE chat_id = ? AND origin = 'routine' AND (? = 'admin' OR asked_by = ? OR approver = ?)
    ORDER BY created_at_ms DESC, id DESC LIMIT 200`,
  chatId, viewer.role, viewer.memberId, viewer.memberId,
))

/**
 * Cards for a list of rows, each batch's first lines read in one go, and (Stage 2 A4) the ceiling's limits per
 * operation, for "Always allow"'s words and a waiting card past one, and the run each routine's card came from.
 */
export async function cardsOf(db: D1Database, rows: readonly OutboxActionRow[], viewer: Viewer, nowMs: number): Promise<ActionCard[]> {
  const steps = await stepsOf(db, rows.flatMap(r => (r.group_id === null ? [] : [r.group_id])))
  const lines = await batchSummaries(db, [...rows, ...[...steps.values()].flat()].filter(r => r.kind === 'batch'))
  const ceilings = rows.some(r => r.state === 'waiting' || (kindOf(r) === 'ask' && r.kind !== 'batch'))
    ? new Map((await all<{ operation: string; enabled: number; per_day_max: number; units_max: number }>(db, stmt('SELECT operation, enabled, per_day_max, units_max FROM permission_ceiling')))
      .map(c => [c.operation, { enabled: c.enabled === 1, perDayMax: c.per_day_max, unitsMax: c.units_max }]))
    : undefined
  const fixes = await fixChatsOf(db, rows.filter(r => kindOf(r) === 'ask').map(r => r.chat_id))
  // A routine's card sits in its run's chat: the run, found by that chat.
  const runs = await runsOfChats(db, rows.filter(r => r.origin === 'routine').map(r => r.chat_id))
  const inChannel = await readByOthers(db, rows.filter(r => r.state === 'waiting').map(r => r.chat_id))
  const open = [...rows, ...[...steps.values()].flat()].filter(r => r.state === 'waiting')
  const brand: BrandLimits = {
    ...(open.some(r => dropOfRow(r) > 0) ? { priceDropMax: await largestPriceDrop(db) } : {}),
    ...(open.some(hasOwnLimit) ? { discounts: await discountLimitsNow(db) } : {}),
  }
  const own = (r: OutboxActionRow): ActionCard => ({
    ...cardOf(r, viewer, nowMs, r.kind === 'batch' ? lines.get(r.id) : undefined, ceilings, runs.get(r.chat_id), fixes.has(r.chat_id), brand),
    ...(inChannel.has(r.chat_id) ? { inChannel: true } : {}),
  })
  // A whole fix's row (group/read.ts) shows every step; its approver and its buttons are the first one's, as they all share them.
  return rows.map(r => {
    const of = r.group_id === null ? undefined : steps.get(r.group_id)
    if (of === undefined) return own(r)
    const past = of.map(s => pastLimitText(s, nowMs, lines.get(s.id), ceilings, brand)).find(t => t !== undefined)
    return ActionCardSchema.parse(groupCard(own(r), of, of.map(own), past))
  })
}

/**
 * Stage 1 M3-B (N22): a collected call's own state, from its item (never the batch's end, which other calls' items
 * share): an item still pending waits with its batch, or is being sent once the batch is; an item the batch's end
 * withdrew (0770's trigger) ended the way the batch did.
 */
export function itemState(item: Pick<OutboxItemRow, 'state'>, batch: Pick<OutboxActionRow, 'state'>): ActionState {
  switch (item.state) {
    case 'pending': return batch.state === 'approved' || batch.state === 'sending' ? 'approved' : batch.state === 'needs_check' ? 'needs_check' : 'waiting'
    case 'sending': return 'sending'
    case 'sent': return 'sent'
    case 'failed': return 'failed'
    case 'needs_check': return 'needs_check'
    case 'withdrawn': return batch.state === 'denied' || batch.state === 'expired' || batch.state === 'undone' ? batch.state : 'withdrawn'
  }
}
