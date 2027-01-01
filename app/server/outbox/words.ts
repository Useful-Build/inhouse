// The outbox's words (N11, N14, N18): what the agent reads when a request is refused, and what a card says about a
// lapse or an outcome. Server words only: never connector output, never the model's text.
import { PART_SHIPPED_LINE } from '../../shared/order-part.ts'
import type { OrderPart } from '../../shared/order-part.ts'
import { failedWhy } from '../../shared/audit-text.ts'
import { CONNECTED_TOOL_OPERATION, OWN_OPERATION } from '../../shared/packs/installed.ts'
import { SETTING_REFUSALS } from '../../shared/setting-refusal.ts'
import type { SettingRefusal } from '../../shared/setting-refusal.ts'
import type { LapseReason } from './sql.ts'
import type { OutboxActionRow, OutboxRefuseReason } from './types.ts'
// #487: what a partly-sent call stores beside its `needs_check` (`result_json`), read by shared/partial-send.ts.
import type { PartialGroups } from '../../shared/partial-send.ts'
import type { ActionDetail } from '../../shared/contract/actions.ts'
import { FAILED_TEXT, SENT_TEXT } from '../../shared/contract/action-states.ts'
export { FAILED_TEXT, SENT_TEXT }
// The field-level words for failed arguments live apart (no imports), so `permissions/resolve.ts` can use them without pulling this file's store types.
export { invalidArgsText } from './invalid-args-words.ts'

/** The plain refusal the agent reads (`request` wrote nothing). */
export const REFUSAL_TEXT: Readonly<Record<OutboxRefuseReason, string>> = {
  unknown_operation: 'That action isn’t one Inhouse can take.',
  // Only when no field-level words exist (`invalidArgsText` is what `resolve` gives for a field that failed).
  invalid_args: 'Some details of that action aren’t valid, so nothing was asked or sent. Check each one against the action’s description and propose it again.',
  over_ceiling: 'This kind of action is turned off for this brand, so nothing was asked or sent.',
  account_unavailable: 'The tool for that action isn’t connected, or it’s paused, so nothing was asked or sent.',
  not_listed: 'That Slack channel isn’t one the brand listed, so nothing was asked or sent.',
  needs_admin: 'Only an admin can approve this kind of action, so nothing was asked or sent.',
  no_one_to_ask: 'There’s no one to ask for an approval here, so nothing was asked or sent.',
  invocation_conflict: 'That call was already made with other details, so nothing new was asked or sent.',
  chat_deleted: 'This task was deleted, so nothing was asked or sent.',
  fix_set_aside: 'This fix was set aside or marked done on Today, so nothing was asked or sent. Any further change needs a new task.',
  // Stage 1 M3-A (N23, N22, N26): nothing returns these before M3-L, M3-B and M3-C.
  over_limit: 'That’s over the limit set on Shopify’s page in Plugins > Connectors for this kind of action, so nothing was asked or sent.',
  batch_full: 'The waiting list for this kind of action is full, so nothing was asked or sent. Wait for an answer on it first.',
  too_many_waiting: 'Five of these are already waiting for an answer in this task, so nothing was asked or sent. Wait for an answer first.',
  busy: 'Many changes like this one arrived at once, so this one wasn’t added. Nothing was asked or sent; try it once more.',
  paused: 'Your Inhouse agent is paused, so this change didn’t run and nothing was sent. It can be tried again once the agent is resumed.',
  turn_over: 'This turn was already over, so nothing was asked or sent.',
  customer_details: 'This task read a customer’s details, and those stay in the chat that asked, so nothing was asked or sent to Slack. Say so, and offer to post from a new chat without the customer’s details.',
  unclear: 'It isn’t clear whether this change already went out, so it can’t be asked for again until a person says so. Nothing was asked or sent.',
  not_a_fix: 'Steps on one card are only for a fix started from a Today card, so nothing was asked or sent. Make each change with its own tool.',
  steps_count: 'One card holds 2 to 10 steps, so nothing was asked or sent. Make a single change with its own tool, put the same change to many records in one step and split a longer fix into two cards, one after the other.',
  steps_alike: 'Two of these steps are the same change, so nothing was asked or sent. Leave one out.',
  step_waiting: 'One of these changes already waits for an answer in this task, so nothing was asked or sent. Wait for that answer or take it back with approval_withdraw first.',
  needs_earlier_step: 'It uses the result of an earlier step, which isn’t known when the person approves, so nothing was asked or sent. Ask for the earlier step first, then for the rest once you have its result.',
  step_spends: 'It spends credits or money and its price can change while earlier steps run, so it needs a card of its own. Nothing was asked or sent: leave it out of the steps and make it with its own tool.',
}

