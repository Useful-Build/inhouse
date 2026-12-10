// A question's answer: one of its options, or the person's own words. No zod, so the composer and the demo use the same
// rules as the server (shared/contract/questions.ts builds the route's schema on them).

/** The longest answer a person may type in their own words. */
export const QUESTION_ANSWER_MAX_CHARS = 1000

/**
 * The characters a typed answer never keeps: controls other than the line break and the tab, the line and paragraph
 * separators, half characters, and every invisible one (bidi controls, tag characters, zero-width spaces and the like)
 * but the two joiners and the two emoji style selectors that emoji and some scripts need.
 */
const NOT_KEPT = /[\0-\x08\x0B-\x1F\x7F-\x9F\u2028\u2029]|\p{Cs}|(?![\u200C\u200D\uFE0E\uFE0F])[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu

/**
 * A typed answer as it is sent and kept: line breaks as `\n`, none of `NOT_KEPT`, one joiner where several ran, trimmed. The composer cleans what the
 * person typed with it, and the server takes only words that are already clean, so the words the agent reads are the
 * words the person saw.
 */
export function ownWords(text: string): string {
  // A run of joiners joins no more than one does, and could hide in words that read the same: one is kept.
  return text.replace(/\r\n?/g, '\n').replace(NOT_KEPT, '').replace(/([\u200C\u200D])[\u200C\u200D]+/g, '$1').trim()
}

/** Own words the server takes: clean, not empty, within the cap. */
export const cleanOwnWords = (text: string): boolean => text !== '' && text.length <= QUESTION_ANSWER_MAX_CHARS && ownWords(text) === text

/** An answer as the route takes it (shared/contract/questions.ts `AnswerQuestionInputSchema`). */
export type QuestionAnswer = { choice: string } | { text: string }

/**
 * What an answer stores: the option chosen, or the person's own words (words that are exactly an option are that
 * option). Null when it can't be this question's: a choice that isn't one of its options, own words that aren't clean,
 * or own words on a connect card, whose Connect and Not now are the only answers its flow knows.
 */
export function storedAnswer(q: { options: readonly string[]; connect: boolean }, answer: QuestionAnswer): string | null {
  if ('choice' in answer) return q.options.includes(answer.choice) ? answer.choice : null
  if (!cleanOwnWords(answer.text)) return null
  return q.options.includes(answer.text) || !q.connect ? answer.text : null
}

/** The question was answered in the person's own words, not with one of its options. */
export const inOwnWords = (q: { answer: string | null; options: readonly string[] }): boolean => q.answer !== null && !q.options.includes(q.answer)
