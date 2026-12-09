// A chat's title from its first question.
import { CHAT_TITLE_LONGEST } from '../agent/types'

/**
 * A started chat's title: the question whole, on one line, so the top bar and the lists show all of it and cut it with
 * an ellipsis only where their room ends. Only a question past the longest a title may be is cut, at a word break.
 */
export const titleOf = (text: string): string => {
  const t = text.trim().replace(/\s+/g, ' ')
  if (t.length <= CHAT_TITLE_LONGEST) return t || 'New chat'
  let out = ''
  for (const w of t.split(' ')) { const next = out ? `${out} ${w}` : w; if (next.length > CHAT_TITLE_LONGEST - 1) break; out = next }
  // A first word longer than the cap is cut; a title never ends on a little word or a stop.
  if (!out) out = t.slice(0, CHAT_TITLE_LONGEST - 1)
  out = out.replace(/(\s+(a|an|the|and|or|of|for|to|in|on|by|with|from|at|my|our|is|are))+$/i, '').replace(/[\s,.;:!?-]+$/, '')
  return out + '…'
}