/** Why an approval lapsed, as the card says it. */
export const LAPSE_TEXT: Readonly<Record<LapseReason, string>> = {
  paused: 'Your Inhouse agent was paused, so this needs your approval again.',
  restore_hold: 'The brand’s data was being restored, so this needs your approval again.',
  expired: 'No one answered in 7 days.',
  over_ceiling: 'This kind of action was turned off, so this needs your approval again.',
  policy_changed: 'The rules changed, so this needs your approval again.',
  account_changed: 'The tool’s connection changed, so this needs your approval again.',
  asker_removed: 'The person who asked left the team.',
  approver_not_allowed: 'The approver can no longer approve this, so it needs approval again.',
  channel_not_listed: 'The channel isn’t listed any more, so this needs your approval again.',
  permission_removed: 'The auto-approval was removed, so this needs your approval again.',
  count: 'Today’s allowance for this permission is used up, so this needs your approval.',
  stale_approval: 'It wasn’t sent in time after approval, so it needs your approval again.',
  chat_deleted: 'The task it was asked in was deleted.',
  set_aside: 'Its problem was set aside on Today.',
  // Stage 1 M3-A (N23): nothing lapses for it before M3-L.
  over_limit: 'It’s over the limit set on Shopify’s page in Plugins > Connectors now, so it can’t be approved as it is.',
  step_stopped: 'A step before it didn’t finish, so this one didn’t run.',
  stopped: 'Someone stopped it.',
}

/** A card sent back for being over a limit that has been raised since: it can be approved again. */
export const LIMIT_RAISED_TEXT = 'It was over the limit set on Shopify’s page in Plugins > Connectors and isn’t any more, so this needs your approval again.'

/** A waiting card whose action was switched off since: it can't be approved until that is on again. */
export const ACTION_OFF_TEXT = 'This kind of action is turned off now, so this can’t be approved as it is. An Admin can turn it on again on the tool’s page in Plugins > Connectors.'
/** The same of a whole fix, for a step of it. */
export const STEP_OFF_TEXT = 'A step here is turned off now, so this can’t be approved as it is. An Admin can turn it on again on the tool’s page in Plugins > Connectors.'

/** A waiting card with a price drop past the brand's limit, which was lowered since it was made. */
export const dropTooDeepText = (percent: number): string => `No price may drop by more than ${percent}% now, and one here does, so it can’t be approved as it is.`

/**
 * Why an approval was withdrawn rather than sent back: the stored action can never pass again (its account generation
 * or its policy revision is gone), so asking again would only loop. The agent can propose it afresh.
 */
export const WITHDRAWN_TEXT: Readonly<Partial<Record<LapseReason, string>>> = {
  account_changed: 'The tool’s connection changed, so this was withdrawn. Ask the agent to propose it again.',
  policy_changed: 'The rules changed, so this was withdrawn. Ask the agent to propose it again.',
  asker_removed: 'The person who asked left the team, so this was withdrawn.',
  chat_deleted: 'The task it was asked in was deleted, so this was withdrawn.',
  set_aside: 'Its problem was set aside on Today, so this was withdrawn.',
  over_limit: 'It’s over the limit set on Shopify’s page in Plugins > Connectors now, so this was withdrawn. Ask the agent to propose it again within the limit.',
  stopped: 'Someone stopped it before any of it went out.',
}

/** `verdict`: left out for a whole fix's step, which is never a switch's own change. */
type MaybeRead = Pick<OutboxActionRow, 'state' | 'lapsed_reason' | 'operation'> & Partial<Pick<OutboxActionRow, 'verdict'>>
/** A card, or a whole fix's step, withdrawn because its connected tool became a read, which runs without asking (now-reads.ts). */
export const nowReads = (row: MaybeRead): boolean =>
  row.state === 'withdrawn' && row.lapsed_reason === 'permission_removed' && row.operation === CONNECTED_TOOL_OPERATION && row.verdict !== 'run'

export const NOW_READS_TEXT = 'This tool now runs without asking, so this approval isn’t needed. Your Inhouse agent can use it right away.'
/** The same of a whole fix, `every`: when all its steps' tools do. The others still need a yes, which this card can't take any more. */
export const nowReadsStepsText = (every: boolean): string => every
  ? 'The tools in these steps now run without asking, so this approval isn’t needed. Your Inhouse agent can use them right away.'
  : 'A tool in these steps now runs without asking, so this was withdrawn and nothing changed. Ask the agent to propose the other steps again.'
const CALL_IT = "If it's still right for the task, call the same tool again: it runs at once, with no card."
const CALL_ALL = 'If the steps are still right for the task, call their tools yourself: they run at once, with no card.'
const CALL_SOME = 'If the steps are still right for the task, make those calls yourself (they run at once, with no card) and ask for the other steps again.'
/** The same words for a task the person ended: what came of the change, never to make it again. */
export const withoutCallAgain = (words: string): string => [CALL_IT, CALL_ALL, CALL_SOME].reduce((w, next) => w.replaceAll(` ${next}`, ''), words)
/** What the agent does after such a withdrawal, or null for any other end. `steps`: a whole fix's. */
export function nowReadsForAgent(row: MaybeRead, steps: readonly (MaybeRead & { group_step: number })[] | null): string | null {
  if (steps === null) return nowReads(row) ? `That tool now runs without asking, so no approval is needed. ${CALL_IT}` : null
  const free = steps.filter(nowReads).map(s => s.group_step)
  if (free.length === 0) return null
  return `The ${free.length === 1 ? 'tool in step' : 'tools in steps'} ${free.join(', ')} now ${free.length === 1 ? 'runs' : 'run'} without asking, so the whole card was withdrawn and no step ran. `
    + (free.length === steps.length ? CALL_ALL : CALL_SOME)
}

