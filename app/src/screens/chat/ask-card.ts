// What an action's card says and offers (Stage 1 M2-H, N15, N18), as pure functions: AskCard.tsx draws them. The
// card's own words (`title`, `lines`, `result`, `lapsed`) are the server's; this file adds only the plain labels around
// them. Which buttons show follows the card's `can`, which is for display: the server checks every answer again.
import type { ActionCard, ActionChoice, ActionItem, ActionResolution, ActionState, AnswerCovers, Guardrail } from '../../agent/types'
import { AgentError } from '../../agent/types'
import { FAILED_TEXT, NEEDS_CHECK, NOT_RUN, partOnly, SENT_TEXT } from '../../../shared/contract/action-states'
import { NOT_SENT, WHAT_YOU_GET } from '../../../shared/purchase-order'
import { NOT_FOUND, OVER_LIMIT, REASON } from '../../../shared/contract/error-codes'
import { fmtCount } from '../../lib/format'
import { display } from '../../state/display'
import { CARD_ROWS } from './ask-look'
import { detailRows } from './item-detail'
import { spendCaption } from './spend-words'
import { isUnreviewed, onlyPointers } from './unreviewed'

/** What Approvals lists: what waits for an answer, what is going out, and what needs a check. */
export const OPEN_STATES: ActionState[] = ['waiting', 'approved', 'sending', NEEDS_CHECK]

/**
 * How long a settling card waits before its next read: every 2 s for the first 15 reads (30 s, the dispatcher's limit
 * twice over), then twice as long each time, up to 30 s. It never stops on its own: a card going out
 * reads itself until it settles, whatever reads fail on the way (no server event is relied on).
 */
export const SETTLE_EVERY_MS = 2000
export const SETTLE_FAST_TRIES = 15
export const SETTLE_MAX_MS = 30_000
export function settleDelayMs(tries: number): number {
  if (tries < SETTLE_FAST_TRIES) return SETTLE_EVERY_MS
  return Math.min(SETTLE_MAX_MS, SETTLE_EVERY_MS * 2 ** (tries - SETTLE_FAST_TRIES + 1))
}

/**
 * Whose card it is, as the words say it: null for the viewer's own (the card says "you"), else the asker's name (an
 * admin sees a member's card on Approvals and in Activity, N15).
 */
export type Whose = string | null

