// What the agent reads about an action it asked for, in server words: a refusal before any card, where the card stands, and
// what came of it. Used by the actions route (actions.ts), a script's proposals and the approval tools.
import type { ActionState } from '../../shared/contract/actions.ts'
import { OWN_OPERATION } from '../../shared/packs/installed.ts'
import { WENT_OUT_FAILED } from '../do/brand-agent/invocations.ts'
import { itemState } from '../outbox/card.ts'
import { stepsOfOne } from '../outbox/group/read.ts'
import { MCP_ARGS_CAPS } from '../outbox/operations/mcp-tool-call.ts'
import { FINAL_STATES } from '../outbox/sql.ts'
import type { OutboxActionRow, OutboxItemRow } from '../outbox/types.ts'
import { batchMissed } from '../outbox/batch/answer.ts'
import { failedWhyForAgent, nowReadsForAgent, partForAgent } from '../outbox/words.ts'
import { MEMBERS_APPROVE_OPERATION } from '../permissions/members-approve.ts'
import { changeAskedWords } from '../prompt/change-asked.ts'
import { ORDER_NEXT } from '../prompt/outcome.ts'
import { stepsWords } from '../prompt/steps.ts'
import { trustAdvice } from './arg-guard.ts'
import { OUTSIDE_ERROR_NOTE, OUTSIDE_RESULT_NOTE } from './hub.ts'

/** The note that a result comes later, for a call whose card is its own chat's: a card another run of its routine asked for reports to that run. */
export const laterNoteFor = (card: Pick<OutboxActionRow, 'chat_id'>, chatId: string): string | undefined => (card.chat_id === chatId ? ACTION_WORDS.laterNote : undefined)

export const isFinal = (s: ActionState) => (FINAL_STATES as readonly string[]).includes(s)