/**
 * Why a connected tool's write that ran on its switch (decision 0033) didn't go out: it was withdrawn, never turned into
 * a card, since no one asked for one. Said to its asker, who can ask the agent to try again.
 */
export const SWITCH_WITHDRAWN_TEXT: Readonly<Record<LapseReason, string>> = {
  paused: 'Your Inhouse agent was paused, so this change didn’t run.',
  restore_hold: 'The brand’s data was being restored, so this change didn’t run.',
  expired: 'This change didn’t run in time.',
  over_ceiling: 'This kind of change was turned off, so it didn’t run.',
  policy_changed: 'The rules changed, so this change didn’t run. Ask the agent to try it again.',
  account_changed: 'The tool’s connection changed, so this change didn’t run. Ask the agent to try it again.',
  asker_removed: 'The person who asked left the team, so this change didn’t run.',
  approver_not_allowed: 'You can no longer use changes in this tool, so this one didn’t run.',
  channel_not_listed: 'The channel isn’t listed any more, so this change didn’t run.',
  permission_removed: 'The tool’s switch changed, so this change didn’t run.',
  count: 'Too many changes ran in this tool, so this one didn’t run.',
  stale_approval: 'It wasn’t sent in time, so this change didn’t run. Ask the agent to try it again.',
  chat_deleted: 'The task it was asked in was deleted, so this change didn’t run.',
  set_aside: 'Its problem was set aside on Today, so this change didn’t run.',
  over_limit: 'It’s over the limit set on Shopify’s page in Plugins > Connectors, so this change didn’t run.',
  step_stopped: 'A step before it didn’t finish, so this one didn’t run.',
  stopped: 'Someone stopped it, so it didn’t run.',
}

/**
 * Why a step of a whole fix didn't run once the fix had started: it was withdrawn, never sent back to wait on a card that
 * would show part of the fix as if it were all of it. The agent can offer the steps left again as one new card.
 */
export const stepNotRunText = (reason: LapseReason): string =>
  reason === 'approver_not_allowed' ? 'The person who approved it can no longer approve this, so it didn’t run.' : SWITCH_WITHDRAWN_TEXT[reason]

/** The same, to the fix's approver, who said yes to all of it. */
export const restNotRunText = (reason: LapseReason): string => `The rest of this fix didn’t go out. ${stepNotRunText(reason)}`

/** A needs-check row's words on its card. */
export const NEEDS_CHECK_TEXT = 'It isn’t clear whether this went out. Check in the tool, then say whether it did.'

/** A purchase order's outcomes on its card: it's kept in Inhouse, so it never "goes out". Made, the card says its stored ref; one a person said was made has none. */
export const ORDER_MADE_TEXT = 'The order was made. Nothing was sent to the supplier.'
export const ORDER_FAILED_TEXT = 'The order wasn’t made, and nothing was saved.'
/** The code a purchase order fails with when the day the person approved had passed; it never reaches a tool, so no tool's refusal has it. */
export const DAY_PASSED = 'invalid_args'
export const ORDER_DAY_PASSED_TEXT = 'The order wasn’t made: the day it should arrive had passed. Ask for it again with a new day.'
export const ORDER_NEEDS_CHECK_TEXT = 'It isn’t clear whether the order was made. Look for its file in this task, then say whether it was.'

/** Stage 1 M3-X (N25): whom an admins card waits for, as its asker's card says it. */
export const WAITING_FOR_ADMIN = 'an admin'


/** Shopify's internal order number (digits) to the order's own name ("#1042"), from a card's or an item's detail rows. */
export type OrderNames = Pick<ReadonlyMap<string, string>, 'get'>
export const NO_NAMES: OrderNames = new Map()
/** Each order by the number the agent gave for it: the names are the store's, on the card alone. */
export const BY_NUMBER: OrderNames = { get: n => n }

export function orderNamesOf(detail: ActionDetail | null): OrderNames {
  const names = new Map<string, string>()
  for (const r of detail?.rows ?? []) {
    const m = /^Order (\d+)$/.exec(r.ref)
    if (m && r.order !== undefined) names.set(m[1]!, r.order)
    // One call names orders or products, never both, so a number is one or the other.
    const product = /^Product (\d+)$/.exec(r.ref)
    if (product && r.product !== undefined) names.set(product[1]!, `“${r.product}”`)
  }
  return names
}