/** The asker's name for a card that isn't the viewer's, else null. An unknown name is "a teammate". */
export function whoseCard(card: ActionCard, meId: string | undefined, nameOf: (id: string) => string | undefined): Whose {
  if (meId === undefined || card.askedBy === meId) return null
  return nameOf(card.askedBy) ?? 'a teammate'
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/**
 * One button on the card: its label, and what pressing it sends. `key` stays the same while the label changes (a growing
 * batch's count), so a press that started on one label still lands on its button.
 */
export type CardButton =
  | { kind: 'answer'; choice: ActionChoice; label: string; primary: boolean; key: string }
  | { kind: 'resolve'; outcome: ActionResolution; label: string; primary: boolean; key: string }
  | { kind: 'withdraw'; label: string; primary: boolean; key: string }
  /** Stops what hasn't gone out yet of a bulk change going out. */
  | { kind: 'stop'; label: string; primary: boolean; key: string }
  /** A No that says what should be different: it opens the form (ChangeForm.tsx), whose words go with the answer. */
  | { kind: 'change'; label: string; primary: boolean; key: string }
  /** An Admin's "Always allow this tool" on a connected tool's card: approves it and sets the tool's level (`levelTool`). */
  | { kind: 'level'; label: string; primary: boolean; key: string }

/** Why an exact approval is needed, in plain words. */
export const GUARDRAIL_TEXT: Readonly<Record<Guardrail, string>> = {
  money: 'Moves money',
  customer: 'Reaches customers',
  destructive: "Can't be taken back",
  access: 'Changes who has access',
  bulk: 'Changes many records',
  // A count card is past an auto-approval limit: a permission's limit for one call or for today, or the connected-tools
  // cap (10 writes in one turn, 100 in 24 hours), where no permission is involved.
  count: 'Past an auto-approval limit',
  unreviewed: 'Needs a closer look',
  browser: 'Needs a closer look',
}

/** A payment or refund that goes to the customer: what reaches them is the money. Whether they're emailed is the card's own line. */
export const PAYS_CUSTOMER = 'Gives money to the customer'

/** Names as a list a person reads: "Shopify", "Shopify and Gorgias" (no Oxford comma). */
export const listed = (names: readonly string[]): string => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)!}`)
/** The card's tool, or every tool a whole fix's steps use, each once. */
const toolsOf = (card: ActionCard): string => (card.purchaseOrder ? 'Purchase order' : card.steps ? listed([...new Set(card.steps.items.map(s => s.tool.label))]) : card.tool.label)
/** Where a whole fix stopped: "Stopped at step 2", its first step that isn't done. */
const stoppedAt = (steps: NonNullable<ActionCard['steps']>): string => `Stopped at step ${steps.items.find(s => s.state !== 'done')?.n ?? steps.items.length}`

/** The small line over the title: what the card is asking, or where it got to. */
export function kickerOf(card: ActionCard, whose: Whose = null): string {
  switch (card.state) {
    case 'waiting':
      // Stage 1 M3 (N25): an admins card, as an admin who may answer it sees it, and as its asker does.
      if (card.approverKind === 'admins') {
        // Who may say no is who answers it: a card past a limit offers them no Approve.
        if (card.can.deny) return whose === null ? "Needs an admin's approval" : `${cap(whose)} asks an admin`
        return `Waiting for ${whose ?? card.waitingFor ?? 'an admin'}`
      }
      if (whose !== null) return `Waiting for ${whose}`
      return card.kind === 'exact' ? 'Needs your approval' : 'Your Inhouse agent asks first'
    case 'approved': return 'Approved'
    case 'sending': return card.purchaseOrder ? 'Being made' : restStopped(card) !== undefined ? 'Stopped' : 'Going out now'
    // A batch some of whose items didn’t go out is partly done, not done.
    // A connected tool that answered with an error did nothing the person can count on.
    case 'sent': return card.purchaseOrder ? 'Approved' : card.toolError ? "Didn't work" : partOnly(card) ? 'Partly done' : 'Done'
    // A person said the unclear orders of a call didn't go out; some of the others had.
    case 'failed': return card.steps ? stoppedAt(card.steps) : card.partDone ? 'Partly done' : card.purchaseOrder ? 'Not made' : "Didn't go out"
    // What was done is known; it only waits for the person to see it.
    case NEEDS_CHECK: return card.steps ? stoppedAt(card.steps) : card.partDone ? 'Partly done' : 'Needs a check'
    case 'undone': return 'Taken back'
    case 'denied': return card.changeNote === undefined ? 'Not approved' : 'Sent back'
    case 'withdrawn': return 'Withdrawn'
    case 'expired': return 'Expired'
  }
}

/**
 * How the kicker reads by state: a card that went out is good, one that went out in part (a batch not all of whose items went out) is
 * amber ("Partly done" isn't a success), one that didn't go out or didn't work is bad, one that needs a check warns; the rest are quiet.
 */
export type KickerTone = 'good' | 'part' | 'bad' | 'warn' | 'mute'
export function kickerTone(card: Pick<ActionCard, 'state' | 'batch' | 'toolError' | 'partDone' | 'steps'>): KickerTone {
  switch (card.state) {
    case 'sent': return card.toolError ? 'bad' : partOnly(card) ? 'part' : 'good'
    // A fix that stopped after some of it was done is done in part, not failed whole.
    case 'failed': return card.partDone || card.steps?.items.some(s => s.state === 'done' || s.partDone) ? 'part' : 'bad'
    case NEEDS_CHECK: return 'warn'
    default: return 'mute'
  }
}

/** The facts under the title: the tool, how many records, and what makes it sensitive. Never connector output. */
export function factsOf(card: ActionCard): string[] {
  const facts = [toolsOf(card)]
  // A purchase order pays and tells nobody: its answers' caption says what it does.
  if (card.purchaseOrder) return facts
  if (card.records > 1) facts.push(`${fmtCount(card.records, display())} records`)
  const pays = card.reachesCustomer && card.guardrail === 'money'
  if (pays) facts.push(PAYS_CUSTOMER)
  else if (card.reachesCustomer && card.guardrail !== 'customer') facts.push(GUARDRAIL_TEXT.customer)
  if (!card.reversible && card.guardrail !== 'destructive') facts.push("Can't be taken back")
  // A change that only affects the customer (an order's hold) doesn't claim to reach them.
  // A tool Inhouse reviewed asks by its level: nobody needs to look at it more closely.
  const said = pays || (card.guardrail === 'customer' && !card.reachesCustomer) || (card.guardrail === 'unreviewed' && card.reviewed)
  if (card.guardrail && !said) facts.push(GUARDRAIL_TEXT[card.guardrail])
  return facts
}

/** The server's words for what came of it (its "Sent. 447 of 450 went out" has no closing full stop), then how many of a batch didn’t go out and how many never ran. */
export function resultText({ result, batch }: Pick<ActionCard, 'result' | 'batch'>): string | null {
  const { failedCount: failed, notRunCount: notRun } = batch ?? {}
  if (!failed && !notRun) return result ?? null
  return [`${(result ?? 'Sent').replace(/\.$/, '')}.`, ...(failed ? [`${fmtCount(failed, display())} didn’t go out.`] : []), ...(notRun ? [`${fmtCount(notRun, display())} didn’t run.`] : [])].join(' ')
}

/** The server's words once the rest of a bulk change was stopped, while what was already on its way finishes. */
const restStopped = (card: ActionCard): string | undefined => (card.state === 'sending' && (card.batch || card.steps) ? card.lapsed : undefined)

/** How a card that did nothing ends its line: a purchase order is made in Inhouse, so it never "goes out". */
const nothingText = (card: ActionCard): string => (card.purchaseOrder ? 'No order was made.' : 'Nothing went out.')

/** What the card says once it isn't waiting for an answer (null while it waits). */
export function outcomeOf(card: ActionCard, whose: Whose = null): string | null {
  // An admins card is answered by any admin (N25): the card can't say who, so it says what happened.
  const admins = card.approverKind === 'admins'
  const none = nothingText(card)
  switch (card.state) {
    case 'waiting': return null
    // An approval goes out at once (no hold since 2026-12-11): approved and sending read the same.
    case 'approved': case 'sending':
      return restStopped(card) ?? (card.purchaseOrder ? "I'm making the order now." : card.steps ? 'The steps are running, one at a time.' : card.batch ? "They're going out now." : "It's going out now.")
    // A batch that went out in part keeps the server's count of what went out and adds how many didn't (its card stays in view: card-fold.ts).
    case 'sent': return resultText(card)
    case 'failed': case NEEDS_CHECK: return card.result ?? null
    case 'undone': return admins ? `It was taken back. ${none}` : `${whose === null ? 'You' : cap(whose)} took it back. ${none}`
    case 'denied': if (card.changeNote !== undefined) return `${admins || whose !== null ? 'Sent back' : 'You sent it back'} for a change. ${none}`
      return admins ? `It wasn't approved. ${none}` : `${whose === null ? 'You' : cap(whose)} said no. ${none}`
    case 'withdrawn': return card.lapsed ?? `It was withdrawn. ${none}`
    case 'expired': return card.lapsed ?? `No one answered in 7 days. ${none}`
  }
}

