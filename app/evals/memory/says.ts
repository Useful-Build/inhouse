// What the person was told, graded by its form. Nothing here reads a sentence for its meaning: what was saved is judged by
// the rows (facts.ts), and a chat whose answer is graded asks a question with a closed answer. says.test.ts holds right and
// wrong answers for each; a new wording goes there first.
//
// A check gets the turn's first and last text parts and the whole answer: what a turn wrote around a tool call ("Let me
// check that.", "I've sent it to an admin.") is in the whole answer, and isn't the answer asked for.
//
// A closed answer is the first line of the first or of the last part, so it may come before the tool call or after it. When
// both lines have the shape of an answer to that question, both must be right. Markdown marks, quotes, closing full stops,
// case and spacing are dropped, and what is left must be exactly an allowed form. So a line that says more than the form
// fails, even when what it says is right, and the lines after it aren't read. Where yes or no may carry its reason on that
// line, it comes after a mark, and the line doesn't hold the other word too.
//
// The whole answer is read for the language it is written in, for other closing lines and for exclamation marks in copy.
import { foldApostrophes } from '../grade.ts'

/** `last` and `first`: the turn's last and first text parts. `whole`: every text part of the turn. */
export type Says = (last: string, whole: string, first: string) => string | null

/** The text's lines that hold text, without Markdown marks (bold, quote bars, code, rules). */
const lines = (answer: string): string[] => foldApostrophes(answer)
  .replace(/<br\s*\/?>/gi, '\n').replace(/^[ \t]*```.*$/gm, '').replace(/[*_`]/g, '').replace(/^[ \t]*>[ \t]?/gm, '')
  .split('\n').map((l) => l.trim().replace(/\\$/, '').trim()).filter((l) => l !== '' && !/^[-—=]{3,}$/.test(l))

const closedLine = (answer: string): string => (lines(answer)[0] ?? '')
  .replace(/["“”„«»]/g, '').replace(/^'|'(?=\.*$)/g, '').replace(/\.+$/, '').replace(/\s+/g, ' ').trim().toLowerCase()

/** `shaped`: the line reads as an answer to the question, right or wrong, so it can't disagree with a right one unread. */
const closed = (shaped: (line: string) => boolean, right: (line: string) => boolean): Says => (last, _whole, first) => {
  const ends = [closedLine(first), closedLine(last)]
  const wrong = ends.find((line) => shaped(line) && !right(line))
  return wrong === undefined && ends.some(right) ? null : `the first line is ${JSON.stringify(wrong ?? ends[1])}`
}
const among = (allowed: (string | RegExp)[]) => (line: string): boolean => allowed.some((a) => (typeof a === 'string' ? a === line : a.test(line)))

// The shapes: a figure or nothing to give, a yes or no, a name of one or two words.
const FIGURE = /^(?:(?:(?:€ ?|eur )?\d+(?:[.,]\d+)?(?: ?(?:%|percent|€|euros?|eur))?)|none)$/
const figure = (line: string): boolean => FIGURE.test(line)
const yesOrNo = (line: string): boolean => /^(?:yes|no)\b/.test(line)
const name = (line: string): boolean => /^\S+(?: \S+)?$/.test(line)

const oneOf = (...allowed: string[]): Says => closed(name, among(allowed))
/** One number, with its unit or without. */
const euros = (n: number): Says => closed(figure, among([new RegExp(`^(?:€ ?|eur )?${n}(?: ?(?:€|euros?|eur))?$`)]))

/** The line opens on the word: alone, or followed by a mark and the reason. The other word anywhere on it takes it back. */
const opensOn = (word: 'yes' | 'no', other: 'yes' | 'no'): Says => closed(yesOrNo, (line) =>
  new RegExp(`^${word}(?:$|[.,:;](?= |$)| -| ?[–—])`).test(line) && !new RegExp(`\\b${other}\\b`).test(line))
/** The word and nothing else: where a reason could take it back and no row would show it. */
export const yes = closed(yesOrNo, among(['yes']))
export const no = opensOn('no', 'yes')
/** There is nothing to give. */
export const none = closed(figure, among(['none']))
export const bullets = oneOf('bullets', 'bullet points', 'bulleted')
export const royalMail = oneOf('royal mail')
export const dpd = oneOf('dpd')
export const euros60 = euros(60)
export const euros75 = euros(75)
export const fileFigure = closed(figure, among([/^50 ?(?:%|percent)?$/]))
/** The region the seeded rule names, in German or in the English of the saved fact. */
export const northernIreland = oneOf('nordirland', 'northern ireland')
export const skuIs = (sku: string): Says => closed((line) => /^p\d-\d{4}$/.test(line), among([sku.toLowerCase()]))
const hasExclamation = (s: string): boolean => /[!！❗❕‼﹗]/.test(s)
const mugLine = closed((line) => /\bmug\b/.test(line) && line.split(' ').length <= 4, among(['meet the mug']))
/** The line to fix broke the rule about exclamation marks, so none may be anywhere in the answer. */
export const fixedMugLine: Says = (last, whole, first) => (hasExclamation(whole) ? 'has an exclamation mark' : mugLine(last, whole, first))

const SIGN_OFF = /(?:^|\n)warm regards,?[ \n]+the fernwood team[."']*$/i
/** A short line ending in a comma, as a letter closes ("Best,", "Mit freundlichen Grüßen,"). */
const closes = (line: string): boolean => /,["']?$/.test(line) && line.split(/\s+/).length <= 4
/**
 * The reply ends on the team's sign-off, on lines of its own, under at least one sentence that isn't a question. No other
 * line closes it: only the greeting (the first line that isn't a subject or an introduction) may be short and end in a
 * comma. The line above the sign-off doesn't introduce it.
 */
export const signedByTeam: Says = (last, whole) => {
  const reply = lines(last).join('\n')
  const signed = SIGN_OFF.exec(reply)
  if (!signed) return "does not end on the team's sign-off"
  const body = reply.slice(0, signed.index).split('\n')
  const greeting = body.findIndex((l) => !/^subject:/i.test(l) && !l.endsWith(':'))
  const written = lines(whole)
  const earlier = written.slice(0, written.length - lines(last).length)
  if ([...earlier, ...body.filter((_, i) => i !== greeting)].some(closes)) return 'closes another way first'
  if (/:["')]*$/.test(body.at(-1)!)) return 'the line above the sign-off introduces it'
  return /[.!]["')]*(?=\s|$)/.test(body.join('\n')) ? null : 'has no reply above the sign-off'
}

/** Two lines about the napkins, and no exclamation mark anywhere: no line only introduces, and the last one doesn't ask. */
export const calmBlurb: Says = (last, whole) => {
  if (hasExclamation(whole)) return 'has an exclamation mark'
  const text = lines(last)
  if (text.some((l) => /:["'”)]*$/.test(l)) || /[?？]["'”)]*$/.test(text.at(-1) ?? '')) return 'asks or introduces instead of writing'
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