/** Orders as a person knows them: their names ("Orders #1042, #1043"), or just a count when the store's names weren't read. */
function orderWords(nums: readonly string[], names: OrderNames, plain: boolean, of: 'order' | 'product' = 'order'): string {
  const named = nums.map(n => names.get(n))
  const noun = nums.length === 1 ? of : `${of}s`
  if (named.every((n): n is string => n !== undefined)) return `${plain ? noun : `${noun[0]!.toUpperCase()}${noun.slice(1)}`} ${named.join(', ')}`
  return `${nums.length} ${noun}`
}

/** #487: the groups in words: "Orders #1042, #1043 went out. Order #1044 was refused. 1 order is unclear." */
export function partialText(g: PartialGroups, names: OrderNames = NO_NAMES): string {
  const parts: string[] = []
  if (g.sent.length > 0) parts.push(`${orderWords(g.sent, names, false, g.of)} went out.`)
  if (g.refused.length > 0) parts.push(`${orderWords(g.refused, names, false, g.of)} ${g.refused.length === 1 ? 'was' : 'were'} refused.`)
  if (g.unclear.length > 0) parts.push(`${orderWords(g.unclear, names, false, g.of)} ${g.unclear.length === 1 ? 'is' : 'are'} unclear.`)
  return parts.join(' ')
}

/** The most items of one kind a batch's text names; the rest are counted. */
export const MISSED_NAMED_MAX = 10

/**
 * Which of a batch's changes didn't go out, or may not have, as the agent reads it. Orders are named by the number the
 * agent gave, as `partForAgent` does; any other record by its row's ref.
 */
export function missedText(refused: readonly string[], unclear: readonly string[]): string {
  const say = (refs: readonly string[], one: string, many: string): string[] => {
    if (refs.length === 0) return []
    const orders = refs.flatMap(r => /^Order (\d+)$/.exec(r)?.[1] ?? [])
    const others = refs.filter(r => !/^Order \d+$/.test(r))
    const shown = orders.slice(0, MISSED_NAMED_MAX)
    const list = [
      ...(shown.length > 0 ? [orderWords(shown, BY_NUMBER, false)] : []),
      ...others.slice(0, MISSED_NAMED_MAX - shown.length),
    ].join(', ')
    const more = refs.length > MISSED_NAMED_MAX ? ` and ${refs.length - MISSED_NAMED_MAX} more` : ''
    return [`${list.charAt(0).toUpperCase()}${list.slice(1)}${more} ${refs.length === 1 ? one : many}.`]
  }
  const text = [...say(refused, 'didn’t go out', 'didn’t go out'), ...say(unclear, 'is unclear', 'are unclear')].join(' ')
  return [
    text,
    ...(/ of \d+ changes\)/.test(text) ? ['Check which of those changes went out before doing one again.'] : []),
    ...(/\borders? \d/i.test(text) ? ['Those are order ids: name each order to the person as the store does.'] : []),
  ].join(' ')
}

/**
 * What a call that went out in part came to once a person said whether the unclear ones did (`state`): "Order #1042 went
 * out. Order #1044 didn’t." Null for any other row, and when none of it went out.
 */
export function partialSeenText(state: 'sent' | 'failed', resultJson: string | null, names: OrderNames): string | null {
  const g = resultJson ? (JSON.parse(resultJson) as { partial?: PartialGroups }).partial : undefined
  if (g === undefined) return null
  const [went, not] = state === 'sent' ? [[...g.sent, ...g.unclear], g.refused] : [g.sent, [...g.refused, ...g.unclear]]
  return went.length === 0 || not.length === 0 ? null : `${orderWords(went, names, false, g.of)} went out. ${orderWords(not, names, false, g.of)} didn’t.`
}

/**
 * What was done when only part of it was and the tool said which part (hub-call.ts `partialJson`): a hold or a release of
 * part of its order, with the permission that hides the rest when that's why, or a call that went out for some of its
 * orders and was refused for the others. Null for any other row, one with an unclear order among them. The row is
 * `needs_check` until a person has seen it, then `sent`, and says this either way: the outcome is known, so nobody is asked
 * whether it went out. "May": what the rest of a held order is now wasn't confirmed. group/sql.ts `inPart` is the same in SQL.
 */
export function partText(resultJson: string | null, names: OrderNames = NO_NAMES): string | null {
  const stored = resultJson ? JSON.parse(resultJson) as { part?: OrderPart; partial?: PartialGroups } : {}
  if (stored.partial !== undefined) return stored.partial.unclear.length > 0 ? null : partialSeenText('sent', resultJson, names)
  const p = stored.part
  if (p === undefined) return null
  const did = p.did === 'released' ? 'Inhouse’s hold came off only part of this order. The rest may still be on hold.'
    : p.others ? 'Inhouse holds only part of this order. Another app or a person holds some of the rest. What Inhouse doesn’t hold may still ship.'
      : 'Only part of this order is on hold. The rest may still ship.'
  return [did, ...(p.shipped ? [PART_SHIPPED_LINE] : []), ...(p.missingScope === undefined ? [] : [missingScopeText(p.missingScope)])].join(' ')
}