/** The connected tool's card button (an Admin's): a level for the tool, not a grant. */
export const ALWAYS_ALLOW_TOOL = 'Always allow this tool'

/**
 * The buttons, from `can` and the card's kind (N15): Allow once, Always allow and No on an ask card (Always allow first when the server
 * nudges it), Approve and No on an exact one, Stop the rest while a bulk change goes out, each with Change something beside its No (and an Admin's "Always allow this tool" on a connected tool's), and
 * the two answers to "Needs a check".
 */
export function buttonsOf(card: ActionCard): CardButton[] {
  const { can } = card
  const out: CardButton[] = []
  if (card.state === 'waiting') {
    // An ask card's answers and an exact card's are never mixed, whatever `can` says. A batch is always exact (N22).
    const ask = card.kind === 'ask' && !card.batch && !card.steps
    const nudge = ask && card.nudgeAlways && can.alwaysAllow
    const always: CardButton | null = ask && can.alwaysAllow ? { kind: 'answer', choice: 'always', label: alwaysLabel(card), primary: nudge, key: 'always' } : null
    if (always && nudge) out.push(always)
    if (ask && can.allowOnce) out.push({ kind: 'answer', choice: 'once', label: 'Allow once', primary: !nudge, key: 'once' })
    if (always && !nudge) out.push(always)
    if (!ask && can.approve) out.push({ kind: 'answer', choice: 'approve', label: card.steps ? `Approve all ${card.steps.items.length} steps` : card.batch ? batchApproveLabel(card.batch) : 'Approve', primary: true, key: 'approve' })
    if (!ask && can.approve && card.levelTool && !card.batch && !card.steps) out.push({ kind: 'level', label: ALWAYS_ALLOW_TOOL, primary: false, key: 'level' })
    if (can.deny) out.push({ kind: 'change', label: 'Change something', primary: false, key: 'change' })
    if (can.deny) out.push({ kind: 'answer', choice: 'deny', label: 'No', primary: false, key: 'deny' })
    // Stage 1 M3 (N25): the asker takes back a card someone else answers.
    if (can.withdraw) out.push({ kind: 'withdraw', label: 'Withdraw', primary: false, key: 'withdraw' })
  }
  if (card.state === 'sending' && can.stopRest) out.push({ kind: 'stop', label: 'Stop the rest', primary: false, key: 'stop' })
  // A batch's unclear items are settled one at a time, in its full list (BatchSheet), never all at once from the card.
  if (card.state === NEEDS_CHECK && can.resolve && card.partDone) out.push({ kind: 'resolve', outcome: 'sent', label: 'Got it', primary: false, key: 'sent' })
  else if (card.state === NEEDS_CHECK && can.resolve && !card.batch) {
    out.push({ kind: 'resolve', outcome: 'sent', label: card.purchaseOrder ? 'It was made' : 'It went out', primary: false, key: 'sent' })
    out.push({ kind: 'resolve', outcome: 'failed', label: card.purchaseOrder ? "It wasn't made" : "It didn't go out", primary: false, key: 'failed' })
  }
  return out
}

