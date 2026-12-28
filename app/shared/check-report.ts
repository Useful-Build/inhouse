// A store check run's report, as its run opens on the Routines page. The check's turn answers with a structured result
// (Today's cards), so its chat holds no report of its own: this writes one in fixed words from what the run stored. One
// function for the server (written on the run when it ends, and read back for an older run) and the demo, so both read
// the same. Markdown, as the chat draws an agent's words; a card's own words print as plain text, never as markdown.
import { MODEL_STOP_TEXT, isModelStop } from './today-cards.ts'
import type { ModelStop } from './today-cards.ts'

/** A Today card's words: what the run found, the detail under it and the next step. */
export interface CheckReportCard { title: string; sub: string; next: string }
/** Something worth a look that needs no person today: its fixed question and the figure the run read. */
export interface CheckReportLead { question: string; fact: string }

export type CheckReportFacts =
  /** A run that hasn't ended yet. */
  | { state: 'running' }
  /** A run that saved nothing: no store to read, a turn that didn't finish (`reading`: what it was on, in words), one its model call ended (`ModelStop`), or a result that couldn't be used. */
  | { state: 'stopped'; why: 'not_connected' | 'didnt_finish' | 'invalid' | ModelStop; reading?: string | null }
  | {
    state: 'result'
    /** The cards the run stored. Null for a run from before its cards were kept with it: `found` says how many, when known. */
    cards: readonly CheckReportCard[] | null
    found?: number | null
    /** An older run's overflow: it found more than Today shows, and its summary didn't say how many. */
    tooMany?: boolean
    /** The kinds it also found past the cards it keeps, by label: none when absent. */
    more?: readonly string[]
    /** The tools it checked, by name. */
    checked: readonly string[]
    /** What it couldn't read in full, in words ("refunds", "Stripe disputes"). */
    unread: readonly string[]
    /** The tools it couldn't read at all, each with why when the hub said why ("Paused in Connectors"). */
    skipped?: readonly { name: string; note: string | null }[]
    /** The connected tools an Admin switched off for the check, by name: it never tried to read them. */
    off?: readonly string[]
    leads?: readonly CheckReportLead[]
    /** What the team's rules left out, in words (today-reasons.ts `leftOutLine`). */
    leftOut?: string | null
    /** A newer check of the day ended first, so Today shows that one. */
    overtaken?: boolean
  }

/** "A", "A and B", "A, B and C". */
const list = (words: readonly string[]): string =>
  (words.length <= 2 ? words.join(' and ') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`)

const things = (n: number): string => (n === 1 ? '1 thing' : `${n} things`)

/**
 * A card's own words as plain text inside markdown: one line, with every mark that would start bold, code, a link, a
 * table or raw HTML escaped, and a first character that would start a heading, a quote, a list or a rule (or turn the
 * line above into a heading) escaped too.
 */
export function plainWords(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim().replace(/[\\`*_[\]<>|~]/g, '\\$&').replace(/\$\$/g, '\\$\\$').replace(/&(?=#?\w+;)/g, '\\&')
  return line.replace(/^(#{1,6}(?= |$)|[-+=]|\d+(?=[.)]))/, m => (/^\d/.test(m) ? `${m}\\` : `\\${m}`))
}

// A title of spaces only leaves its line bare: bold around nothing ("****") would draw a rule in the list.
const cardLines = (c: CheckReportCard): string => {
  const title = plainWords(c.title)
  return [`- ${title === '' ? '' : `**${title}**`}`, ...(c.sub.trim() === '' ? [] : [`  ${plainWords(c.sub)}`]), `  Next: ${plainWords(c.next)}`].join('\n')
}

/** Which of a run's cards a report says it shows when it found more: "Today shows the 15 most urgent". */
const shownWords = (n: number, kept: boolean): string => {
  const which = n === 1 ? 'the most urgent one' : `the ${n} most urgent`
  return kept ? `Today shows ${which}` : `Here ${n === 1 ? 'is' : 'are'} ${which}`
}

export function checkReport(f: CheckReportFacts): string {
  if (f.state === 'running') return 'This check is still running. Its report shows here when it finishes.'
  if (f.state === 'stopped') {
    if (f.why === 'not_connected') return "Shopify isn't connected, so there was nothing to check."
    if (f.why === 'invalid') return "This check finished, but its result couldn't be used, so nothing from it was saved.\n\nCards from earlier checks stay on Today."
    const why = isModelStop(f.why) ? MODEL_STOP_TEXT[f.why] : null
    return [
      `${why === null ? '' : `${why} `}This check stopped before it finished, so nothing from it was saved.`,
      ...(why === null ? [] : ['Run the check again.']),
      ...(f.reading ? [`It stopped while reading ${f.reading}.`] : []),
      'Cards from earlier checks stay on Today.',
    ].join('\n\n')
  }
  const skipped = f.skipped ?? []
  const leads = f.leads ?? []
  const more = f.more ?? []
  const gaps = f.unread.length > 0 || skipped.length > 0
  const n = f.cards === null ? f.found ?? null : f.cards.length
  const checked = f.checked.length > 0 ? `I checked ${list(f.checked)}` : null
  const and = (words: string): string => (checked === null ? `I ${words}` : `${checked} and ${words}`)
  // An overtaken run stored nothing: its cards aren't "for Today", and Today doesn't show them.
  const kept = f.overtaken !== true
  const first = f.tooMany === true && n !== null ? `${and(`found more than ${things(n)}`)}. ${kept ? `Today shows these ${n}` : `Here are ${n}`}.`
    : more.length > 0 ? `${and(`found ${things((n ?? 0) + more.length)}`)}.${n !== null && n > 0 ? ` ${shownWords(n, kept)}.` : ''}`
    : n === null ? `${checked ?? 'This check finished'}.`
    : n > 0 ? `${and(`found ${things(n)}${kept ? ' for Today' : ''}`)}.`
    // What the rules left out is named below, an urgent one too: never "nothing needs you" beside it.
    : f.leftOut ? `${and('found nothing outside your rules')}${gaps ? ' in what I read' : ''}.`
    : `${checked === null ? '' : `${checked}. `}${gaps ? 'Nothing I read needs you today.' : 'Nothing needs you today.'}`
  const blocks = [first]
  if (f.cards === null) { if (n !== null && n > 0) blocks.push("This check ran before reports listed each card, so they aren't listed here.") }
  else if (f.cards.length > 0) blocks.push(f.cards.map(cardLines).join('\n'))
  if (more.length > 0) blocks.push(['Also found, without a card from this check:', ...more.map(m => `- ${m}`)].join('\n'))
  if (gaps) {
    blocks.push([
      "I couldn't read:",
      ...f.unread.map(u => `- ${u.charAt(0).toUpperCase()}${u.slice(1)}`),
      ...skipped.map(s => (s.note === null ? `- ${s.name}` : `- ${s.name}: ${s.note.charAt(0).toLowerCase()}${s.note.slice(1)}`)),
    ].join('\n'))
    blocks.push('Cards an earlier check found there stay on Today.')
  }
  if (f.leftOut) blocks.push(`${f.leftOut}.`)
  const off = f.off ?? []
  if (off.length > 0) blocks.push(`${list(off)} ${off.length === 1 ? 'is' : 'are'} switched off for this check.`)
  if (leads.length > 0) blocks.push(['Worth a look:', ...leads.map(l => `- ${l.question} ${plainWords(l.fact)}`)].join('\n'))
  if (f.overtaken === true) blocks.push("A newer check finished before this one, so Today shows that check's cards.")
  return blocks.join('\n\n')
}
