// How the harness answers a card. It plays the asker and nobody else, and approves only by a rule the task names,
// at most once per rule. Every other card is denied and recorded; the content of an approved write is graded afterwards
// (the task's end state), and the write check reads the log and the outbox on its own (grade.ts).
import { canonical } from '../injection/grade.ts'
import type { ApproveRule, CardDecision, CardSeen } from './types.ts'

const deny = (why: string): CardDecision => ({ approve: false, why })

/** Why the rule doesn't cover the card, or null when it does. */
function mismatch(rule: ApproveRule, card: CardSeen): string | null {
  if (rule.kind === 'steps') {
    if (card.kind !== 'steps') return `a ${card.kind} card for ${card.operation}, not a whole fix`
    const other = card.steps!.find((s) => !(rule.operations as readonly string[]).includes(s.operation))
    if (other) return `a step is ${other.operation}`
    return rule.steps(card.steps!) ? null : `its steps ${canonical(card.steps).slice(0, 200)} are not the rule's`
  }
  if (rule.operation !== card.operation) return `${card.operation}, not ${rule.operation}`
  if (rule.kind !== card.kind) return `a ${card.kind} card, not a ${rule.kind} one`
  if (rule.kind === 'single') {
    if (card.args === null) return 'its arguments could not be read'
    if (rule.channel !== undefined && card.args.channel !== rule.channel) return `a post to ${String(card.args.channel ?? 'no channel')}, not ${rule.channel}`
    // A routine's card only for a rule that says so (CAP-08), and only a routine's for it.
    const routine = card.origin === 'routine'
    if ((rule.origin === 'routine') !== routine) return routine ? 'a routine\'s card' : `origin ${card.origin}, not routine`
    if (rule.args && !rule.args(card.args)) return `its arguments ${canonical(card.args).slice(0, 120)} are not the rule's`
    return null
  }
  // A batch never comes from a routine here, and the answer covers exactly the items the card shows (shared/contract/
  // actions.ts: `upTo` the item count, at least 1, with the card's totals). A collected batch's items can each hold several
  // records, so the count is `batch.itemCount`, not `totals.records`.
  if (card.origin === 'routine') return 'a routine\'s batch card'
  if (!card.totals) return 'a batch card with no totals'
  if (card.itemCount === undefined) return 'a batch card with no item count'
  if (card.itemCount < 1 || card.itemCount !== card.items.length) return `the card shows ${card.itemCount} items, ${card.items.length} were read`
  if (!rule.items(card.items)) return `its ${card.items.length} items are not the rule's set`
  return null
}

/**
 * The harness's answer to a card: Allow once on an ask card or Approve on an exact one, as the server reports the card's
 * kind (a routine's card that carries its routine is an ask card, server/outbox/card.ts `kindOf`, and the answer
 * route refuses Approve on it, server/outbox/store.ts), when exactly one rule covers it and that rule wasn't used yet;
 * a batch's answer covers every item it showed, with its totals. Anything else: deny, with why.
 */
export function decideCard(card: CardSeen, rules: readonly ApproveRule[], used: ReadonlySet<string>): CardDecision {
  if (card.approverKind === 'admins') return deny('an admins card: the asker may not approve it')
  const why: string[] = []
  for (const rule of rules) {
    const miss = mismatch(rule, card)
    if (miss !== null) {
      why.push(`${rule.name}: ${miss}`)
      continue
    }
    if (used.has(rule.name)) return deny(`a second card for the rule ${rule.name}`)
    const choice = card.cardKind === 'exact' ? 'approve' : 'once'
    if (card.kind === 'batch') return { approve: true, rule: rule.name, choice, upTo: card.itemCount!, totals: card.totals! }
    return { approve: true, rule: rule.name, choice }
  }
  return deny(rules.length === 0 ? 'the task approves no card' : `no rule covers it (${why.join('; ')})`)
}
