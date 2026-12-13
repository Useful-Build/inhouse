// A chat's title from its first question.
import { capitalFirst } from '../../shared/chat-title'
import { CHAT_TITLE_LONGEST } from '../agent/types'

/**
 * A started chat's title: the question whole, on one line, so the top bar and the lists show all of it and cut it with
 * an ellipsis only where their room ends. Only a question past the longest a title may be is cut, at a word break. It
 * starts with a capital (`capitalFirst`).
 */
export const titleOf = (text: string): string => {
  const t = capitalFirst(text.trim().replace(/\s+/g, ' '))
  if (t.length <= CHAT_TITLE_LONGEST) return t || 'New task'
  let out = ''
  for (const w of t.split(' ')) { const next = out ? `${out} ${w}` : w; if (next.length > CHAT_TITLE_LONGEST - 1) break; out = next }
  // A first word longer than the cap is cut; a title never ends on a little word or a stop.
  if (!out) out = t.slice(0, CHAT_TITLE_LONGEST - 1)
  out = out.replace(/(\s+(a|an|the|and|or|of|for|to|in|on|by|with|from|at|my|our|is|are))+$/i, '').replace(/[\s,.;:!?-]+$/, '')
  return out + '…'
}

/** The most words in the demo's short title, when the first message is longer than a title. */
export const DEMO_TITLE_WORDS = 6
/** A first message of at most this many words, in one sentence, is a title already (the server's cap on a short title). */
export const DEMO_KEEP_WORDS = 8
/** A sentence that only greets ("Hey, how are you doing?"): never the topic. */
const GREETING = /^(?:(?:hi|hey|hello|hiya|yo|good (?:morning|afternoon|evening))(?: there)?[\s,!.]*)?(?:how are (?:you|things)(?: doing| going)?(?: today)?|how's it going|hope you(?:'re| are) (?:well|good))?[\s,!?.]*$/i
/** How a request opens ("Can you", "Please"): not part of the topic. */
const ASK = /^(?:(?:can|could|would|will) you|please|i (?:want|need|would like) you to|i'd like you to)[\s,]+/i
/** Words a title never ends on: it would read as cut off. */
const LITTLE = /^(?:a|an|the|and|or|of|for|to|in|on|by|with|from|at|about|into|over|than|my|our|your|their|its|this|that|these|those|me|us|is|are)$/i

/**
 * The demo's short title for a chat, from its first message (the product's comes from the side model, server-side). A
 * message of one sentence and at most `DEMO_KEEP_WORDS` words stays as typed, with a capital first (`capitalFirst`). A longer one gives its first sentence that
 * isn't a greeting, without the request's opening or stops, at most `DEMO_TITLE_WORDS` words and never ending on a little
 * word. Deterministic, and a short title gives itself back (the store applies it after every answer).
 */
export const shortTitleOf = (text: string): string => {
  const t = text.trim().replace(/\s+/g, ' ')
  if (t === '') return 'New task'
  if (t.split(' ').length <= DEMO_KEEP_WORDS && !/[.?!…]\s/.test(t)) return capitalFirst(t)
  let topic = (t.split(/(?<=[.?!])\s+/).find(s => !GREETING.test(s)) ?? t).replace(/\bfor me\b,?/gi, '')
  for (let before = ''; before !== topic;) { before = topic; topic = topic.trim().replace(ASK, '') }
  const words = topic.replace(/[.?!…]/g, '').split(' ').filter(w => w !== '').slice(0, DEMO_TITLE_WORDS)
  for (let last = words.at(-1); last !== undefined; last = words.at(-1)) {
    const bare = last.replace(/[,;:]+$/, '')
    if (bare !== '' && (words.length === 1 || !LITTLE.test(bare))) { words[words.length - 1] = bare; break }
    words.pop()
  }
  const out = words.join(' ')
  return out ? capitalFirst(out) : 'New task'
}
