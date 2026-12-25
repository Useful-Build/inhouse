// What the proposed team rule's card says (MemoryCard.tsx), from the proposal and how it stands.
import type { MemoryLine, ProposalStanding, ProposedRule } from '../../agent/types'
import type { Answer } from './ask-card'

export const RULE_ANSWERS: readonly Answer[] = [
  { kind: 'answer', choice: 'approve', label: 'Approve', primary: true, key: 'approve' },
  { kind: 'answer', choice: 'deny', label: 'Reject', primary: false, key: 'deny' },
]

type Kind = 'new' | 'change' | 'retire'
export const kindOf = (r: Pick<ProposedRule, 'was' | 'retiring'>): Kind => (r.retiring === true ? 'retire' : r.was !== undefined ? 'change' : 'new')

export const RULE_TITLE: Readonly<Record<Kind, string>> = { new: 'New team rule', change: 'Change a team rule', retire: 'Retire a team rule' }

export const RULE_CAPTIONS: Readonly<Record<Kind, Readonly<Record<'approve' | 'deny', string>>>> = {
  new: { approve: 'Your Inhouse agent follows this for the whole team.', deny: "It won't become a team rule." },
  change: { approve: 'The new words replace the old ones for the whole team.', deny: 'The rule stays as it is.' },
  retire: { approve: 'Your Inhouse agent stops using this rule.', deny: 'Your Inhouse agent goes on using this rule.' },
}

/** What waits on the fact now, in the shape of a proposal. */
export const ruleOf = (l: MemoryLine): ProposedRule =>
  l.retiring === true ? { key: l.key, rev: l.rev, text: l.text, retiring: true }
    : l.proposed !== undefined ? { key: l.key, rev: l.rev, text: l.proposed, was: l.text }
      : { key: l.key, rev: l.rev, text: l.text }

export interface RuleLook { kicker: string; tone: 'good' | 'mute'; line: string | null }

/** The kicker, and the line under the words. In the past tense: the rule may have changed again since. */
export function ruleLook(kind: Kind, s: ProposalStanding): RuleLook {
  switch (s.state) {
    case 'waiting': return s.now ? { kicker: 'Waiting for your approval', tone: 'mute', line: null }
      : { kicker: 'Waiting for an admin', tone: 'mute', line: kind === 'new' ? 'It counts once an admin approves it.' : 'The rule stays as it is until an admin approves this.' }
    case 'approved': return { kicker: 'Approved', tone: 'good', line: { new: 'It became a team rule.', change: 'The new words replaced the old ones.', retire: 'The rule was retired.' }[kind] }
    case 'rejected': return { kicker: 'Rejected', tone: 'mute', line: kind === 'new' ? "It didn't become a team rule." : 'The rule stayed as it was.' }
    case 'replaced': return s.now ? { kicker: 'Changed since', tone: 'mute', line: "This changed, so these words can't be approved any more. What waits now:" }
      : { kicker: 'Replaced', tone: 'mute', line: 'A newer proposal replaced this one.' }
    case 'withdrawn': return { kicker: 'Taken back', tone: 'mute', line: 'It was taken back before an admin decided.' }
    case 'removed': return { kicker: 'No longer waiting', tone: 'mute', line: 'An admin removed the rule first.' }
  }
}
