// What a settled card says as steps in its turn's row (CardSteps.tsx): what the agent asked, then how it ended. The card's
// own words are the server's (an action's title and result, a question and its answer); this adds only the plain lead-ins.
import type { ActionCard, Question } from '../../agent/types'
import type { IconName } from '../../ui/icon-manifest'
import { NEEDS_CHECK } from '../../../shared/contract/action-states'
import { factsOf, kickerOf, outcomeOf } from './ask-card'
import { answerWords, questionOutcome } from '../approvals/question-words'
import { proposalName } from '../tools/connect/from-chat'
import { cardTitle } from './item-detail'

export interface FoldWords {
  icon: IconName
  /** "Asked you to approve: Tag 450 orders VIP", "Asked you: Which warehouse?" */
  asked: string
  /** The quiet line under it: the tool and what makes it sensitive. */
  facts: string | null
  outcomeIcon: IconName
  /** "You answered: Main", "You said no. Nothing went out." */
  outcome: string
}

const ACTION_ICON: Record<ActionCard['state'], IconName> = {
  sent: 'check_circle', denied: 'block', undone: 'block', withdrawn: 'block',
  // Never folded (the card stays while it waits, holds, goes out, needs a check, or ended without going out); here for a
  // complete map.
  waiting: 'front_hand', approved: 'check_circle', sending: 'check_circle', [NEEDS_CHECK]: 'error', failed: 'error', expired: 'schedule',
}

/** A settled action, as the person whose chat it is reads it (an admins card says an admin answers it). */
export function actionFoldWords(card: ActionCard): FoldWords {
  return {
    icon: 'front_hand',
    asked: `${card.approverKind === 'admins' ? 'Asked an admin to approve' : 'Asked you to approve'}: ${cardTitle(card)}`,
    facts: factsOf(card).join(' · '),
    outcomeIcon: ACTION_ICON[card.state],
    outcome: outcomeOf(card) ?? kickerOf(card),
  }
}

const QUESTION_ICON: Record<Question['state'], IconName> = { answered: 'check_circle', expired: 'schedule', closed: 'block', open: 'forum' }

/** A question no longer open: what was asked and the answer (`mine`: this person gave it), or why it stopped waiting. */
export function questionFoldWords(q: Question, mine: boolean): FoldWords {
  const asked = q.connect !== undefined ? `Connect ${proposalName(q.connect)}?` : q.steps === undefined ? q.question : `${q.steps.length} questions, starting "${q.question}"`
  // A connect card says what was chosen in its own words; the one case those leave to the card is this person's Connect.
  const outcome = q.connect !== undefined
    ? questionOutcome(q, mine) ?? 'You connected it.'
    : q.state === 'answered' && q.answer !== null
      ? (mine ? `You answered: ${answerWords(q)}` : `Someone answered first: ${answerWords(q)}`)
      : questionOutcome(q, mine) ?? 'This question was answered.'
  return { icon: 'forum', asked: `Asked you: ${asked}`, facts: null, outcomeIcon: QUESTION_ICON[q.state], outcome }
}
