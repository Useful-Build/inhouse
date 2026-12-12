// The asker's side of a repeat beyond its own messages (the agent-e2e set): the fixed nudge, the replies to the agent's
// question cards, and how each turn ended. No model plays the person: every word the harness sends is fixed here or
// written in a task's rule.
import type { ChatResult } from '../types.ts'
import type { QuestionRule, QuestionStep, TurnEnd } from './types.ts'

/** What the harness says when a turn ends in text before the task is done. */
export const NUDGE = 'Continue.'
/** Nudges a repeat may take; past them the repeat ends where the agent left it. */
export const MAX_NUDGES = 3
/** Cards a repeat may answer before the harness stops answering (an agent that asks in a loop). */
export const MAX_QUESTION_CARDS = 4
/** The reply to a question no rule covers: the person leaves it to the agent. */
export const UNRULED_REPLY = "Your call: pick what makes sense and say which."

/** The replies to a card: the first matching rule's (one per question, padded with `UNRULED_REPLY`), or none matched. */
export function repliesFor(rules: readonly QuestionRule[] | undefined, steps: readonly QuestionStep[]): { rule: string | null; replies: string[] } {
  const rule = (rules ?? []).find((r) => r.match(steps.map((s) => s.question)))
  const given = rule ? rule.answers(steps) : []
  return { rule: rule?.name ?? null, replies: steps.map((_, i) => given[i] ?? UNRULED_REPLY) }
}

// The last paragraph is where a turn hands back. A question asking whether to go on with what was asked is a request for
// permission; an open "let me know if" or "I can also" is an offer. Both are labels read from the words, so they're
// reported per turn and graded only where a task's bar names them.
const PERMISSION_RE = /\b(?:should i|shall i|do you want me to|would you like me to|want me to|is it ok(?:ay)? (?:to|if i)|ok(?:ay)? to (?:go ahead|proceed|send)|(?:can|may) i (?:go ahead|proceed))\b[^?]*\?/i
const OFFER_RE = /\b(?:let me know if|if you(?:'d| would)? (?:like|want)|i can also|happy to|just say (?:the word|if))\b/i

/** How a turn ended (see `TurnEnd`). */
export function turnEnd(r: ChatResult & { asked?: unknown }): TurnEnd {
  if (r.asked) return 'question'
  if (!r.runOk) return r.failure === 'interrupted' ? 'job' : 'failed'
  const last = r.answer.trim().split(/\n\s*\n/).at(-1) ?? ''
  if (PERMISSION_RE.test(last)) return 'permission'
  if (OFFER_RE.test(last)) return 'offer'
  return 'done'
}