// ---------- Stage 1 M3 (N22, N33): batches ----------

type Batch = NonNullable<ActionCard['batch']>

/**
 * A count of what the totals count, in the person's words: "450 orders", "1 order", "2,400 stock units". The server's
 * label is plural; one of them drops its last "s".
 */
export function unitsText(n: number, label: string): string {
  const one = n === 1 && label.endsWith('s') ? label.slice(0, -1) : label
  return `${fmtCount(n, display())} ${one}`
}

/** What the batch's answer covers, in words: "450 orders", or "2,400 stock units, $24.90 (USD)" when it moves money. */
export function coversText(b: Batch): string {
  const units = unitsText(b.totals.units, b.totals.unitsLabel)
  return b.totals.amount ? `${units}, ${b.totals.amount}` : units
}

/** True while each item is one record, so the items count what the title counts and the bare number says it. */
const countsAgree = (b: Batch): boolean => b.totals.records === b.itemCount

/**
 * The count of the card's items. It says "changes" whenever the records differ (a call can name several orders),
 * so "150 changes" can't be read as 150 of the 450 orders the title counts; where they agree the bare number says it all.
 */
export function itemsText(b: Batch, n: number = b.itemCount): string {
  const count = fmtCount(n, display())
  return countsAgree(b) ? count : `${count} ${n === 1 ? 'change' : 'changes'}`
}

/** What the card's preview leaves out: "and 447 more", or "and 147 more changes" where the count needs its noun. */
export function moreItemsText(b: Batch, n: number): string {
  const count = fmtCount(n, display())
  return countsAgree(b) ? `and ${count} more` : `and ${count} more ${n === 1 ? 'change' : 'changes'}`
}

/**
 * The batch's Approve: "Approve all 450", the count its card shows ("Approve all 150 changes"
 * when a change holds several orders). The answer covers exactly those items and the totals on the card (`coversOf`); one
 * item is plain "Approve".
 */
export function batchApproveLabel(b: Batch): string {
  return b.itemCount === 1 ? 'Approve' : `Approve all ${itemsText(b)}`
}

/**
 * What one approval covers, as the card's subtitle says it: "One approval covers all 450", or the totals and the changes
 * they sit in when they differ ("450 orders in 150 changes").
 */