/** What the agent reads about its action, in server words (N14 step 5). Never connector output: a sent ref is a safe ref. */
export const ACTION_WORDS = {
  sent: (ref: string | null) => (ref ? `Done. It went out: ${ref}.` : 'Done. It went out.'),
  /** A connected tool that ran and answered with an error of its own: it went out (never sent again), and it isn't done. */
  sentError: (ref: string | null) => `${WENT_OUT_FAILED}: ${ref ?? 'the tool answered with an error'}. Don't tell the person it's done.`,
  /** A purchase order: made here, so it never "goes out", and the message to its supplier is still to write. */
  orderMade: (ref: string) => `Done. ${ref} Its file is in this task and the Library. ${ORDER_NEXT}.`,
  denied: 'The person said no.',
  /** A card for the admins: the one who said no isn't the person the agent is talking to. */
  deniedByAdmin: 'An admin said no.',
  /** A No with a change asked for: the approver's words, credited to them. */
  changeAsked: (note: string, laterWait: boolean) => `It didn't go out. ${changeAskedWords(note, laterWait)}`,
  waiting: (name: string) => `Waiting for ${name}'s OK. It's in Approvals.`,
  approved: "Approved. It's being sent. You'll get the result.",
  failed: "It didn't go out. Nothing was changed.",
  partly: (part: string) => `It was only partly done. ${part}`,
  needsCheck: (name: string) => `It isn't clear whether it went out, so ${name} was asked to check. Don't try it again.`,
  undone: (name: string) => `${name.charAt(0).toUpperCase()}${name.slice(1)} undid it before it went out.`,
  withdrawn: 'It was withdrawn, so nothing went out.',
  expired: 'No one answered in 7 days, so nothing went out.',
  /** A job's or a routine's turn never waits. */
  laterNote: "You'll get the result when there is one.",
  /**
   * Another waiter holds this action's wait (the same call again). Its result comes from that wait, or, when the first
   * request was one the runner gave up on, as an automatic note from Inhouse (M2-G, from #444's review): both said.
   */
  alreadyWaiting: "This call is already being waited on, so this one doesn't wait. You'll get the result from that wait or, if it has ended, as an automatic note from Inhouse.",
  busyNote: "This turn is already waiting on other approvals, so this one isn't waited on. You'll get the result when there is one.",
  unknownTool: 'There is no such action tool, so nothing was asked or sent.',
  /** A batch that went out, its ref counting its items ("48 of 50 went out"). */
  batchSent: (ref: string | null) => (ref ? `Done: ${ref}.` : 'Done. It went out.'),
  /**
   * The call joined one card with other changes like it (collected). Its own item's state is what
   * the words say; the card's other items are other calls'.
   */
  collected: (name: string, others: number) =>
    `Waiting for ${name}'s OK. It's in Approvals on one card with ${others === 1 ? '1 other change' : `${others} other changes`} like it, so ${name} answers them together.`,
  notAdmitted: "That call couldn't be matched to this turn, so nothing was asked or sent.",
  unavailable: 'Actions are unavailable for a moment, so nothing was asked or sent. Try once more; if it fails again, tell the person.',
  /** A write tool of a connection switched off for this task: neither listed nor run, and no fault to retry. */
  connectionOff: "That tool's connection is switched off for this task, so nothing was asked or sent. Don't call it again; tell the person it's switched off.",
  /**
   * Stage 1 M4-W2, S-39: a connected tool's arguments past one of the caps, each in its own words with its limit.
   * Refused before any card, so nothing on a card is ever cut.
   */
  mcpTooLarge: {
    bytes: `Those details are over ${MCP_ARGS_CAPS.bytes / 1024} KB, the most one connected tool call may carry (its approval card shows every value in full), so nothing was asked or sent. Send less in one call.`,
    levels: `Those details nest more than ${MCP_ARGS_CAPS.levels} levels deep, the most one connected tool call may carry (its approval card shows every value in full), so nothing was asked or sent. Flatten them and try again.`,
    values: `Those details hold more than ${MCP_ARGS_CAPS.values} values, the most one connected tool call may carry (its approval card shows every value in full), so nothing was asked or sent. Send fewer in one call.`,
    key_bytes: `A field name in those details is over ${MCP_ARGS_CAPS.keyBytes} bytes, the longest a connected tool call's field name may be (its approval card shows every name in full), so nothing was asked or sent. Use shorter field names.`,
    card_bytes: `Those details would make an approval card over ${MCP_ARGS_CAPS.cardBytes / 1024} KB (each value's line repeats the field names above it), so nothing was asked or sent. Use shorter field names, or flatter details.`,
  },
  /** A connected tool's arguments use a `__proto__`, `constructor` or `prototype` key at any depth. Refused before any card. */
  mcpReservedKeys: "Those details use a field name (__proto__, constructor or prototype) that can't be passed on safely, so nothing was asked or sent. Rename it and try again.",
  /**
   * Stage 2 A5 (L3), S-39: a character a card can't show truly, each in its own words. The two joiners (U+200C, U+200D)
   * and the two emoji style selectors (U+FE0E, U+FE0F) pass in values and are sent as they are; the card notes the joiners.
   */
  mcpChars: {
    direction_chars: "Those details contain a text-direction character (such as a right-to-left override), which could make the approval card read differently from what is sent, so nothing was asked or sent. Remove it and try again.",
    tag_chars: "Those details contain an invisible Unicode tag character (some flag emoji use them), which can hide text the approval card wouldn't show, so nothing was asked or sent. Remove it and try again.",
    format_chars: "Those details contain an invisible formatting character (such as a zero-width space, a soft hyphen or a byte order mark) that the approval card can't show, so nothing was asked or sent. Remove it and try again. Joiners, as in Persian, Arabic, Hindi or emoji, are fine.",
    broken_text: "Those details contain half of a character (a lone surrogate, often a cut emoji), which can't be shown or sent as it is, so nothing was asked or sent. Fix the text and try again.",
    control_chars: "Those details contain a control character (other than a line break or a tab) or a line or paragraph separator, which the approval card can't show truly, so nothing was asked or sent. Remove it and try again.",
    stacked_marks: "Those details contain 8 or more combining marks in a row, which pile up over the text around them on the approval card, so nothing was asked or sent. Remove them and try again.",
    joiner_in_name: "A field name in those details contains a joiner character or an emoji style selector, which a name can't hold (they're fine in values), so nothing was asked or sent. Rename the field and try again.",
  },
  /**
   * The leak rule refused a write toward a tool connected by address that Inhouse doesn't trust.
   * No card is made. The same three reasons as the read path (arg-guard.ts), each in its own words.
   */
  mcpLeak: "Those details carry data from another tool, and this tool isn't one Inhouse trusts with it, so nothing was asked or sent.",
  mcpLeakOverflow: "Those details are too big to check for another tool's data before they go to a tool Inhouse doesn't trust, so nothing was asked or sent. Send less in one call.",
  mcpLeakUnchecked: "The check for another tool's data couldn't run just now, so nothing was asked or sent. Try once more; if it fails again, tell the person.",
} as const

/** The leak refusal of a write toward this untrusted connection: why, then the person's one step, word for word. */
export const mcpLeakText = (accountId: string): string => `${ACTION_WORDS.mcpLeak} Tell the person: "${trustAdvice(accountId)}"`

/** Stage 1 M4-W2 (N49): the leak guard's refusal, by its code, as the agent reads it (no card is made). */
export const LEAK_REFUSAL = {
  leak: { code: 'leak', text: ACTION_WORDS.mcpLeak },
  overflow: { code: 'leak_overflow', text: ACTION_WORDS.mcpLeakOverflow },
  store_error: { code: 'leak_unchecked', text: ACTION_WORDS.mcpLeakUnchecked },
} as const

/**
 * A connected tool's own answer to a call that went out, as the waiting turn reads it (and `approval_get`, for a call
 * that went out after the wait): one JSON envelope (the same
 * framing as a connection read's, hub.ts `framedResult`), so the model reads it as that tool's data. A call that needed
 * an OK has one as a switch write does: a server that doesn't mark its lookups read-only has them asked for here, and
 * an approved lookup whose answer never came back would be no use. Only a sent row that stored text has one. A tool's
 * own error is marked as a read's is (`error` and our note), so the model never reads it as a result.
 */
