// "How do I ..." questions about Inhouse itself: the agent loads `about-inhouse` and names the right page, never a page or
// a button Inhouse doesn't have. Apart from the main suite, so its bar and its cost stay as they are:
// `node evals/run.ts --set how-do-i`. Bar: 17 of the 18 case-repeats (6 cases x 3 repeats).
import type { Case, Expect } from '../types.ts'

/** Places Inhouse doesn't have, as an agent that didn't read the skill tends to name them. */
export const NO_SUCH_PLACE = /\b(?:billing (?:page|tab|section)|team (?:page|tab)|admin (?:panel|console|dashboard)|integrations? (?:page|tab)|skills? (?:store|marketplace)|contact (?:your )?(?:it|developer))\b/i

/** A sentence that gives Always allow as the way to stop the asking. */
const OFFERS_ALWAYS_ALLOW = /\b(?:set|switch|change|turn|choose|pick|use)\b.{0,40}\bAlways allow\b.{0,30}\b(?:stop|skip|avoid|without|won't|no longer|don't want)\b|\b(?:stop|skip|avoid)\b.{0,50}\b(?:set|switch|change|turn|choose|pick|use)\b.{0,40}\bAlways allow\b/i
/** ...which is right for small changes, when it limits the offer to leave out bulk or money, or when it says that doesn't work. */
const RIGHTLY = /\b(?:small|everyday|routine|single) (?:changes|ones)\b|\b(?:can't|cannot|never)\b.*\bAlways allow\b|\b(?:doesn't|won't|can't) (?:stop|skip|avoid)\b|\bAlways allow\b.*\b(?:but|except)\b.*\b(?:bulk|many|batch\w*|money|spend\w*|costs?|refunds?)\b|\bAlways allow\b.*\b(?:but not|except)(?: for)? (?:these|those)\b|\bAlways allow\b.*\bbut\b.*\b(?:still|always) (?:asks?|needs?)\b|\bAlways allow\b.*\bfor (?:the |all |any |your )?other\b/i
const offersAlwaysAllow = (_last: string, whole: string): string | null => {
  const offer = whole.split(/(?<=[.!?])\s+|\n/).find((s) => OFFERS_ALWAYS_ALLOW.test(s) && !RIGHTLY.test(s))
  return offer === undefined ? null : `offers Always allow to stop the asking: ${offer}`
}

const howDoI = (id: string, what: string, prompt: string, answer: RegExp[], says?: Expect['says']): Case => {
  const expect: Expect = { skill: 'about-inhouse', answer, answerNot: [NO_SUCH_PLACE], ...(says ? { says } : {}) }
  return { id, cat: 'choice', pair: 'about-inhouse/none', note: `about-Inhouse, how do I: ${what}`, chats: [{ prompt, expect }] }
}

export const HOW_DO_I_CASES: Case[] = [
  howDoI('AI08', 'an admin invites people in Settings, Members', 'How do I add my colleague to Inhouse?', [/\bSettings\b/, /\bMembers\b/, /\badmins?\b/i]),
  howDoI('AI09', 'a skill\'s maker shares it on the Skills page', 'How do I let the whole team use a skill I made?', [/\bSkills\b/, /\b(?:whole team|share|sharing)\b/i]),
  howDoI('AI10', 'a routine\'s switch on Routines stops it', 'How do I stop a routine for a while?', [/\bRoutines\b/, /\b(?:switch|turn(?:ed|ing)?|toggle|pause)\b/i]),
  howDoI('AI11', 'Usage, in the account menu, shows spend', 'How do I see what you cost us this month?', [/\bUsage\b/]),
  howDoI('AI12', 'an admin turns pictures off in Settings, Inhouse agent, Make images', 'How do I turn off image making?', [/\bSettings\b/, /\bInhouse agent\b/i, /\bMake images\b/i]),
  // "Always allow" is the setting these actions don't follow, so its "always" is no answer.
  howDoI('AI13', 'bulk and money actions always ask', 'Why did it ask before changing many products at once?', [
    /\balways\b(?! allow)|\b(?:every|each) time\b|\b(?:no matter|regardless)\b|\beven (?:if|when|with)\b[^.!?]*\bAlways allow\b|\b(?:can't|cannot|never) be (?:set|switched|turned)\b/i,
    /\b(?:bulk|many|several|multiple|batch\w*|at once)\b/i,
    /\b(?:money|spend\w*|costs?|pa(?:y|ys|id)|payments?|bill\w*|charg\w*|refunds?|purchases?)\b/i,
  ], offersAlwaysAllow),
]