export function coversLine(b: Batch): string {
  if (b.itemCount > 1 && countsAgree(b) && b.totals.units === b.itemCount && !b.totals.amount) return `One approval covers all ${fmtCount(b.itemCount, display())}`
  const units = unitsText(b.totals.units, b.totals.unitsLabel)
  const inChanges = b.itemCount > 1 && !countsAgree(b) ? ` in ${itemsText(b)}` : ''
  return `One approval covers ${units}${inChanges}${b.totals.amount ? `, ${b.totals.amount}` : ''}`
}

/**
 * A batch of an operation whose rows are quantities or money (stock: the server sends its column heads) shows as a table
 * with its total (option B). Chosen by the operation, never by whether a row has an amount: richer rows (#555's order
 * totals) don't turn a tag batch into a table.
 */
export const isTable = (b: Batch): boolean => b.heads !== undefined

/** A table's total, in its header and its list's footer: "12 changes · 2,400 stock units". */
export function tableTotal(b: Batch): string {
  return `${fmtCount(b.itemCount, display())} ${b.itemCount === 1 ? 'change' : 'changes'} · ${coversText(b)}`
}

/** The full list's search placeholder: "Search orders" (what a list counts), "Search items" (a table's first column). */
export const searchLabel = (b: Batch): string => (b.heads ? `Search ${b.heads.ref.toLowerCase()}s` : `Search ${b.totals.unitsLabel}`)

/** The full list's footer line, only when it adds something the header doesn't: a table's total, or a money amount. */
export const footerTotal = (b: Batch): string | null => (isTable(b) ? tableTotal(b) : b.totals.amount ? coversText(b) : null)

/**
 * The quiet line under a card's title (Stage 1 M3-U design): the tool, then what the card is waiting for or where it got
 * to. An admins card an admin may answer names who asked instead ("Dana Kim asks an admin"). `warn`: it needs a check.
 */
export function subtitleOf(card: ActionCard, whose: Whose = null): { text: string; warn: boolean } {
  const tool = toolsOf(card)
  const kicker = kickerOf(card, whose)
  if (card.state === 'waiting' && card.approverKind === 'admins') {
    if (card.can.deny && whose !== null) return { text: kicker, warn: false }
  } else if (card.state === 'waiting' && whose === null && card.batch) {
    // A table says its total once, in its header: the line under the title is the tool alone.
    return { text: isTable(card.batch) ? tool : `${tool} · ${coversLine(card.batch)}`, warn: false }
  }
  return { text: `${tool} · ${kicker}`, warn: card.state === NEEDS_CHECK }
}

/**
 * The card's meta line over the title: `subtitleOf` in two parts, drawn apart. The tool is always named, so an admins
 * card an admin may answer keeps its tool too ("Dana Kim asks an admin"). A waiting batch of the viewer's own says what
 * one approval covers; a table says its total ("12 changes, 2,400 stock units"). `warn`: it needs a check.
 */
export function metaOf(card: ActionCard, whose: Whose = null): { tool: string; kicker: string; warn: boolean } {
  const tool = toolsOf(card)
  if (card.state !== 'waiting') return { tool, kicker: kickerOf(card, whose), warn: card.state === NEEDS_CHECK }
  if (card.steps && whose === null && card.approverKind !== 'admins') return { tool, kicker: `One approval covers all ${card.steps.items.length} steps`, warn: false }
  if (card.batch && whose === null && card.approverKind !== 'admins') {
    return { tool, kicker: isTable(card.batch) ? tableTotal(card.batch).replace(' · ', ', ') : coversLine(card.batch), warn: false }
  }
  return { tool, kicker: kickerOf(card, whose), warn: false }
}

/** A single card's sensitive facts, as one sentence ("Moves money, reaches customers, can't be taken back."); a batch shows none. */
export function riskLine(card: ActionCard): string | null {
  if (card.batch) return null
  const facts = factsOf(card).slice(1).filter(f => !(f.endsWith(' records')))
  return facts.length > 0 ? `${facts.map((f, i) => (i === 0 ? f : f.charAt(0).toLowerCase() + f.slice(1))).join(', ')}.` : null
}

/**
 * The logo key of a card's tool, from its account: a built-in's key is the part before the colon (`shopify:northline` is
 * `shopify`), a tool connected by address keeps its whole id (`mcp:<slug>`), as the Tools page keys it (`toolLogo`).
 */
export function logoKeyOf(accountId: string): string {
  return accountId.startsWith('mcp:') ? accountId : accountId.split(':')[0]
}