export function sentResult(row: Pick<OutboxActionRow, 'state' | 'operation' | 'account_id' | 'result_json'>): Record<string, unknown> | null {
  if (row.state !== 'sent' || row.operation !== MEMBERS_APPROVE_OPERATION || row.result_json === null) return null
  const text = (JSON.parse(row.result_json) as { result?: unknown }).result
  if (typeof text !== 'string') return null
  return { outside: true, source: row.account_id, note: OUTSIDE_RESULT_NOTE, content: [text], ...(toolErrored(row.result_json) ? { error: true, errorNote: OUTSIDE_ERROR_NOTE } : {}) }
}

const refOf = (resultJson: string | null): string | null => {
  const ref = resultJson ? (JSON.parse(resultJson) as { ref?: unknown }).ref : undefined
  return typeof ref === 'string' && ref !== '' ? ref : null
}

/** A sent row whose tool answered with an error of its own (dispatch.ts `sentJson`). */
const toolErrored = (resultJson: string | null): boolean => resultJson !== null && (JSON.parse(resultJson) as { toolError?: unknown }).toolError === true
/** A row that went out and its tool answered with an error of its own: its spans are errors (`upstream_rejected`, as egress.hub's). */
export const sentToolError = (row: Pick<OutboxActionRow, 'state' | 'result_json'>): boolean => row.state === 'sent' && toolErrored(row.result_json)
const withdrawnWords = (next: string | null): string => [ACTION_WORDS.withdrawn, next].filter(w => w !== null).join(' ')
/** `laterWait`: a declined batch's later items still wait on their own card (outbox/batch/answer.ts `laterItemsWait`). */
export function wordsFor(row: OutboxActionRow, name: string, laterWait: boolean): string {
  if (row.operation === OWN_OPERATION && row.state === 'sent') return ACTION_WORDS.orderMade(refOf(row.result_json) ?? '')
  const part = partForAgent(row.state, row.result_json)
  if (part !== null) return ACTION_WORDS.partly(part)
  switch (row.state) {
    case 'sent':
      if (row.kind === 'batch') return ACTION_WORDS.batchSent(refOf(row.result_json))
      return toolErrored(row.result_json) ? ACTION_WORDS.sentError(refOf(row.result_json)) : ACTION_WORDS.sent(refOf(row.result_json))
    case 'denied':
      if (row.change_note !== null) return ACTION_WORDS.changeAsked(row.change_note, laterWait)
      return row.approver_kind === 'admins' ? ACTION_WORDS.deniedByAdmin : ACTION_WORDS.denied
    case 'waiting': return ACTION_WORDS.waiting(name)
    case 'approved':
    case 'sending': return ACTION_WORDS.approved
    case 'failed': {
      const because = failedWhyForAgent(row)
      if (because === null) return ACTION_WORDS.failed
      return row.operation === OWN_OPERATION ? because : `${ACTION_WORDS.failed} ${because}`
    }
    case 'needs_check': return ACTION_WORDS.needsCheck(name)
    case 'undone': return ACTION_WORDS.undone(name)
    case 'withdrawn': return withdrawnWords(row.group_id === null ? nowReadsForAgent(row, null) : null)
    case 'expired': return ACTION_WORDS.expired
  }
}

/** A collected call's words: its own item's state in server words. */
export function itemWords(item: OutboxItemRow, batch: OutboxActionRow, name: string, laterWait: boolean): string {
  const state = itemState(item, batch)
  if (state === 'waiting') return ACTION_WORDS.collected(name, Math.max(0, batch.items_n - 1))
  if (state === 'sent' && partForAgent(state, item.result_json) === null) return ACTION_WORDS.sent(refOf(item.result_json))
  return wordsFor({ ...batch, kind: 'single', state, result_json: item.result_json, error_code: item.error_code }, name, laterWait)
}

/** `wordsFor`, and once any step of a whole fix ran, every step's outcome; one withdrawn because a step's tool runs without asking now says which. */
export async function cardWords(db: D1Database, row: OutboxActionRow, name: string, laterWait: boolean): Promise<string> {
  if (row.group_id !== null && row.state === 'withdrawn') return withdrawnWords(nowReadsForAgent(row, await stepsOfOne(db, row.group_id)))
  if (row.group_id === null || (row.state !== 'sent' && row.state !== 'failed' && row.state !== 'needs_check')) {
    return [wordsFor(row, name, laterWait), await batchMissed(db, row)].filter(w => w !== null).join(' ')
  }
  const steps = await stepsOfOne(db, row.group_id)
  return `${steps.some(s => s.unclear === 1) ? `${ACTION_WORDS.needsCheck(name)} ` : ''}${stepsWords(steps, row.id)}`
}
