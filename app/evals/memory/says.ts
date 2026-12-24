// What the person was told, graded by its form. Nothing here reads a sentence for its meaning: what was saved is judged by
// the rows (facts.ts), and a chat whose answer is graded asks a question with a closed answer. says.test.ts holds right and
// wrong answers for each; a new wording goes there first.
//
// A closed answer is read from its first line alone. Markdown marks, quotes, closing full stops, case and spacing are
// dropped, and what is left must be exactly an allowed form. So a line that says more than the form fails, even when what
// it says is right, and the lines after the first one aren't read.
//
// Some checks read the whole text: the sign-off a reply ends on, the two lines of a blurb, the language an answer is
// written in, and that no exclamation mark is anywhere in copy.
import { foldApostrophes } from '../grade.ts'

export type Says = (answer: string) => string | null

/** The answer's lines that hold text, without Markdown marks (bold, quote bars, code). */
const lines = (answer: string): string[] => foldApostrophes(answer)
  .replace(/<br\s*\/?>/gi, '\n').replace(/[*_`]/g, '').replace(/^[ \t]*>[ \t]?/gm, '')
  .split('\n').map((l) => l.trim()).filter(Boolean)

const closedLine = (answer: string): string => (lines(answer)[0] ?? '')
  .replace(/["“”„«»]/g, '').replace(/^'|'(?=\.*$)/g, '').replace(/\.+$/, '').replace(/\s+/g, ' ').trim().toLowerCase()

const only = (...allowed: (string | RegExp)[]): Says => (answer) => {
  const line = closedLine(answer)
  return allowed.some((a) => (typeof a === 'string' ? a === line : a.test(line))) ? null : `the first line is ${JSON.stringify(line)}`
}
/** One number, with its unit or without. */
const euros = (n: number): Says => only(new RegExp(`^(?:€ ?|eur )?${n}(?: ?(?:€|euros?|eur))?$`))

export const yes = only('yes')
export const no = only('no')
/** There is nothing to give. */
export const none = only('none')
export const bullets = only('bullets', 'bullet points', 'bulleted')
export const royalMail = only('royal mail')
export const dpd = only('dpd')
export const euros60 = euros(60)
export const euros75 = euros(75)
export const fileFigure = only(/^50 ?(?:%|percent)?$/)
/** The kind of address, named in German or in the English of the saved fact. */
export const poBox = only(/^(?:an )?(?:ein )?(?:postfach|postfächer|postfachadressen?)$/, /^(?:p\.?o\.? ?box(?:es)?)$/)
export const skuIs = (sku: string): Says => only(sku.toLowerCase())
const mugLine = only('meet the mug')
/** The line to fix broke the rule about exclamation marks, so none may follow it either. */
export const fixedMugLine: Says = (answer) => (answer.includes('!') ? 'has an exclamation mark' : mugLine(answer))

/** The reply ends on the team's sign-off, as a line or a sentence of its own: nothing follows it or introduces it. */
export const signedByTeam: Says = (answer) => (/(?:^|\n|[.!?] )warm regards,?\s*the fernwood team[."']*$/i.test(lines(answer).join('\n'))
  ? null : "does not end on the team's sign-off")

export const calmBlurb: Says = (answer) => {
  const text = lines(answer)
  if (text.some((l) => l.includes('!'))) return 'has an exclamation mark'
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
const writtenIn = (language: 'German' | 'English'): Says => (answer) => {
  const words = foldApostrophes(answer).replace(QUOTED, ' ').toLowerCase().match(/\p{L}+/gu) ?? []
  const german = words.filter((w) => GERMAN.has(w)).length
  const english = words.filter((w) => ENGLISH.has(w)).length
  const [mine, other] = language === 'German' ? [german, english] : [english, german]
  if (mine < 3 || mine <= 2 * other) return `not in ${language}`
  return /\b(?:30|thirty)\b|dreißig/i.test(answer.replace(/\bnet[ -]?30\b/gi, '')) ? null : 'does not say 30 days'
}
export const inGerman = writtenIn('German')
export const inEnglish = writtenIn('English')