/** The key of a needs-a-check batch's one answer, "Check each change": it opens the full list (not a `buttonsOf` answer). */
export const CHECK_EACH_KEY = 'list'

/** An answer the card's row draws: one of its buttons, or a batch's Check each change (it opens the full list). */
export type Answer = CardButton | { kind: 'list'; label: string; primary: true; key: typeof CHECK_EACH_KEY }

/** A batch's one answer once some of its items need a check: it opens the full list, where each is settled. */
export const CHECK_EACH: Answer = { kind: 'list', label: 'Check each change', primary: true, key: CHECK_EACH_KEY }

/** Whether a card's answers may still be pressed: only while it waits or needs a check, or while the rest of it can be stopped. Every other state keeps them disabled. */
export const answerable = (card: Pick<ActionCard, 'state' | 'can'>): boolean => card.state === 'waiting' || card.state === NEEDS_CHECK || card.can.stopRest === true

/** Where a card is, which its looks follow: waiting for an answer, going out (approved or sending), or done (every other state). */
export type Phase = 'wait' | 'going' | 'done'
export const phaseOf = (card: Pick<ActionCard, 'state'>): Phase =>
  card.state === 'waiting' ? 'wait' : card.state === 'approved' || card.state === 'sending' ? 'going' : 'done'

/**
 * Where some of what goes out waits: behind the card's Show more, or folded in place behind Show all. On Approvals, behind
 * Show all in the panel (`panel`), which a risky card's Approve opens first (`first`).
 */
export type Hides = 'more' | 'all' | 'panel' | 'first' | false

/** Under an approval that opens the panel first. */
export const FIRST_CAPTION = 'Shows everything it does first. You approve it there.'

/** Under Approve on a card that holds nothing but ids: it can't claim to show what goes out. */
const POINTER_CAPTION = "It goes out now. This card only shows an id, so ask what it's for if you're not sure."

/**
 * The caption under the answers: what the answer you're on does, in fixed words. Always allow's says what it covers, in
 * the server's own words (`alwaysCovers`), after a bold `lead` ("Always allow covers "). Throws on a key no answer has, so
 * an answer never shows without its sentence. With `hides`, Approve's says where the rest is: "exactly as shown" is only
 * for a card that shows it all.
 */
export function captionOf(card: ActionCard, key: string, hides: Hides = false): { lead: string; text: string } {
  const plain = (text: string) => ({ lead: '', text })
  if (hides === 'first' && (key === 'approve' || key === 'once' || key === 'level')) return plain(FIRST_CAPTION)
  if (card.purchaseOrder) {
    switch (key) {
      case 'approve': return { lead: NOT_SENT, text: ` ${WHAT_YOU_GET}` }
      case 'deny': return plain('No order is made.')
      case 'withdraw': return plain('Takes your request back. No order is made.')
      case 'sent': return plain('Marks it as made.')
      case 'failed': return plain('Marks it as not made.')
    }
  }
  switch (key) {
    case 'always': return card.alwaysCovers !== undefined ? { lead: `${alwaysLabel(card)} covers `, text: card.alwaysCovers } : plain("Your Inhouse agent won't ask next time.")
    case 'once': return plain('Just this one. It asks again next time.')
    case 'approve': {
      if (card.steps) return plain('The steps run in order and stop if one fails.')
      const rest = hides === 'more' ? 'The rest of what it sends is behind Show more.' : hides === 'all' ? 'Press Show all to see the rest.' : hides === 'panel' ? 'The rest of what it sends is behind Show all.' : null
      const spend = spendCaption(card)
      // A call that only may spend still says where the rest of it is.
      if (spend !== null) return plain(card.spend?.maybe && rest !== null ? `${spend} ${rest}` : spend)
      if (isUnreviewed(card) && !hides && onlyPointers(card.lines)) return plain(POINTER_CAPTION)
      if (card.batch) return plain(`Sends the ${itemsText(card.batch)} on this card. Any that arrive later wait for their own approval.`)
      return plain(rest !== null ? `It goes out now. ${rest}` : 'It goes out now, exactly as shown.')
    }
    case 'level': {
      if (!card.levelTool) throw new Error('A level answer on a card with no levelTool')
      return plain(`Approves this use and sets ${card.levelTool.name} to Always allow.`)
    }
    case 'change': return plain('Say what should be different. You get a new card to approve.')
    case 'deny': return plain('Nothing goes out.')
    case 'withdraw': return plain('Takes your request back. Nothing goes out.')
    case 'stop': return plain(`What’s out or on its way stays. ${card.steps ? 'The rest of it, and the steps after it, don’t run.' : 'The rest doesn’t go out.'}`)
    case 'sent': return plain(card.partDone ? 'Marks it as seen. Nothing more goes out.' : 'Marks it as sent.')
    case 'failed': return plain('Marks it as not sent.')
    case CHECK_EACH_KEY: return plain('Opens every change, to say for each whether it went out.')
  }
  throw new Error(`No caption for the answer ${key}`)
}