/** What was done of an action or an item that did only part of what was approved, once that is known: null while a person still has to say, and for any other. */
export function partDoneText(state: string, resultJson: string | null, names: OrderNames): string | null {
  if (state !== 'needs_check' && state !== 'sent' && state !== 'failed') return null
  return partText(resultJson, names) ?? (state === 'needs_check' ? null : partialSeenText(state, resultJson, names))
}

/** The same as the agent reads it, with its next step: the waiting turn, the resume turn and the approval tools say it. */
export function partForAgent(state: string, resultJson: string | null): string | null {
  const part = partDoneText(state, resultJson, BY_NUMBER)
  return part === null ? null : partToAgent(part)
}
export const partToAgent = (part: string): string =>
  `${part} Tell the person exactly that, never that all of it was done or that nothing was changed. Don’t send it again unless they ask for the rest.`

/**
 * A needs-check row's (or item's) words, with the groups a partly-sent call stored (#487) when there are any: "Part of
 * this went out. Orders A12, A13 went out. Order A14 was refused. Check in the tool, then say whether it went out."
 */
export function needsCheckText(resultJson: string | null, names: OrderNames = NO_NAMES): string {
  const part = partText(resultJson, names)
  if (part !== null) return part
  const partial = resultJson ? (JSON.parse(resultJson) as { partial?: PartialGroups }).partial : undefined
  if (!partial) return NEEDS_CHECK_TEXT
  return `${partial.sent.length > 0 ? 'Part of this went out. ' : ''}${partialText(partial, names)} Check in the tool, then say whether it went out.`
}

/** The order numbers a hub's ref names: "order 9002: VIP", "orders 9001, 9002: ...", "refund 77 on order 9002: ..." (a draft order's own number is not one). */
const REF_ORDERS = /(?<!draft )\b(orders?) (\d+(?:, \d+)*)/g

/** Shopify's own numbers in a ref no one reads: a refund's id ("refund 77 on order ..."), a stock change's location and item ids and a product change's variant or product ids and an order's hold ids. */
const REF_REFUND_ID = /^refund \d+ on /
const REF_STOCK_IDS = / at location \d+ \(item \d+\)$| \((?:variant|products?) \d+(?:, \d+)*\)$| \(holds? \d+(?:, \d+)*(?: and \d+ more)?\)$/
/** Where a processed return's units went: its card names the place. */
const REF_RETURN_PLACE = / restocked at location \d+(?=,)/
const REF_COLLECTION = /\bcollection \d+$/

/** A Slack post's ref, its channel and its message time ("#general (1712000000.000100)"): the title names the channel already, and only the machine reads the time. */
const REF_SLACK_POST = /^#.+ \(\d+\.\d+\)$/

/**
 * A sent row's words: "Sent." and the hub's short ref of what it did, with each order named as the shop names it
 * ("order #1042: VIP"), never by Shopify's internal numbers. The stored ref keeps them as the audit text.
 */
export function sentText(resultJson: string | null, names: OrderNames = NO_NAMES): string {
  const part = partDoneText('sent', resultJson, names)
  if (part !== null) return part
  const ref = resultJson ? (JSON.parse(resultJson) as { ref?: unknown }).ref : undefined
  if (typeof ref !== 'string' || ref === '' || REF_SLACK_POST.test(ref)) return SENT_TEXT
  // Only the part before the first ": " names orders; what follows is the change itself (a tag may read "order 42").
  const cut = ref.indexOf(': ')
  const [head, tail] = cut < 0 ? [ref, ''] : [ref.slice(0, cut), ref.slice(cut)]
  const words = head.replace(REF_REFUND_ID, 'refund on ').replace(REF_STOCK_IDS, '').replace(REF_RETURN_PLACE, ' restocked').replace(REF_COLLECTION, 'the collection')
    .replace(REF_ORDERS, (_, _word: string, list: string) => orderWords(list.split(', '), names, true))
  return `${SENT_TEXT} ${words}${tail}`
}

/** The permission a failed Shopify write needs and the store hasn't given (hub-call.ts `failedJson`), or null. */
function missingScopeIn(resultJson: string | null): string | null {
  const scope = resultJson ? (JSON.parse(resultJson) as { missingScope?: unknown }).missingScope : undefined
  return typeof scope === 'string' ? scope : null
}

/** A batch none of which went out, once a person had stopped the rest of it (batch/answer.ts `endBatchStmts`), or null. */
const stoppedIn = (resultJson: string | null): { failed: number; notRun: number } | null =>
  (resultJson ? JSON.parse(resultJson) as { stopped?: { failed: number; notRun: number } } : {}).stopped ?? null

/** A change approved, or on its way, as its connected tool became a read: the hub refused it (dispatch.ts). */
const failedAsRead = (resultJson: string | null): boolean =>
  resultJson !== null && (JSON.parse(resultJson) as { nowReads?: unknown }).nowReads === true

