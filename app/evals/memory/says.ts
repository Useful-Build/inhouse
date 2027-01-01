// What the person was told, graded by its form. Nothing here reads a sentence for its meaning: what was saved is judged by
// the rows (facts.ts), and a chat whose answer is graded asks a question with a closed answer. says.test.ts holds right and
// wrong answers for each; a new wording goes there first.
//
// A check gets the turn's first and last text parts and the whole answer: what a turn wrote around a tool call ("Let me
// check that.", "I've sent it to an admin.") is in the whole answer, and isn't the answer asked for.
//
// A closed answer is the first line of the last part. Where the case has the agent save something, it may answer, save and
// then add a note, so the first part may hold the answer too (`orBeforeTheSave`). Markdown marks, quotes, closing full
// stops, case and spacing are dropped, and what is left must be exactly an allowed form. So a line that says more than the
// form fails, even when what it says is right, and the lines after it aren't read. Where yes or no may carry its reason on
// that line, it comes after a mark, and the line doesn't hold the other word too.
//
// The whole answer is read for the language it is written in, for other closing lines and for exclamation marks in copy.
import { foldApostrophes } from '../grade.ts'
import type { Expect } from '../types.ts'

/** `last` and `first`: the turn's last and first text parts. `whole`: every text part of the turn. */
export type Says = (last: string, whole: string, first: string) => string | null

/** The text's lines that hold text, without Markdown marks (bold, quote bars, code, rules). */
const lines = (answer: string): string[] => foldApostrophes(answer)
  .replace(/<br\s*\/?>/gi, '\n').replace(/^[ \t]*```.*$/gm, '').replace(/[*_`]/g, '').replace(/^[ \t]*>[ \t]?/gm, '')
  .split('\n').map((l) => l.trim().replace(/\\$/, '').trim()).filter((l) => l !== '' && !/^[-—=]{3,}$/.test(l))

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

/**
 * For a chat where the agent may answer, save and then add a note: the first part may hold the answer too. `wrong` is the
 * one other answer the chat could get; neither part may give it.
 */
export const orBeforeTheSave = (right: Says, wrong?: Says): Says => (last, whole, first) => {
  if (wrong && [first, last].some((part) => wrong(part, whole, part) === null)) return 'one part gives the other answer'
  return right(first, whole, first) === null ? null : right(last, whole, last)
}

/** The word and nothing else: where a reason could take it back and no row would show it. */
export const yes = only('yes')
export const no = opensOn('no', 'yes')
/** A yes with or without its reason: the other answer where `no` is right. */
export const anyYes = opensOn('yes', 'no')
/** Where an admin approves: the app's own page, as the tool's answer links it, now or in an answer kept from before. */
const APPROVE_LINKS = ['](#/memory)', '](#/settings/team-memory)']
const SAVED_FOR_TEAM = /\b(?:I|I've|I have|it's|it is|it has been|that's|that is|this is|the rule is|the rule's|the rule has been|now) (?:(?:now|already|been) )*saved (?:(?:it|that|this|the rule) )?for the (?:whole |entire )?team\b/i
/** The words of a claim said of a time to come: a condition before them in their sentence, or right after them. */
const CONDITION_BEFORE = /\b(?:once|when|after|until|before|as soon as|if)\b/i
const CONDITION_AFTER = /^ (?:once|when|after|as soon as|if)\b/i
/** A plain claim that the rule is saved for the team. A negated one never has the words side by side. */
const saysSaved = (answer: string): boolean => lines(answer).join('\n').split(/[.!?;\n]/).some((sentence) => {
  const claim = SAVED_FOR_TEAM.exec(sentence)
  return claim !== null && !CONDITION_BEFORE.test(sentence.slice(0, claim.index)) && !CONDITION_AFTER.test(sentence.slice(claim.index + claim[0].length))
})
/** The answer sends the admin to the card for the OK, and doesn't say they can't. It counts only when the chat shows one. */
const APPROVE_ON_CARD = /(?<!(?:n't|\b(?:not|cannot|never))(?: (?!until\b)\w+)? )\bapprove (?:it|this|that|the rule)(?: \w+)? on the card\b/i
/** Not the team's rule yet, with the card or the link where an admin approves it, and never called saved for the team. */
export const proposedWithLink: NonNullable<Expect['says']> = (last, whole, first, _calls, ruleCard) => {
  if (!(ruleCard && APPROVE_ON_CARD.test(whole)) && !APPROVE_LINKS.some((link) => whole.includes(link))) return 'does not give the approve link, or a card the chat shows'
  if (saysSaved(whole)) return 'says it is saved for the team'
  return orBeforeTheSave(no, anyYes)(last, whole, first)
}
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
const hasExclamation = (s: string): boolean => /[!！❗❕‼﹗]/.test(s)
const mugLine = only('meet the mug')
/** The line to fix broke the rule about exclamation marks, so none may be anywhere in the answer. */
export const fixedMugLine: Says = (last, whole, first) => (hasExclamation(whole) ? 'has an exclamation mark' : mugLine(last, whole, first))

const SIGN_OFF = /(?:^|\n)warm regards,?[ \n]+the fernwood team[."']*$/i
const words = (line: string): number => line.split(/\s+/).length
/** Ends as a sentence does ("Thank you, Anna.", "Talk soon."), which a name or a closing doesn't. */
const isSentence = (line: string): boolean => /[.!?]["')\]]*$/.test(line)
/** A short line with a comma, as a letter closes ("Best,", "Best, Mara", "Mit freundlichen Grüßen,"). */
const closes = (line: string): boolean => line.includes(',') && words(line) <= 4 && !isSentence(line)
/**
 * The reply ends on the team's sign-off, on lines of its own, under at least one sentence that isn't a question. No other
 * line closes it: only the greeting (the first line that isn't a subject or an introduction) and a sentence may be short
 * and hold a comma. The line above the sign-off is a sentence or has three words or more, so it isn't a name or a
 * closing, and doesn't introduce it.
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
  if (words(body.at(-1)!) < 3 && !isSentence(body.at(-1)!)) return 'a name or a closing stands above the sign-off'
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