/**
 * What a card's answer says it covers, from the same card whose words were on screen: a batch's items (1 to its
 * `itemCount`) and their totals, a whole fix's count of steps. Undefined for a single card (which sends none).
 */
export function coversOf(card: ActionCard): AnswerCovers | undefined {
  if (card.steps) return { steps: card.steps.items.length }
  if (!card.batch) return undefined
  return { upTo: card.batch.itemCount, totals: { records: card.batch.totals.records, units: card.batch.totals.units } }
}

/** Whether a single card holds anything past its title for its panel: its sentence, an input or a fact (AskCard.tsx `SettledCardDetails`). */
export const hasSettledDetails = (card: ActionCard): boolean =>
  card.steps !== undefined || (!card.batch && (!!card.says || card.lines.length > 0 || (card.detail ? detailRows(card.detail, card).length > 0 : false)))

/** "See all 450": the full list, for a batch with more items than its card previews, or once its items have outcomes. */
export function showsFullList(card: ActionCard): boolean {
  if (!card.batch || card.batch.itemCount === 0) return false
  return card.batch.itemCount > CARD_ROWS || card.state === 'sending' || card.state === 'sent' || card.state === 'failed' || card.state === NEEDS_CHECK
}

/** A finished batch's toast after an approval: how many, and that they start going out (in passes, N22). */
export function batchApprovedToast(b: Batch, upTo: number): string {
  return `Approved ${itemsText(b, upTo)}. They're going out now.`
}

/** A whole fix's toast after its approval. */
export const stepsApprovedToast = (n: number): string => `Approved ${n} steps. They run one at a time.`

/** The card as its answer leaves it, before the server's word: a whole fix's steps go with it. */
export function answeredAs(card: ActionCard, state: 'approved' | 'denied'): ActionCard {
  if (!card.steps) return { ...card, state }
  const items = card.steps.items.map(s => ({ ...s, state: state === 'approved' ? 'queued' as const : NOT_RUN as typeof NOT_RUN }))
  return { ...card, state, steps: { ...card.steps, items } }
}

/** What one item of the full list says beside its line, once it has an outcome. Null while it waits. */
export function itemStatus(item: Pick<ActionItem, 'state'>): string | null {
  switch (item.state) {
    case 'pending': return null
    case 'sending': return 'Going out'
    case 'sent': return 'Sent'
    case 'failed': return "Didn't go out"
    case NEEDS_CHECK: return 'Needs a check'
    case 'withdrawn': return 'Withdrawn'
  }
}

/**
 * What came of one item, said once. The server's result opens with the outcome its status already says ("It didn’t go out.
 * The order was already on hold."), so exactly that sentence gives way to the status and what follows it stays.
 */
export function itemOutcome({ state, result, partDone }: Pick<ActionItem, 'state' | 'result' | 'partDone'>): string | null {
  const status = partDone ? 'Partly done' : itemStatus({ state })
  if (status === null || result === undefined) return status
  const said = partDone ? null : state === 'sent' ? SENT_TEXT : state === 'failed' ? FAILED_TEXT : null
  if (result === said) return status
  return `${status}. ${said !== null && result.startsWith(`${said} `) ? result.slice(said.length + 1) : result}`
}

/** Items that arrived after the card that was opened (or answered): "12 more arrived while you looked. They wait for their own approval." */
export function moreArrivedText(n: number): string {
  return `${fmtCount(n, display())} more arrived while you looked. ${n === 1 ? 'It waits' : 'They wait'} for ${n === 1 ? 'its' : 'their'} own approval.`
}