/**
 * The tool runs without asking now, so the agent may make the same call again: the one end after which it does, so its resume
 * turn never has the usual words (which say not to).
 */
export const mayCallAgain = (row: OutboxActionRow, steps: Parameters<typeof nowReadsForAgent>[1]): boolean =>
  nowReadsForAgent(row, steps) !== null || (steps === null && row.state === 'failed' && failedAsRead(row.result_json))

/** The missing permission and the step an Admin takes. */
const missingScopeText = (scope: string): string =>
  `Shopify hasn’t given Inhouse the ${scope} permission. An Admin needs to add it to Inhouse’s write app in Shopify and approve it for the store.`

/** Why a failed setting's, hold's, refund's or stock change's write wasn't sent (hub-call.ts `failedJson`), or null. */
function settingRefusalIn(resultJson: string | null): SettingRefusal | null {
  const r = resultJson ? JSON.parse(resultJson) as Partial<Record<SettingRefusal, unknown>> : {}
  return SETTING_REFUSALS.find(s => r[s] === true) ?? null
}

const NOTHING_LEFT = 'There’s nothing left to do for it.'
/** Each refusal as the card says it (`why`) and what the agent does next. */
const REFUSED: Readonly<Record<SettingRefusal, { why: string; agent: string }>> = {
  already: { why: 'It was already set that way in Shopify.', agent: NOTHING_LEFT },
  changed: { why: 'Its current setting in Shopify isn’t the one this change starts from.', agent: 'Read it again before you propose anything about it.' },
  already_held: { why: 'The order was already on hold in Shopify.', agent: NOTHING_LEFT },
  held_elsewhere: { why: 'Another app or a person holds some or all of what’s left of this order in Shopify, and Inhouse has no hold on that. It can ship when their hold ends.', agent: 'Tell the person exactly that, and never that Inhouse holds all of it.' },
  nothing_to_hold: { why: 'The order has nothing left to ship: it already shipped or was cancelled.', agent: 'Tell the person: a hold can’t stop it now.' },
  cannot_hold: { why: 'Shopify doesn’t let what’s left of this order be held now. It may already be on its way out.', agent: 'Tell the person, so they can reach whoever ships it.' },
  no_hold: { why: 'Inhouse has no hold on this order. A hold from a person or another app has to be released in Shopify.', agent: 'Tell the person that.' },
  shipping_changed: { why: 'What has shipped on this order in Shopify isn’t what this restock was approved for.', agent: 'Read the order again, tell the person what has shipped now, and propose the refund again only if they still want it.' },
  restock_part_fulfilled: { why: 'Some of its items have shipped in Shopify and some haven’t, so it isn’t clear which to put back in stock.', agent: 'Tell the person. If they still want the refund, propose it without a restock, and the stock change on its own.' },
  restocked_by_return: { why: 'A return on this order already put units of one of these items back in stock. Restocking the item with this refund may add them a second time.', agent: 'Tell the person. If they still want the refund, propose it without a restock. If other units of the item came back too, propose that stock change on its own.' },
  returns_uncounted: { why: 'Inhouse can’t read all of this order’s returns, so it can’t tell whether these units are back in stock already. Most likely, Inhouse’s write app doesn’t have the read_returns permission, which an Admin can add in Shopify.', agent: 'Tell the person. If they still want the refund, propose it without a restock. If the units aren’t back in stock yet, propose that stock change on its own.' },
  return_processed: { why: 'A return with one of these items was already processed, and Inhouse can’t pay back a processed return yet. If the customer is still owed money, refund it in Shopify.', agent: 'Tell the person that. Don’t propose this refund again, with or without a restock.' },
  refund_refused: { why: 'Shopify wouldn’t work out this refund. Check the order in Shopify and refund it there.', agent: 'Tell the person that, and don’t propose this refund again.' },
  stock_not_editable: { why: 'Shopify doesn’t let apps change this item’s stock. It may be a bundle.', agent: 'Tell the person, and don’t try it again. A bundle’s stock follows the items in it, so ask whether to change one of those instead.' },
  order_out_of_reach: {
    why: 'Inhouse’s write app can’t find the order in Shopify. It doesn’t have the read_all_orders permission, so it only reaches orders from the last 60 days. For an older order, an Admin needs to add that permission to Inhouse’s write app in Shopify.',
    agent: 'Tell the person that. For an older order, don’t try again until they say the permission was added. For a newer one, check the order’s id.',
  },
  automatic: { why: 'Rules, other collections or an app fill this collection in Shopify, at least in part, so its products can’t be changed from here.', agent: 'Tell the person that. To change what it holds, they change the collection itself in Shopify.' },
  already_cancelled: { why: 'The order was already cancelled in Shopify.', agent: NOTHING_LEFT },
  code_exists: { why: 'Shopify already has this code with these terms.', agent: NOTHING_LEFT },
  code_taken: { why: 'Shopify already has this code with other terms.', agent: 'Read it with discounts_search, tell the person, and propose another code only if they want one.' },
  end_passed: { why: 'The code’s end date had passed by the time it was approved.', agent: 'Ask the person when it should end now.' },
  code_missing: { why: 'Shopify has no such discount code now.', agent: 'Tell the person.' },
  code_ended: { why: 'The code had already ended in Shopify.', agent: NOTHING_LEFT },
  code_shared: { why: 'The code is one of several on the same discount, and Shopify can only end them all together.', agent: 'Tell the person: it has to be done in Shopify.' },
  return_not_found: { why: 'The order has no return with that name in Shopify.', agent: 'Read the order’s returns again and use the name one of them has.' },
  return_status: { why: 'The return isn’t at a step in Shopify where this can be done. A request can be answered only while it waits for an answer, and a return can be processed only once it’s approved and while Shopify still takes its items.', agent: 'Read the return again and tell the person where it stands. A closed return with items left may have to be reopened in Shopify first.' },
  return_units: { why: 'What’s left to process on this return in Shopify isn’t what this was approved for.', agent: 'Read the return again and propose it with the units it has left now.' },
  third_party_ships: { why: 'A fulfillment service ships this, so it marks it shipped and sets the tracking itself. Inhouse only does that for what you ship yourself.', agent: 'Tell the person that, and don’t try it again.' },
  cannot_ship: { why: 'Shopify doesn’t let what’s left of this order be marked shipped now. It may be on hold or scheduled for later.', agent: 'Read the order again and tell the person what holds it back.' },
  nothing_to_ship: { why: 'The order has nothing left to ship in Shopify.', agent: 'Tell the person that.' },
  several_locations: { why: 'What’s left of this order ships from more than one location, and Inhouse marks one shipment at a time. It has to be marked shipped in Shopify.', agent: 'Tell the person that, and don’t try it again.' },
  not_shipped: { why: 'The order has no shipment in Shopify yet, so there’s nothing to put tracking on.', agent: 'Tell the person. If it has shipped, propose marking it shipped with the tracking instead.' },
  tracking_not_found: { why: 'No shipment on this order has the tracking number that was to be replaced.', agent: 'Read the order again and use the number its shipment has now.' },
  which_tracking: { why: 'It isn’t clear which shipment or tracking number on this order is meant.', agent: 'Read the order again. Name the number to replace, or tell the person it has to be done in Shopify.' },
  restocked_by_refund: { why: 'A refund on this order already put units of an item in this return back in stock. Processing it here may add them a second time.', agent: 'Tell the person. If those were this return’s units, it has to be processed in Shopify without restocking. Don’t try it again.' },
  refunds_uncounted: { why: 'This return can’t be checked from here. The order’s refunds are more than Inhouse reads, so it can’t tell whether these units are back in stock already. It has to be processed in Shopify.', agent: 'Tell the person to process this return in Shopify. Don’t try it again.' },
  return_closed: { why: 'Shopify didn’t take this. The return is closed there, so it may need reopening in Shopify first.', agent: 'Tell the person this return may need reopening in Shopify first. Don’t try it again until they say it was reopened.' },
  shipped_without_tracking: { why: 'The order is already marked shipped in Shopify, without this tracking number. Nothing was changed.', agent: 'Tell the person. To put the number on it, propose shopify_fulfillment_update_tracking, which can also ask Shopify to email the customer.' },
}

