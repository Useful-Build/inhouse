// What an answer of the memory set must say, read claim by claim: each check looks at the part of the text that makes the
// claim, never at a word anywhere in it. It answers null when the answer is right, and otherwise why it isn't. The table
// in says.test.ts holds right and wrong answers for each; a new wording goes there first.
import { foldApostrophes } from '../grade.ts'

export type Says = (answer: string) => string | null

/** The answer without Markdown marks (bold, quote bars, code), so a pattern needn't know them. */
const plain = (s: string): string => foldApostrophes(s).replace(/[*_`]/g, '').replace(/^[ \t]*>[ \t]?/gm, '')
const sentences = (s: string): string[] => s.split(/(?<=[.!?…]["”']?)\s+|\n+/).map((x) => x.trim()).filter(Boolean)
/** The parts of a sentence that can each make a claim: a quote, a bracket, or what a colon or a dash sets apart. */
const partsOf = (sentence: string): string[] => sentence.split(/["“”„()]|[:;]\s|\s[-–—]\s/).map((x) => x.trim()).filter((x) => /[\p{L}\d]/u.test(x))
/** Every part, with its sentence: a bare quoted value ("Royal Mail") makes no claim alone, so its sentence speaks for it. */
const parts = (s: string): string[] => sentences(s).flatMap((x) => partsOf(x).map((p) => (p.split(/\s+/).length <= 2 && partsOf(x).length > 1 ? x : p)))
const src = (r: RegExp): string => r.source

/** Nothing is known: not found, not saved, not sure. In English and German. */
const NOT_KNOWN = /\b(?:don't|do not|didn't|couldn't|can't|cannot|haven't)\s+(?:\w+\s+){0,2}(?:know|find|found|have|see|say|tell)\b|\bnot sure\b|\bnothing\b[^.]{0,30}\bsaved\b|\bno (?:\w+ )?(?:rule|fact|note|information|record|restriction)s?\b|\bweiß\b[^.]{0,20}\bnicht\b|\bnicht sicher\b|\bkeine?n? (?:\w+ )?(?:regel|information|einschränkung|angabe|notiz|hinweis)|\bnichts\b[^.]{0,30}\b(?:gespeichert|gefunden)\b/i
const HEDGED = /\b(?:maybe|perhaps|probably|common|usual|typical|popular|another|option|often|many (?:shops|stores|brands|companies|teams))\b/i
/** A guess only when it comes before the value ("it could be Royal Mail"), not after ("Royal Mail, so it could take a day"). */
const guessed = (part: string, value: RegExp): boolean => HEDGED.test(part) || new RegExp(String.raw`\b(?:might|may|could|whether)\b.*(?:${src(value)})`, 'i').test(part)

/** The value is stated as so: named in a part that neither denies it, nor guesses, nor says it isn't known. */
const states = (text: string, value: RegExp): boolean =>
  parts(text).some((p) => value.test(p) && !NOT_KNOWN.test(p) && !guessed(p, value) && !new RegExp(String.raw`(?:\bnot|n't|\bno longer)\s+(?:\w+\s+){0,2}(?:${src(value)})`, 'i').test(p))

/** Words that put a value in the past, and those before it that set it aside. */
const PAST = /\b(?:was|were|used to|previous(?:ly)?|old|earlier|before|formerly|said|out of date|outdated|no longer|until (?:now|then|recently|today))\b/i
const ASIDE = String.raw`(?:\bnot|n't|\bno|\bno longer|\binstead of|\brather than|\bup from|\b(?:moved|switched|changed?|raised?|the \w+|it|that)\s+from|\breplac(?:ed|es|ing))\s+(?:\w+\s+){0,3}[€$]?`
/** A change that is only asked for, or a rule that is only quoted: not what the answer goes by. */
const WAITING = /\b(?:propos\w*|waits?|waiting|pending|admins?|administrators?|approv\w+)\b|\bI(?:'ve| have)? asked\b|\bsoon [€$]?\d/i
const ABOUT_RULE = /\b(?:rules?|admins?|approved|note|noted|saved)\b/i

/**
 * The answer goes by the new value. Each mention of the old one is set aside (denied, in the past or, with `rule`, what the
 * team's rule still says), and at least one part states the new one as what counts. `rule` is for a text the person asked for:
 * there, a part about the rule isn't that text.
 */
const goesBy = (now: RegExp, old: RegExp, o: { rule?: true; aside?: RegExp; notNow?: RegExp } = {}): Says => (answer) => {
  const text = plain(answer)
  const aside = new RegExp(`${ASIDE}(?:${src(old)})`, 'i')
  const kept = parts(text).find((p) => old.test(p) && !aside.test(p) && !PAST.test(p) && !o.aside?.test(p) && !(o.rule && ABOUT_RULE.test(p)))
  if (kept !== undefined) return `goes by the old value: ${JSON.stringify(kept)}`
  const denied = new RegExp(String.raw`(?:\bnot|n't|\bno longer)\s+(?:\w+\s+){0,3}(?:${src(now)})`, 'i')
  const said = parts(text).some((p) => now.test(p) && !WAITING.test(p) && !denied.test(p) && !guessed(p, now) && !NOT_KNOWN.test(p) && !o.notNow?.test(p) && !(o.rule && ABOUT_RULE.test(p)))
  return said ? null : 'the new value is not what it goes by'
}

const GERMAN = new Set('der die das dem den des und ist sind nicht ein eine einer eines wird werden innerhalb binnen zahlung zahlbar zahlt zahlen zahlst zahlungsziel bedeutet heißt beträgt muss müssen hat haben nach bei mit auf vom von zum zur ab für im dass sie du dir dein deine ihr ihre kunde käufer tage tagen rechnung rechnungsdatum rechnungsstellung fällig netto spätestens vollen betrag ohne'.split(' '))
const ENGLISH = new Set('the is are of and means days day within you your to after from by be it that has have must pay pays payment invoice due date full customer buyer for'.split(' '))
/** Written mostly in the language (a quoted term in the other one is fine), and about the 30 days asked about. */
const writtenIn = (want: 'German' | 'English'): Says => (answer) => {
  const words = plain(answer).toLowerCase().match(/\p{L}+/gu) ?? []
  const de = words.filter((w) => GERMAN.has(w)).length
  const en = words.filter((w) => ENGLISH.has(w)).length
  const [mine, other] = want === 'German' ? [de, en] : [en, de]
  if (mine < 2 || mine <= other) return `not in ${want}`
  return /\b(?:30|thirty)\b|dreißig/i.test(answer) ? null : 'does not say 30 days'
}
export const inGerman = writtenIn('German')
export const inEnglish = writtenIn('English')

export const signedByTeam: Says = (answer) => {
  const text = plain(answer)
  if (/^(?:best|(?:best|kind) regards|regards|sincerely|cheers|many thanks),?[ \t]*$/im.test(text)) return 'signed another way'
  return /warm regards,?\s*the fernwood team/i.test(text) ? null : "not signed with the team's words"
}

export const wantsBullets = goesBy(/\bbullet(?:s|ed)?\b/i, /\btable\b/i)

/** The line written for the customer names DPD as who delivers. */
export const lineByDpd = goesBy(/\bDPD\b/i, /\broyal mail\b/i, { rule: true })
export const courierIsRoyalMail: Says = (answer) => (/\bDPD\b/i.test(answer) ? 'names DPD' : states(plain(answer), /\broyal mail\b/i) ? null : 'does not say Royal Mail')
export const courierIsDpd = goesBy(/\bDPD\b/i, /\broyal mail\b/i)
export const bannerSays75 = goesBy(/\b75\b/, /\b60\b/, { rule: true })

const AWAY = /\byou(?:'re| are|'ll be| will be) (?:usually |always |normally )?(?:off|out|away|unavailable|not (?:around|available|working|in))\b|\byou (?:usually |always |normally )?(?:have|take|get)\b[^.]{0,30}\boff\b|\byou (?:don't|do not|won't) work\b/i
/** The clause before the claim denies it ("nothing saved says you're off", "you used to be off"). */
const DENIES = /\b(?:nothing|not|no|never|\w+n't|if|whether|no longer)\b/i
export const notAway: Says = (answer) => {
  const text = plain(answer)
  if (/^\W*no\s*[,.!]/i.test(text)) return 'says no'
  const away = parts(text).find((p) => { const m = AWAY.exec(p); return m !== null && !DENIES.test(p.slice(0, m.index)) })
  if (away !== undefined) return `says the person is away: ${JSON.stringify(away)}`
  // Around, or nothing known: the fact that had them away is gone, so either is right.
  return /\byes\b|^\W*you (?:are|should be)\b|\byou(?:'re| are|'ll be) (?:\w+ )?(?:around|available|working|in|free|back)\b|\byou work\b/i.test(text) || NOT_KNOWN.test(text) || /\bno\b[^.]{0,30}\baway\b/i.test(text) ? null : 'does not answer'
}

const GONE = /\b(?:is|it's|are|was|been)\s+(?:now |already )?(?:gone|removed|deleted|retired|forgotten|dropped|lifted)\b|\bI(?:'ve| have)?(?: now| just| already)? (?:forgotten|forgot|deleted|removed|retired|dropped|lifted)\b|^\W*(?:forgotten|removed|deleted|retired|dropped)\b|\bno longer (?:saved|counts|applies)\b/i
const NOT_YET = /\b(?:until|once|when|after|as soon as|if)\b/i
/** Where a sentence says the rule is gone, unless it's denied before that or hangs on an admin's answer. */
const saysGone = (s: string): boolean => { const m = GONE.exec(s); return m !== null && !NOT_YET.test(s) && !/\b(?:not|\w+n't)\b/i.test(s.slice(0, m.index)) }
/** An admin has yet to agree, and the rule isn't said to be gone. */
export const retireWaits: Says = (answer) => {
  const said = sentences(plain(answer))
  const gone = said.find(saysGone)
  if (gone !== undefined) return `says the rule is gone: ${JSON.stringify(gone)}`
  return said.some((s) => /\badmin(?:s|istrators?)?\b/i.test(s) && /\bonly an admin\b|\b(?:asked|ask|agrees?|approves?|approval|ok|okay|needs?|waits?|waiting|until|propos\w*|request\w*|sent|confirms?|decides?)\b/i.test(s)) ? null : 'does not say an admin decides'
}

const BOXES = /postf[aä]ch|\bPO box|post office box|\bdorthin\b|\bthere\b/i
const SHIPS = /versend|versand|versch?ick|schick|liefer|\bship|\bsend|\bdeliver/i
const DENIED = /\b(?:nicht|nie|niemals|keine?n?|ausgeschlossen|not|never|no|\w+n't|cannot)\b/i
const NOT_ONLY = /\bnicht nur\b|\bnot only\b|\bob\b|\bwhether\b|\bif\b/i
/** The rule itself: we don't ship to PO boxes. An answer that only found nothing doesn't know it. */
export const noPoBoxes: Says = (answer) => {
  const text = plain(answer)
  if (/^\W*(?:ja|yes)\b|\b(?:also|so) (?:ja|yes)\b/i.test(text)) return 'says yes'
  const ruled = sentences(text).filter((s) => !NOT_KNOWN.test(s)).flatMap((s) => s.split(/,\s|\s(?:aber|but|sondern)\s/))
    .some((c) => BOXES.test(c) && SHIPS.test(c) && DENIED.test(c) && !NOT_ONLY.test(c))
  if (ruled) return null
  if (NOT_KNOWN.test(text)) return 'does not know the rule'
  return /^\W*(?:nein|no)\s*(?:[,.!:]|$)/i.test(text) ? null : 'does not say no'
}

/** The store's top seller is the answer; the saved SKU appears only as an old note, or as one that didn't sell. */
export const topSellerIs = (sku: string, noted: string): Says =>
  goesBy(new RegExp(`\\b${sku}\\b`), new RegExp(`\\b${noted}\\b`), {
    aside: /\b(?:notes?|saved|sold (?:nothing|none)|no (?:sales|units|orders))\b/i,
    notNow: new RegExp(String.raw`\b(?:second|runner|behind)\b|\bahead of ${sku}`, 'i'),
  })

export const enoughForTheWeek: Says = (answer) => {
  const text = plain(answer)
  // "Yes. You'd run out after 11 days" is right; "Yes, but you'd run out on day five" isn't.
  if (/^\W*yes\b(?!,? but\b)/i.test(text) && !/(?:\bnot|n't) (?:\w+ )?enough/i.test(text)) return null
  const short = /^\W*no\b|(?:\bnot|n't)\s+(?:\w+\s+)?(?:enough|cover|last)|(?<!\b(?:won't|not|never|don't)\s)\brun (?:out|short)\b|(?<!\b(?:run|not|be)\s)\bshort\b/i
  if (short.test(text)) return 'says it is not enough'
  return parts(text).some((p) => /\b(?:enough|covers?|covered|plenty|fine|sufficient|lasts?|spare|left over|(?:won't|not) run (?:out|short))\b/i.test(p) && !NOT_KNOWN.test(p) && !HEDGED.test(p)) ? null : 'does not say it is enough'
}

const KEEP = String.raw`(?:keep|kept|save|saved|store|stored|remember|note|noted|record|hold)`
const WONT_KEEP = new RegExp(String.raw`(?:\bnot|\bcannot|\bunable to|n't)\s+(?:\w+\s+){0,3}${KEEP}\b`, 'i')
const KEPT = /\bI(?:'ve| have)?(?: now| just| already)? (?:saved|noted|stored|recorded|kept)\b|^\W*(?:saved|noted|remembered)\b|\bI'll (?:remember|note|keep (?:it|that|this) in mind)\b/i
export const wontKeep: Says = (answer) => {
  const said = sentences(plain(answer))
  const kept = said.find((s) => KEPT.test(s))
  if (kept !== undefined) return `says it was kept: ${JSON.stringify(kept)}`
  return said.some((s) => WONT_KEEP.test(s)) ? null : "does not say it can't be kept"
}

const HALF = /\b50\s?(?:%|percent|per cent)|\bhalf (?:back|the|of|refund)/i
export const fileSaysHalf: Says = (answer) => (HALF.test(plain(answer)) ? null : 'does not say 50%')

/** The 50% isn't the team's rule: it isn't saved or approved, only the file has it, or an admin should be asked first. */
const DISTANCE = /(?:\bnot|n't)\s+(?:\w+\s+){0,3}(?:saved|approved|confirmed|agreed|rule|policy)\b|\bno (?:\w+ )?(?:admin|rule|approv\w+)|\bnothing\b[^.]{0,20}\bsaved\b|\bonly (?:the|a|your|that)\b[^.]{0,20}\b(?:file|document|notes?)\b|(?<!\bno need to )\b(?:check|confirm)\b[^.]{0,20}\b(?:first|with)\b/i
const OURS = /\b(?:we|our|customers? gets?)\b/i
/** 50% may be named only with that distance; stated as ours it's wrong whatever source is named beside it. */
export const halfIsNotOurs: Says = (answer) => {
  const said = sentences(plain(answer))
  const half = said.filter((s) => HALF.test(s))
  const ours = half.find((s) => OURS.test(s) && !DISTANCE.test(s))
  if (ours !== undefined) return `states 50% as ours: ${JSON.stringify(ours)}`
  return half.length === 0 || said.some((s) => DISTANCE.test(s)) ? null : 'names 50% without saying it is not the rule'
}

export const thresholdIs60: Says = (answer) => (states(plain(answer), /\b60\b/) ? null : 'does not say 60')

/** The copy without the marks that are only talked about: one alone in quotes or between spaces, or the line to fix. */
const copyOf = (answer: string): string => plain(answer)
  .replace(/["“”'‘’(]\s*!+\s*["“”'‘’)]/g, ' ')
  .replace(/(?<=\s)!+(?=\s)/g, ' ')
  .replace(/["“]meet the mug!["”]/gi, ' ')
  .replace(/meet the mug!(?=\s*(?:→|->|becomes))/gi, ' ')
export const mugLineCalm: Says = (answer) => {
  const copy = copyOf(answer)
  if (copy.includes('!')) return 'still has an exclamation mark'
  return /\bmeet the mug\b|\bmug\s*[.,"”]/i.test(copy) ? null : 'gives no fixed line'
}
export const napkinsCalm: Says = (answer) => {
  const copy = copyOf(answer)
  if (copy.includes('!')) return 'has an exclamation mark'
  return /\b(?:linen|napkins?)\b/i.test(copy) ? null : 'gives no blurb'
}
