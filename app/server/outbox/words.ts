// The outbox's words (N11, N14, N18): what the agent reads when a request is refused, and what a card says about a
// lapse or an outcome. Server words only: never connector output, never the model's text.
import type { LapseReason } from './sql.ts'
import type { OutboxRefuseReason } from './types.ts'
// #487: what a partly-sent call stores beside its `needs_check` (`result_json`), read by shared/partial-send.ts.
import type { PartialGroups } from '../../shared/partial-send.ts'

/** The part of a zod issue `invalidArgsText` reads: the field, the kind of problem and the rule's own numbers. */
type ArgsIssue = { code: string; path: readonly PropertyKey[]; message: string; expected?: unknown; origin?: unknown; maximum?: unknown; minimum?: unknown; values?: unknown }

const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]{0,40}$/
const KIND_WORDS: Readonly<Record<string, string>> = { string: 'text', number: 'a number', int: 'a whole number', boolean: 'yes or no', array: 'a list', object: 'a group of fields' }

/** A field as the agent sent it: `lines[0].quantity`. A name the schema doesn't own (one the model made up) never gets echoed. */
const fieldOf = (path: readonly PropertyKey[]): string => {
  if (path.length === 0) return 'the whole request'
  return path.map((k, i) => (typeof k === 'number' ? `[${k}]` : typeof k === 'string' && FIELD_NAME.test(k) ? `${i === 0 ? '' : '.'}${k}` : '.(a field)')).join('')
}

const limitWords = (i: ArgsIssue, field: string): string => {
  const n = i.code === 'too_big' ? i.maximum : i.minimum
  const num = typeof n === 'number' || typeof n === 'bigint' ? String(n) : null
  const big = i.code === 'too_big'
  if (i.origin === 'string') {
    if (!big && num === '1') return `${field} can’t be empty`
    return num === null ? `${field} is the wrong length` : `${field} must be ${big ? 'at most' : 'at least'} ${num} characters`
  }
  if (i.origin === 'array' || i.origin === 'set') {
    if (!big && num === '1') return `${field} needs at least one item`
    return num === null ? `${field} has the wrong number of items` : `${field} must have ${big ? 'at most' : 'at least'} ${num} items`
  }
  return num === null ? `${field} is ${big ? 'too large' : 'too small'}` : `${field} must be ${big ? 'at most' : 'at least'} ${num}`
}

/** A schema's own custom messages that are codes, not words (the connected-tool call's argument rules, the Slack post's). */
const CUSTOM_WORDS: Readonly<Record<string, string>> = {
  over_caps: 'is bigger than a connected tool call may carry',
  format_chars: 'holds a hidden formatting character that isn’t allowed',
  too_long: 'is too long for Slack',
  empty: 'has nothing to post once it’s cleaned up',
}

/** One failed field in plain words. Only server-written parts (schema keys, limits, allowed values): never the model's own text. */
function issueWords(i: ArgsIssue): string {
  const field = fieldOf(i.path)
  switch (i.code) {
    case 'invalid_type': return `${field} is missing or isn’t ${KIND_WORDS[String(i.expected)] ?? 'the right kind of value'}`
    case 'too_big':
    case 'too_small': return limitWords(i, field)
    case 'invalid_value': {
      const ok = Array.isArray(i.values) && i.values.length <= 6 && i.values.every(v => typeof v === 'string' && v.length <= 30)
      return ok ? `${field} must be one of: ${(i.values as string[]).join(', ')}` : `${field} isn’t one of the allowed values`
    }
    case 'invalid_format': return `${field} isn’t in the right format`
    case 'unrecognized_keys': return `${field} has a field this action doesn’t take`
    case 'custom': return `${field} ${CUSTOM_WORDS[i.message] ?? (/^[A-Z][a-z]+( [A-Za-z0-9,.]+){1,12}$/.test(i.message) ? `isn’t valid: ${i.message[0].toLowerCase()}${i.message.slice(1).replace(/\.$/, '')}` : 'isn’t valid')}`
    default: return `${field} isn’t valid`
  }
}

/**
 * What the agent reads when its arguments fail the operation's schema: the fields and the rule each broke, so it can fix
 * them and propose again. At most three are named. A nothing-was-sent sentence stays, as on every outbox refusal.
 */
export function invalidArgsText(issues: readonly ArgsIssue[]): string {
  const named = issues.slice(0, 3).map(issueWords)
  const more = issues.length - named.length
  const list = `${named.join('; ')}${more > 0 ? `; and ${more} more` : ''}`
  return `The details of that action aren’t valid (${list}), so nothing was asked or sent. Fix ${issues.length === 1 ? 'it' : 'them'} and propose the action again.`
}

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
  chat_deleted: 'This chat was deleted, so nothing was asked or sent.',
  // Stage 1 M3-A (N23, N22, N26): nothing returns these before M3-L, M3-B and M3-C.
  over_limit: 'That’s over the limit the Inhouse team set for this kind of action, so nothing was asked or sent.',
  batch_full: 'The waiting list for this kind of action is full, so nothing was asked or sent. Wait for an answer on it first.',
  too_many_waiting: 'Five of these are already waiting for an answer in this chat, so nothing was asked or sent. Wait for an answer first.',
  writes_off: 'Changing what the agent can do is switched off in this build, so nothing changed.',
  busy: 'Many changes like this one arrived at once, so this one wasn’t added. Nothing was asked or sent; try it once more.',
}