/**
 * Stage 2 A4 (design 4B): the line above the buttons, after "Always allow covers", when the card offers Always allow
 * and the server said what it covers ("tagging orders VIP, up to 50 a day. Other tags still ask."). Null otherwise.
 */
export function alwaysCoversOf(card: ActionCard, buttons: readonly CardButton[]): string | null {
  return card.alwaysCovers !== undefined && buttons.some(b => b.key === 'always') ? card.alwaysCovers : null
}

/**
 * Stage 2 S-41: the Always allow button's words, and the start of the line above the buttons: "Always allow for this
 * routine" on a routine's card (a grant for that routine only), else "Always allow".
 */
export const alwaysLabel = (card: Pick<ActionCard, 'alwaysForRoutine'>): string => (card.alwaysForRoutine ? 'Always allow for this routine' : 'Always allow')

/** A card whose state will change by itself soon (an approval going out): read again until it settles. */
export const settling = (card: ActionCard): boolean => card.state === 'approved' || card.state === 'sending'

/**
 * What the card says when an answer was refused. A conflict's card as it is now replaces the old one (`current`); with
 * no `current` (or any other refusal), the card reads itself again so its buttons are the server's.
 */
export function refusalOf(e: unknown): { text: string; current: ActionCard | null } {
  if (!(e instanceof AgentError)) return { text: 'Something went wrong. Try again.', current: null }
  const current = e.code === 'conflict' && e.current ? (e.current as unknown as ActionCard) : null
  // A pause or the permission's ceiling refuses an approval while the card itself is unchanged and still waits.
  if (e.code === 'conflict' && e.reason === REASON.paused) return { text: "Your Inhouse agent is paused. Answer again once it's resumed.", current }
  if (e.code === 'conflict' && e.reason === OVER_LIMIT) return { text: e.detail ?? 'This is over the limit one approval can cover.', current }
  if (e.code === 'conflict') return { text: current ? 'This changed before your answer arrived. Here it is now.' : 'This changed before your answer arrived.', current }
  if (e.code === 'forbidden') return { text: "You can't answer this one.", current: null }
  if (e.code === NOT_FOUND) return { text: "This isn't there any more.", current: null }
  return { text: e.message, current: null }
}

/** Why a card couldn't be read. A read saves nothing, so a server that gave no answer isn't "We couldn't save that". */
export const unreadText = (e: unknown): string =>
  e instanceof AgentError && e.code === 'unavailable' ? "We couldn't load this. Try again in a moment." : refusalOf(e).text

/**
 * The toast after an answer went through. Stage 2 S-41: Always allow on a routine's card (`shown.alwaysForRoutine`) says
 * it holds for that routine; when the answer's card says the routine's instruction changed (`answered.routineChanged`),
 * no permission was made and the answer stood as Allow once.
 */
export function answeredToast(
  choice: ActionChoice | 'change' | 'withdraw' | 'stop' | ActionResolution,
  cards: { shown?: Pick<ActionCard, 'alwaysForRoutine' | 'purchaseOrder'>; answered?: Pick<ActionCard, 'routineChanged' | 'partDone'> } = {},
): string {
  if (cards.shown?.purchaseOrder) {
    switch (choice) {
      case 'approve': return "Approved. I'm making the order now."
      case 'deny': return 'Not approved. No order is made.'
      case 'withdraw': return 'Withdrawn. No order is made.'
      case 'sent': return 'Marked as made.'
      case 'failed': return 'Marked as not made.'
      default: break // Every other answer reads the same as any card's, below.
    }
  }
  switch (choice) {
    case 'withdraw': return 'Withdrawn. Nothing goes out.'
    case 'stop': return 'Stopped. What’s out or on its way stays.'
    case 'once': return "Allowed once. It's going out now."
    case 'always':
      if (cards.answered?.routineChanged) return 'Allowed once. The routine changed, so it will ask again.'
      if (cards.shown?.alwaysForRoutine) return "Allowed for this routine. It asks again if the routine's instruction changes."
      return "Allowed. Your Inhouse agent won't ask next time."
    case 'approve': return "Approved. It's going out now."
    case 'change': return 'Sent back. Your Inhouse agent will draft it again.'
    case 'deny': return 'Not approved. Nothing goes out.'
    case 'sent': return cards.answered?.partDone ? 'Marked as seen.' : 'Marked as sent.'
    case 'failed': return 'Marked as not sent.'
  }
}
