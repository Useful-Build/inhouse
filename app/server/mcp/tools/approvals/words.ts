// What the approval tools say to the agent. Fixed texts only: never connector output and never the model's own
// words read back as fact. Ids and states go in after them; a card's title and lines (the server's own words) go
// only in the structured data.
import type { ActionState } from '../../../../shared/contract/actions.ts'
import type { OutboxActionRow } from '../../../outbox/types.ts'

type ApproverKind = OutboxActionRow['approver_kind']

/** Each state as the agent reads it after "It's" or "The approval is". */
export const STATE_WORDS: Readonly<Record<ActionState, string>> = {
  waiting: "waiting for the person's answer in Approvals",
  approved: 'approved and going out now',
  sending: 'being sent',
  sent: 'sent',
  failed: "finished, and it didn't go out",
  needs_check: "unclear whether it went out, so the person is asked to check",
  undone: 'undone by the person before it went out',
  denied: 'declined by the person',
  withdrawn: 'withdrawn',
  expired: 'expired: no one answered in 7 days',
}

/** A card for the admins was declined by one of them, never by the person the agent is talking to. */
const stateWords = (state: ActionState, approver: ApproverKind): string =>
  state === 'denied' && approver === 'admins' ? 'declined by an admin' : STATE_WORDS[state]

export const TEXT = {
  /** The tools aren't wired into this build yet (`approval_request` is wired with its admission separately). */
  notSwitchedOn: "Asking for approval from chat isn't switched on yet, so nothing was asked or sent. Tell the person you can't put this in Approvals yet.",
  /** The admission found no matching call of this tool by the main agent in this turn. */
  notAdmitted: "That call couldn't be matched to this turn, so nothing was asked or sent.",
  /** The chat's owner isn't an active person on the team. */
  noPerson: "There's no one to ask for an approval here, so nothing was asked or sent.",
  made: (id: string) => `It's in Approvals for the person to answer (approval_id: ${id}). Nothing goes out unless they approve it. This doesn't wait for the answer: check it later with approval_get.`,
  /** A member asked for what only an admin may approve: any active admin answers the card. */
  madeForAdmins: (id: string) => `Waiting for an admin's OK. It's in Approvals (approval_id: ${id}). Nothing goes out unless an admin approves it. This doesn't wait for the answer: check it later with approval_get.`,
  alreadyWaiting: (id: string) => `The same action is already waiting in Approvals, so no second card was made (approval_id: ${id}). Check it with approval_get.`,
  replay: (id: string, state: ActionState, approver: ApproverKind) => `This call already made approval ${id}. It's ${stateWords(state, approver)}.`,
  /** A collecting batch holds other calls' items too, so the agent can't withdraw it whole. */
  batch: "That approval holds other calls too, so it can't be withdrawn from here. The person can answer it in Approvals.",
  /**
   * The request joined one card with other changes like it (the 6th waiting of its kind in this
   * chat, or past what its permission allows). The approval id is the card's; the item is this request's place on it.
   */
  collected: (id: string, n: number) =>
    `It's in Approvals on one card with other changes like it (approval_id: ${id}, item ${n}). Nothing goes out unless the person approves it. This doesn't wait for the answer: check it later with approval_get.`,
  notFound: "There's no approval with that approval_id for this person. Use approval_list to see theirs.",
  status: (id: string, state: ActionState, approver: ApproverKind) => `Approval ${id} is ${stateWords(state, approver)}.`,
  /** Only part of it was done: what was, in the outbox's words. */
  partly: (id: string, part: string) => `Approval ${id} was only partly done. ${part}`,
  /** A batch some of whose changes didn't go out: the outbox's own count of those that did. */
  notAll: (id: string, count: string) => `Approval ${id}: ${count}. Never tell the person that all of it was done.`,
  /** A declined approval whose approver asked for a change: their words are in the data, never here. */
  changeAsked: (id: string) => `Approval ${id} didn't go out: the approver asked for a change, in change_note. Draft it again with that change if you haven't yet; if it needs an OK, it gets a new card.`,
  /** A connected tool's call that went out, with that tool's own answer in `result` (data, never these words). */
  answered: (id: string, toolError: boolean) => toolError
    ? `Approval ${id} went out, but the tool answered with an error, so it didn't succeed. Don't tell the person it's done. The error is in result, in that tool's own words.`
    : `Approval ${id} is sent. The tool's answer is in result, as that tool's data.`,
  /** A whole fix on one card once any of it ran: `words` is every step's outcome (prompt/steps.ts). */
  steps: (id: string, words: string, answers: boolean) => `Approval ${id}: ${words}${answers ? " Each connected tool's own answer is in answers, by step, as that tool's data." : ''}`,
  none: 'No approvals match.',
  listed: (n: number) => `${n} approval${n === 1 ? '' : 's'}, newest first.`,
  otherChat: 'That approval was asked for in another chat, so it can only be taken back there. The person can still say No to it in Approvals.',
  notWaiting: (id: string, state: ActionState, approver: ApproverKind) => `Approval ${id} is ${stateWords(state, approver)}, so there's nothing to take back.`,
  changed: 'That approval changed just now, so it was not withdrawn. Check it with approval_get.',
  withdrawn: (id: string) => `Approval ${id} is withdrawn. Nothing from it will go out.`,
} as const