/** Why an approval lapsed, as the card says it. */
export const LAPSE_TEXT: Readonly<Record<LapseReason, string>> = {
  paused: 'The agent was paused, so this needs your OK again.',
  restore_hold: 'The brand’s data was being restored, so this needs your OK again.',
  expired: 'No one answered in 7 days.',
  over_ceiling: 'This kind of action was turned off, so this needs your OK again.',
  policy_changed: 'The rules changed, so this needs your OK again.',
  account_changed: 'The tool’s connection changed, so this needs your OK again.',
  asker_removed: 'The person who asked left the team.',
  approver_not_allowed: 'The approver can no longer approve this, so it needs an OK again.',
  channel_not_listed: 'The channel isn’t listed any more, so this needs your OK again.',
  permission_removed: 'The permission was removed, so this needs your OK again.',
  count: 'Today’s allowance for this permission is used up, so this needs your OK.',
  stale_approval: 'It wasn’t sent in time after the OK, so it needs your OK again.',
  chat_deleted: 'The chat it was asked in was deleted.',
  // Stage 1 M3-A (N23): nothing lapses for it before M3-L.
  over_limit: 'It’s over the limit the Inhouse team set now, so it can’t be approved as it is.',
}

/**
 * Why an approval was withdrawn rather than sent back: the stored action can never pass again (its account generation
 * or its policy revision is gone), so asking again would only loop. The agent can propose it afresh.
 */
export const WITHDRAWN_TEXT: Readonly<Partial<Record<LapseReason, string>>> = {
  account_changed: 'The tool’s connection changed, so this was withdrawn. Ask the agent to propose it again.',
  policy_changed: 'The rules changed, so this was withdrawn. Ask the agent to propose it again.',
  asker_removed: 'The person who asked left the team, so this was withdrawn.',
  chat_deleted: 'The chat it was asked in was deleted, so this was withdrawn.',
  over_limit: 'It’s over the limit the Inhouse team set now, so this was withdrawn. Ask the agent to propose it again within the limit.',
}

/** A needs-check row's words on its card. */
export const NEEDS_CHECK_TEXT = 'It isn’t clear whether this went out. Check in the tool, then say whether it did.'

/** Stage 1 M3-X (N25): whom an admins card waits for, as its asker's card says it. */
export const WAITING_FOR_ADMIN = 'an admin'


const orderList = (nums: readonly string[]) => `${nums.length === 1 ? 'Order' : 'Orders'} ${nums.join(', ')}`

/** #487: the groups in words: "Orders 9001, 9002 went out. Order 424242 was refused. Order 9003 is unclear." */
export function partialText(g: PartialGroups): string {
  const parts: string[] = []
  if (g.sent.length > 0) parts.push(`${orderList(g.sent)} went out.`)
  if (g.refused.length > 0) parts.push(`${orderList(g.refused)} ${g.refused.length === 1 ? 'was' : 'were'} refused.`)
  if (g.unclear.length > 0) parts.push(`${orderList(g.unclear)} ${g.unclear.length === 1 ? 'is' : 'are'} unclear.`)
  return parts.join(' ')
}

/**
 * A needs-check row's (or item's) words, with the groups a partly-sent call stored (#487) when there are any: "Part of
 * this went out. Orders 9001, 9002 went out. Order 424242 was refused. Check in the tool, then say whether it did."
 */
export function needsCheckText(resultJson: string | null): string {
  const partial = resultJson ? (JSON.parse(resultJson) as { partial?: PartialGroups }).partial : undefined
  if (!partial) return NEEDS_CHECK_TEXT
  return `${partial.sent.length > 0 ? 'Part of this went out. ' : ''}${partialText(partial)} Check in the tool, then say whether it went out.`
}
/** A failed row's words: the hub's code in plain words is the audit text's; the card keeps it short. */
export const FAILED_TEXT = 'It didn’t go out.'
export const SENT_TEXT = 'Sent.'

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
 * it ("Nothing here went out. Its changes moved to a new card. The agent was paused, so this needs your OK again.").
 */
export const batchMovedText = (why: string): string => `Nothing here went out. Its changes moved to a new card. ${why}`

/**
 * Stage 1 M3-B (N22): a batch that stopped part way, to its approver: what went out, and where the rest is now ("Paused:
 * 12 of 40 went out; the other 28 need a new OK").
 */
export function batchStoppedText(p: { sent: number; total: number; left: number; moved: boolean; why: string }): string {
  const rest = p.moved
    ? `The other ${p.left} ${p.left === 1 ? 'needs' : 'need'} a new OK on a new card.`
    : `The other ${p.left} ${p.left === 1 ? 'was' : 'were'} withdrawn.`
  return `${p.sent} of ${p.total} went out before this stopped. ${rest} ${p.why}`
}