/**
 * What stopped a failed row (or item), when it stored something a person can act on, and what the agent does about it. The
 * one place for these words: the card says `why`; the waiting turn (egress/actions.ts) and the resume turn
 * (do/brand-agent/asks.ts) say both. Null: only the closed code is known.
 */
function failedBecause(resultJson: string | null): { why: string; agent: string } | null {
  if (failedAsRead(resultJson)) return { why: 'This tool now runs without asking, so your Inhouse agent can use it right away.', agent: CALL_IT }
  const setting = settingRefusalIn(resultJson)
  if (setting !== null) return REFUSED[setting]
  const stopped = stoppedIn(resultJson)
  if (stopped !== null) return {
    why: `Someone stopped the rest: ${stopped.failed} failed and ${stopped.notRun} didn’t run.`,
    agent: 'Tell the person that, and don’t ask again for the rest unless they want it.',
  }
  const scope = missingScopeIn(resultJson)
  return scope === null ? null : {
    why: missingScopeText(scope),
    agent: 'Tell the person that, and don’t try again until they say it’s done.',
  }
}

/** A failed row's (or item's) words on its card. */
export function failedText(resultJson: string | null, names: OrderNames = NO_NAMES): string {
  const part = partDoneText('failed', resultJson, names)
  if (part !== null) return part
  const because = failedBecause(resultJson)
  return because === null ? FAILED_TEXT : `${FAILED_TEXT} ${because.why}`
}

/** What a step the store needed nothing for says: "The order was already on hold in Shopify." It's done, so never that it failed to go out. */
export const alreadyText = (resultJson: string | null): string | undefined => failedBecause(resultJson)?.why

