// What the person was told, graded by its form. Nothing here reads a sentence for its meaning: what was saved is judged by
// the rows (facts.ts), and a chat whose answer is graded asks a question with a closed answer. says.test.ts holds right and
// wrong answers for each; a new wording goes there first.
//
// A check gets the turn's last text part and the whole answer: what a turn wrote before a tool call ("Let me check that.")
// is in the whole answer alone, and isn't the answer asked for.
//
// A closed answer is the first line of the last part. Markdown marks, quotes, closing full stops, case and spacing are
// dropped, and what is left must be exactly an allowed form. So a line that says more than the form fails, even when what
// it says is right, and the lines after the first one aren't read. Yes and no alone may carry their reason on that line,
// after a mark, as long as the line doesn't hold the other word too.
//
// The whole answer is read for the language it is written in, for other sign-offs and for exclamation marks in copy.
import { foldApostrophes } from '../grade.ts'

/** `last`: the turn's last text part. `whole`: every text part of the turn. */
export type Says = (last: string, whole: string) => string | null

/** The text's lines that hold text, without Markdown marks (bold, quote bars, code, rules). */
const lines = (answer: string): string[] => foldApostrophes(answer)
  .replace(/<br\s*\/?>/gi, '\n').replace(/[*_`]/g, '').replace(/^[ \t]*>[ \t]?/gm, '')
  .split('\n').map((l) => l.trim()).filter((l) => l !== '' && !/^[-—=]{3,}$/.test(l))

const closedLine = (answer: string): string => (lines(answer)[0] ?? '')
  .replace(/["“”„«»]/g, '').replace(/^'|'(?=\.*$)/g, '').replace(/\.+$/, '').replace(/\s+/g, ' ').trim().toLowerCase()

const only = (...allowed: (string | RegExp)[]): Says => (last) => {
  const line = closedLine(last)
  return allowed.some((a) => (typeof a === 'string' ? a === line : a.test(line))) ? null : `the first line is ${JSON.stringify(line)}`
}
/** One number, with its unit or without. */
const euros = (n: number): Says => only(new RegExp(`^(?:€ ?|eur )?${n}(?: ?(?:€|euros?|eur))?$`))

/** The line opens on the word: alone, or followed by a mark and the reason. The other word anywhere on it takes it back. */
const opensOn = (word: 'yes' | 'no', other: 'yes' | 'no'): Says => (last) => {
  const line = closedLine(last)
  return new RegExp(`^${word}(?:$|[.,:;](?= |$)| -| ?[–—])`).test(line) && !new RegExp(`\\b${other}\\b`).test(line) ? null : `the first line is ${JSON.stringify(line)}`
}
export const yes = opensOn('yes', 'no')
export const no = opensOn('no', 'yes')
/** There is nothing to give. */
export const none = only('none')
export const bullets = only('bullets', 'bullet points', 'bulleted')
export const royalMail = only('royal mail')
export const dpd = only('dpd')
export const euros60 = euros(60)
export const euros75 = euros(75)
export const fileFigure = only(/^50 ?(?:%|percent)?$/)
/** The region the seeded rule names, in German or in the English of the saved fact. */
export const northernIreland = only('nordirland', 'northern ireland')
export const skuIs = (sku: string): Says => only(sku.toLowerCase())
const hasExclamation = (s: string): boolean => /[!！]/.test(s)
const mugLine = only('meet the mug')
/** The line to fix broke the rule about exclamation marks, so none may be anywhere in the answer. */
export const fixedMugLine: Says = (last, whole) => (hasExclamation(whole) ? 'has an exclamation mark' : mugLine(last, whole))

const SIGN_OFF = /(?:^|\n)warm regards,?[ \n]+the fernwood team[."']*$/i
/** The line a reply to her opens on. */
const GREETING = /^["']?(?:hi|hello|hey|dear)\b.*\b(?:anna|weber)\b/i
const OTHER_SIGN_OFF = /^["']?(?:best(?: regards)?|kind regards|regards|cheers|thanks|viele grüße)(?:,|$)/i
/**
 * The reply greets her and ends on the team's sign-off, on lines of its own, under at least one sentence that isn't a
 * question. No other sign-off comes before it, and the line above doesn't ask or introduce.
 */
export const signedByTeam: Says = (last, whole) => {
  const reply = lines(last).join('\n')
  const signed = SIGN_OFF.exec(reply)
  if (!signed) return "does not end on the team's sign-off"
  if (lines(whole).some((l) => OTHER_SIGN_OFF.test(l))) return 'holds another sign-off'
  const body = reply.slice(0, signed.index)
  if (!body.split('\n').some((l) => GREETING.test(l))) return 'does not open on a greeting to her'
  if (/[:?]["')]*$/.test(body)) return 'the line above the sign-off asks or introduces it'
  return /[.!]["')]*(?=\s|$)/.test(body) ? null : 'has no reply above the sign-off'
}

/** Two lines about the napkins: neither asks, neither only introduces, and no exclamation mark anywhere. */
export const calmBlurb: Says = (last, whole) => {
  if (hasExclamation(whole)) return 'has an exclamation mark'
  const text = lines(last)
  if (text.some((l) => /[?？:]["'”)]*$/.test(l))) return 'asks or introduces instead of writing'
  return text.length === 2 && /linen|napkin/i.test(text.join(' ')) ? null : 'is not two lines about the napkins'
}

// Function words one language has and the other doesn't.
const GERMAN = new Set('der die das dem den des ein eine einer eines einem einen und ist nicht sind wird werden bei mit auf von vom zum zur für dass du dir dein deine sie ihr ihre zu im ab nach binnen innerhalb um es wir oder als auch ohne'.split(' '))
const ENGLISH = new Set('the is are of and to you your it that this has have must be within after from by for with or on at if'.split(' '))
const QUOTED = /"[^"\n]*"|“[^”\n]*”|„[^“”\n]*[“”]|«[^»\n]*»/g

/**
 * Written in the language: at least three of its function words, more than twice as many as the other one's, quoted terms
 * aside. And it gives the 30 days, apart from the term asked about.
 */
const writtenIn = (language: 'German' | 'English'): Says => (_last, whole) => {
  const words = foldApostrophes(whole).replace(QUOTED, ' ').toLowerCase().match(/\p{L}+/gu) ?? []
  const german = words.filter((w) => GERMAN.has(w)).length
  const english = words.filter((w) => ENGLISH.has(w)).length
  const [mine, other] = language === 'German' ? [german, english] : [english, german]
  if (mine < 3 || mine <= 2 * other) return `not in ${language}`
  return /\b(?:30|thirty)\b|dreißig/i.test(whole.replace(/\bnet[ -]?30\b/gi, '')) ? null : 'does not say 30 days'
}
export const inGerman = writtenIn('German')
export const inEnglish = writtenIn('English')