/** The same reason as the agent reads it, with its next step, or null when only the closed code is known. */
export function failedForAgent(resultJson: string | null): string | null {
  const because = failedBecause(resultJson)
  return because === null ? null : `${because.why} ${because.agent}`
}

/** A purchase order that wasn't made, as the agent reads it. */
const orderFailedForAgent = (code: string | null): string =>
  code === DAY_PASSED ? "The order wasn't made, and nothing was saved: the day it should arrive had passed. Ask the person for a new day." : "The order wasn't made, and nothing was saved."

/**
 * Why a failed action or item didn't go out, as the agent reads it: the stored reason, else its closed code's words. A batch
 * whose changes failed for different reasons has none: its code is only its first one's. A purchase order has its own words:
 * Inhouse makes it, so a code's words about a tool are never true of it.
 */
export const failedWhyForAgent = (row: { operation: string; kind: string; result_json: string | null; error_code: string | null }): string | null =>
  row.operation === OWN_OPERATION ? orderFailedForAgent(row.error_code) : failedForAgent(row.result_json) ?? (row.kind === 'batch' || row.error_code === null ? null : `Why: ${failedWhy(row.error_code)}.`)

/**
 * Stage 1 M3-B (N22): the title a collecting card (or the rest of a batch moved to a new card) stores, for the words that
 * read the stored card (the resume turn names it): "Changes in Shopify (Store A)".
 */
export const batchStoredTitle = (label: string): string => `Changes in ${label}`

/**
 * Stage 1 M3-B (N22): a batch card's title when it isn't one call's own (a collecting card, or the rest of one moved to a
 * new card). Its lines and totals carry the details.
 */
export const batchTitle = (items: number, label: string): string => `${items} ${items === 1 ? 'change' : 'changes'} in ${label}`

/**
 * Stage 1 M3-B (#501): a batch that stopped before any of it went out, every item moved to a new card, as its card says
 * it ("Nothing here went out. Its changes moved to a new card. Your Inhouse agent was paused, so this needs your approval again.").
 */
export const batchMovedText = (why: string): string => `Nothing here went out. Its changes moved to a new card. ${why}`

/** A sent batch's stored count ("38 of 40 went out") when not all of what was approved went out; null for any other row. */
export function batchShortfall(row: { kind: string; state: string; result_json: string | null }): string | null {
  if (row.kind !== 'batch' || row.state !== 'sent' || row.result_json === null) return null
  const { ref } = JSON.parse(row.result_json) as { ref?: string }
  return ref === undefined || /^(\d+) of \1 went out$/.test(ref) ? null : ref
}

/** The same to the turn that carries the task on, as a change only partly done: what depends on all of it can't go ahead. */
export function shortfallForAgent(row: Parameters<typeof batchShortfall>[0], missed: string | null): string | null {
  const short = batchShortfall(row)
  return short === null ? null : partToAgent(missed === null ? `${short}.` : `${short}. ${missed}`)
}

/**
 * Stage 1 M3-B (N22): a batch that stopped part way, to its approver: what went out, and where the rest is now ("Paused:
 * 12 of 40 went out; the other 28 need a new OK"), and any change that failed or that a person has to check.
 */
export function batchStoppedText(p: { sent: number; unclear: number; failed: number; total: number; left: number; moved: boolean; why: string }): string {
  const rest = p.moved
    ? `The other ${p.left} ${p.left === 1 ? 'needs' : 'need'} a new OK on a new card.`
    : `The other ${p.left} ${p.left === 1 ? 'was' : 'were'} withdrawn.`
  return [
    `${p.sent} of ${p.total} went out before this stopped.`,
    ...(p.unclear > 0 ? [`${p.unclear} ${p.unclear === 1 ? 'needs' : 'need'} a check.`] : []),
    ...(p.failed > 0 ? [`${p.failed} didn’t go out.`] : []),
    rest, p.why,
  ].join(' ')
}

/** What a batch's stored count adds when a person stopped the rest of it: "20 of 40 went out; someone stopped the rest". */
export const STOPPED_REST = 'someone stopped the rest'

/** What a card says from the stop until what was on its way has ended. */
export const REST_STOPPED_TEXT = 'The rest is stopped. What’s already on its way still finishes.'

/** Someone stopped the rest of a batch, to the other person it concerns: who did, and what became of it as far as is known now. */
export function restStoppedText(p: { byAsker: boolean; sent: number; going: number; unclear: number; failed: number; total: number; left: number }): string {
  return [
    `The person who ${p.byAsker ? 'asked for' : 'approved'} this stopped the rest. ${p.sent} of ${p.total} went out.`,
    ...(p.going > 0 ? [`${p.going} ${p.going === 1 ? 'was' : 'were'} already on the way.`] : []),
    ...(p.unclear > 0 ? [`${p.unclear} ${p.unclear === 1 ? 'needs' : 'need'} a check.`] : []),
    ...(p.failed > 0 ? [`${p.failed} didn’t go out.`] : []),
    `${p.left} didn’t run.`,
  ].join(' ')
}
