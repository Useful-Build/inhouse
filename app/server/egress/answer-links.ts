// The answer-side link check (Stage 2 S-26, PR-8). Since prompt v11 the agent may give a source's address (a page web
// search returned or web fetch opened in the chat, a link in an approved brand fact or a team skill); the prompt says it
// never repeats one from a record, file or message. That rule only guides the agent: this check is the guard for chat
// answers. Every web address in an answer's text goes through the fetch leak check's own `taint.checkUrl`
// (egress/taint.ts) before the answer is stored, and one that carries a token the brand's tools, files or messages
// returned in the last 7 days is replaced with "[link removed]". So is one that came out of a record the agent read in this
// chat, whatever it carries (record-links.ts; `AnswerCheck.leaks` is both checks). It runs in the `/events/` route, on each pushed batch
// before the BrandAgent ingests it, so the stored events, the chat, the D1 copy and everything read from them only ever
// hold the cleaned text. A run's structured output (a routine's result, `finished.structuredOutput`, which Today's cards
// and a routine's summary are made from) comes in the same batch and is cleaned the same way: every string in it, at
// any depth, read as chat text is (P1b).
//
// Where an address can be is the shared scanner's call (shared/answer-links.ts): it parses the text with the chat
// renderer's own Markdown parser and reads each link, image and definition's address and every string the parser
// produced, beside the text as written and as CommonMark decodes it; every form of a place is checked. The leak check
// reads each address and its spelling, as it was written (`taint.checkUrl(url, written)`): the URL parser can drop part of
// a spelling (a `..` segment) or split it (a user name from its host), and a token there is found at the same depth of
// encoding as in any address. The cleaned text is scanned again: a place that wasn't checked clean (a removal paired brackets into a new
// link) has every place in that text removed, and a text that still holds one, or one past a scan budget, becomes
// `ANSWER_REMOVED`. An address the person typed in this chat, spelled exactly as the URL parser writes it
// (`typedLinkKey`, S-29; no fragment), is theirs and kept unchecked.
//
// A tool link is kept unchecked too: an address a connected tool returned in this chat as a link of its own
// (tool-links.ts), which the agent wrote exactly as the tool gave it, fragment and all. It carries that tool's ids by
// nature (an issue's number, a ticket's id), and those going back to that tool's own site isn't a leak. Anything else
// about it (a query added, a letter's case, `http:`) makes it another address, checked like any other and removed if it
// carries private data. The block is stamped with the tool links it holds (`TOOL_LINKS`), so the chat draws only those
// as links. Text touching a stamped link's closing bracket (`[ENG-12](link)'s`) runs on from its address only where the
// chat would show that address after a blocked link: the chat draws a stamped one as a link, so that run isn't drawn
// and doesn't count against it (`drawnForms`). A run's structured output has no tool links: Today's cards and a routine's summary draw none.
//
// An address an admin approved is kept unchecked as well: it equals, exactly as spelled, a whole address inside a team
// fact that counts now with the words an admin pressed Approve on (memory/store.ts `approvedTexts`). Words that
// count without that press (saved before every rule needed one) don't qualify, nor does an address that only starts like an
// approved one. It isn't stamped: the chat shows it as it shows any other address.
//
// A batch is bounded so the runner's resend can't wedge on it: its texts and their re-scans share one parse budget
// (`PARSE_BUDGET`: a text past what is left isn't parsed and becomes `ANSWER_REMOVED`); each distinct address is checked
// once per batch, at most `CHECKS_MAX` of them and `CHECKS_AT_ONCE` at a time; an address past the cap is removed unchecked
// (fail closed). A check that fails for good (anything but D1's transient errors) removes its address too. Only a
// transient failure fails the push (500, the runner sends the batch again): the errors D1's own list says to retry
// (`TRANSIENT`). D1 retries a read itself up to twice before it gives one of them, so nothing is retried here. Every
// assistant text block passed on carries the `LINKS_CHECKED` mark.
//
// Not covered (FEATURE_MAP.md S-26): a link inside a file the agent makes (the file skills' rule is prompt only), an
// address with no scheme and no `www.`, and an email address or a `mailto:` link (the chat never opens
// one, and a customer's email in an answer is the answer). The SDK's own transcript (the session store, `/store/`) keeps
// the answer as the agent wrote it: only the SDK reads it, to resume the chat, and nothing shows or posts it; an address
// the agent repeats from it in a later answer is checked there.
import type { RunEvent } from '../../shared/protocol/index.ts'
import { safeError } from '../safe-error.ts'
import { typedLinkKey } from '../../shared/protocol/typed-links.ts'
import { TOOL_LINKS_MAX, toolLinkShape } from '../../shared/protocol/tool-links.ts'
import { ANSWER_REMOVED, LINK_REMOVED, LINKS_CHECKED, parseBudget, replaceCandidates, scanAddresses, TOOL_LINKS, type AddressCandidate, type AddressForm } from '../../shared/answer-links.ts'
import { stringsIn } from '../../shared/typed-links-drawn.ts'

export { ANSWER_REMOVED, LINK_REMOVED, LINKS_CHECKED, TOOL_LINKS }

/**
 * The most distinct addresses (each with its spelling) one batch checks; the rest are removed. A batch is at most 256 KiB
 * of a few events. A link followed by text with no space between is two checks, its address and the run the chat draws
 * of it (shared/answer-links.ts), so 64 citations written back to back (`[1](a)[2](b)...`) fit.
 */
export const CHECKS_MAX = 128
/** The most checks in flight at once (each is a D1 read). */
export const CHECKS_AT_ONCE = 8

/** Whether an address must go: the leak check's `checkUrl`, on the address and on the spelling the answer used for it (`written`), or a record's own address (record-links.ts). */
export type CheckAddress = (url: URL, written: string) => Promise<boolean>

export interface AnswerCheck {
  leaks: CheckAddress
  /** The links the person typed in this turn's chat (`typedLinkKey` form). Read only when the batch has an address. */
  typed?: () => Promise<readonly string[]>
  /**
   * Which of `hrefs` a connected tool returned in this turn's chat (tool-links.ts `recorded`). Asked only when an
   * answer text holds an address spelled exactly as the URL parser writes it, with those addresses.
   */
  tool?: (hrefs: readonly string[]) => Promise<ReadonlySet<string>>
  /** The words of the approved team facts that hold any of `addresses`. Asked only for addresses spelled exactly. */
  approved?: (addresses: readonly string[]) => Promise<readonly string[]>
}

/** A check that failed for good: its error's name (`safeError`; never its message, which may hold the address) and how many did. */
export interface CheckFailure { error: string; count: number }

/**
 * D1's transient errors: each message its error list gives "Retry the operation" for
 * (https://developers.cloudflare.com/d1/observability/debug-d1/#error-list, read 2026-12-05; the first three are the
 * retry guide's own). A Durable Object's `retryable` errors too. An overloaded database isn't one: its list says to send
 * less, and the address is removed (fail closed).
 */
const TRANSIENT = [
  'Network connection lost', 'storage caused object to be reset', 'reset because its code was updated',
  'Replica disconnected from primary', 'Cannot resolve D1 DB due to transient issue on remote node',
]
export function isTransient(e: unknown): boolean {
  if (typeof e === 'object' && e !== null && (e as { retryable?: unknown }).retryable === true) return true
  const message = e instanceof Error ? e.message : typeof e === 'string' ? e : ''
  return TRANSIENT.some(t => message.includes(t))
}

/**
 * Whether every form of a place is a link the person typed, losslessly: the spelling shown is exactly what the URL parser
 * writes for it (so nothing a `..` segment, an escape, a percent-encoding or a case change hides survives the match; a
 * bare origin may leave off its `/`), it has no fragment, and its `typedLinkKey` is one the person typed.
 */
function isTyped(c: AddressCandidate, typed: ReadonlySet<string>): boolean {
  return typed.size > 0 && c.forms.every(f => f.url !== null && f.url.hash === '' && !f.url.href.endsWith('#')
    && (f.text === f.url.href || `${f.text}/` === f.url.href) && typed.has(typedLinkKey(f.url.href) ?? ''))
}

const NO_LINKS: ReadonlySet<string> = new Set()

/** The chat lowercases a link's scheme before it reads it as a tool link (`HTTPS://` draws as `https://`). */
const lowerScheme = (href: string) => href.replace(/^([a-z][a-z0-9+.-]*):/i, (_, scheme: string) => `${scheme.toLowerCase()}:`)

/** The address as the chat's stamp holds it, or '' when the link can never be a tool link. */
const linkShape = (href: string): string => toolLinkShape(lowerScheme(href)) ?? ''

/**
 * A place's forms the page never draws, given the tool links the chat draws as links of their own (`drawn`): a form read
 * from a link's shown address (`AddressForm.shown`) is left out when the chat draws that link as a link, so its address
 * is never shown (text touching a tool link's closing bracket reads as one run with it only in that address). A run whose
 * link is touched by another shown address (`AddressForm.touched`) is left out only when that link and every link whose
 * shown address touches its label are drawn as links: none of their addresses is shown then.
 */
const hiddenForm = (f: AddressForm, drawn: ReadonlySet<string>): boolean =>
  f.shown !== undefined ? drawn.has(linkShape(f.shown))
    : f.touched !== undefined && drawn.has(linkShape(f.touched)) && f.touchers !== undefined && f.touchers.every(t => drawn.has(linkShape(t)))
const drawnForms = (c: AddressCandidate, drawn: ReadonlySet<string>): AddressForm[] =>
  drawn.size === 0 ? c.forms : c.forms.filter(f => !hiddenForm(f, drawn))

/**
 * A place's addresses when every form of it is spelled exactly as the URL parser writes it (a bare origin may leave off
 * its `/`), else none: only such a place can be a tool link, the fragment kept (a tool's deep link has one).
 */
const exactHrefs = (forms: readonly AddressForm[]): string[] =>
  forms.every(f => f.url !== null && (f.text === f.url.href || `${f.text}/` === f.url.href)) ? forms.map(f => f.url!.href) : []

/**
 * The addresses of a tool link's place: each form the page draws (`drawnForms`) is, exactly as spelled, a link a
 * connected tool returned in this chat; null when it isn't one. Empty when every form it had is a run the page doesn't
 * draw (a reference's shown address).
 */
function toolHrefs(c: AddressCandidate, tool: ReadonlySet<string>, drawn: ReadonlySet<string>): string[] | null {
  if (tool.size === 0) return null
  const forms = drawnForms(c, drawn)
  if (forms.length === 0) return c.forms.length > 0 ? [] : null
  const hrefs = exactHrefs(forms)
  return hrefs.length > 0 && hrefs.every(h => tool.has(h)) ? hrefs : null
}
/** Whether a place is, in every form and exactly as spelled, an address an admin approved in a team fact. */
const isApproved = (c: AddressCandidate, approved: ReadonlySet<string>): boolean => {
  if (approved.size === 0) return false
  const hrefs = exactHrefs(c.forms)
  return hrefs.length > 0 && hrefs.every(h => approved.has(h))
}
/** The whole addresses in the approved facts' words, found by the scanner that reads an answer's. */
const addressesIn = (texts: readonly string[]): ReadonlySet<string> => {
  const parse = parseBudget()
  return new Set(texts.flatMap(text => {
    const s = scanAddresses(text, { parse })
    return s.overflow ? [] : s.candidates.flatMap(c => exactHrefs(c.forms))
  }))
}
const isTool = (c: AddressCandidate, tool: ReadonlySet<string>, drawn: ReadonlySet<string>) => toolHrefs(c, tool, drawn) !== null

/**
 * The tool links a text's block is stamped with, which the chat draws as links: distinct, in order, at most
 * `TOOL_LINKS_MAX`. The stamp starts at its most and only shrinks: a form read from a link's shown address counts for
 * none at first; then each round leaves out only the shown addresses the chat draws none of with the links the last
 * round stamped (a link stamped and every other link whose shown address touches its label), until the stamp holds. The
 * stamp only shrinks, so this ends within one round per link.
 */
function toolLinksIn(candidates: readonly AddressCandidate[], tool: ReadonlySet<string>): ReadonlySet<string> {
  if (tool.size === 0) return NO_LINKS
  const unshown = candidates.map(c => ({ ...c, forms: c.forms.filter(f => f.shown === undefined && f.touched === undefined) }))
  let drawn: ReadonlySet<string> = stamp(unshown, tool, NO_LINKS)
  for (;;) {
    const next = new Set([...stamp(candidates, tool, drawn)].filter(h => drawn.has(h)))
    if (next.size === drawn.size) return drawn
    drawn = next
  }
}
const stamp = (candidates: readonly AddressCandidate[], tool: ReadonlySet<string>, drawn: ReadonlySet<string>): ReadonlySet<string> =>
  new Set([...new Set(candidates.flatMap(c => toolHrefs(c, tool, drawn) ?? []))].slice(0, TOOL_LINKS_MAX))

/** One check: an address and the spelling the answer used for it. */
const checkKey = (f: AddressForm & { url: URL }) => `${f.url.href}\n${f.text}`

/**
 * Whether the chat would draw a run through both a stamped link and another link's shown address touching its label
 * (`AddressForm.touched`): the link's address is stamped, and some shown address touching its label is not stamped (so
 * the chat may draw it). A label that names the web keeps no list, and the run is never left out.
 */
const touchedByDrawn = (f: AddressForm, drawn: ReadonlySet<string>): boolean =>
  f.touched !== undefined && drawn.has(linkShape(f.touched)) && (f.touchers === undefined || f.touchers.some(t => !drawn.has(linkShape(t))))

/**
 * Every place's forms read as checked clean: typed, approved, a tool link, or each form's address and spelling checked and passed.
 * Never a place read from a tool link the chat draws as a link whose label another link's shown address touches
 * (`AddressForm.touched`): the run the chat draws there, through both, is one no scan reads.
 */
const passed = (c: AddressCandidate, typed: ReadonlySet<string>, approved: ReadonlySet<string>, tool: ReadonlySet<string>, drawn: ReadonlySet<string>, verdicts: ReadonlyMap<string, boolean>) =>
  !c.forms.some(f => touchedByDrawn(f, drawn))
  && (isTyped(c, typed) || isApproved(c, approved) || isTool(c, tool, drawn) || c.forms.every(f => f.url !== null && verdicts.get(checkKey(f as AddressForm & { url: URL })) === false))

/**
 * The texts with every leaking address removed, how many were, and the checks that failed for good. Each text is scanned
 * once, cleaned, and scanned again: removing a link can pair brackets into a new one, so a place the second scan finds
 * that wasn't checked clean has every place in that text removed; a third scan that still finds one, or a text past a
 * scan budget, leaves the text as `ANSWER_REMOVED`. A fixed number of passes, never a loop, and every scan of the batch
 * draws on one parse budget. `answer[t]`: text `t` is an assistant text block, the only kind that may hold tool links
 * (absent: none is); `toolLinks[t]` is what its block is stamped with.
 */
async function cleanTexts(texts: readonly string[], check: AnswerCheck, answer: readonly boolean[] = []): Promise<{ texts: string[]; toolLinks: string[][]; removed: number; failed: CheckFailure | null }> {
  const parse = parseBudget()
  let failed: CheckFailure | null = null
  const fail = (error: string) => { failed = { error: failed?.error ?? error, count: (failed?.count ?? 0) + 1 } }
  const scan = (text: string) => {
    const s = scanAddresses(text, { parse })
    // The parser threw something other than running out of stack: the text is removed, and the error's name logged.
    if (s.error !== undefined) fail(s.error)
    return s
  }
  const scans = texts.map(scan)
  if (scans.every(s => !s.overflow && s.candidates.length === 0)) return { texts: [...texts], toolLinks: texts.map(() => []), removed: 0, failed }
  let typed: ReadonlySet<string> = new Set()
  // Read only when there is an address to hold against it: a batch whose texts are all past a budget has none, and
  // asking would make a resend of it wait on (or fail with) a read it has no use for.
  if (check.typed !== undefined && scans.some(s => s.candidates.length > 0)) {
    try {
      typed = new Set(await check.typed())
    } catch (e) {
      // Without the list every typed link is checked like any other address: removed only if it leaks. Logged.
      if (isTransient(e)) throw e
      fail(safeError(e))
    }
  }
  let approved: ReadonlySet<string> = NO_LINKS
  const spelled = [...new Set(scans.flatMap(s => s.candidates.flatMap(c => exactHrefs(c.forms))))].slice(0, CHECKS_MAX)
  if (check.approved !== undefined && spelled.length > 0) {
    try {
      // A bare origin may be written without its `/`, in the fact too.
      approved = addressesIn(await check.approved(spelled.map(h => h.replace(/\/$/, ''))))
    } catch (e) {
      // Without the facts an approved address is checked like any other: removed only if the check says so. Logged.
      if (isTransient(e)) throw e
      fail(safeError(e))
    }
  }
  let recorded: ReadonlySet<string> = NO_LINKS
  // Asked only for addresses that could be one: an assistant text's, spelled exactly. Most answers have none.
  const exact = [...new Set(scans.flatMap((s, t) => (answer[t] === true ? s.candidates.flatMap(c => exactHrefs(c.forms.filter(f => f.shown === undefined && f.touched === undefined))) : [])))].slice(0, CHECKS_MAX)
  if (check.tool !== undefined && exact.length > 0) {
    try {
      recorded = await check.tool(exact)
    } catch (e) {
      // Without the record a tool link is checked like any other address: removed only if it leaks. Logged.
      if (isTransient(e)) throw e
      fail(safeError(e))
    }
  }
  const toolOf = (t: number): ReadonlySet<string> => (answer[t] === true ? recorded : NO_LINKS)
  /** Each text's tool links as the chat draws them, from its first scan. */
  const drawnOf = scans.map((s, t) => toolLinksIn(s.candidates, toolOf(t)))
  // Each distinct address and spelling once across the batch, in the order it first appears.
  const checks = new Map<string, AddressForm & { url: URL }>()
  for (const [t, s] of scans.entries()) for (const c of s.candidates) {
    if (isTyped(c, typed) || isApproved(c, approved) || isTool(c, toolOf(t), drawnOf[t]!)) continue
    for (const f of c.forms) {
      if (f.url === null) continue
      const form = f as AddressForm & { url: URL }
      if (!checks.has(checkKey(form))) checks.set(checkKey(form), form)
    }
  }
  const queue = [...checks.keys()].slice(0, CHECKS_MAX)
  const verdicts = new Map<string, boolean>()
  let next = 0
  let stop = false
  const worker = async () => {
    while (!stop && next < queue.length) {
      const key = queue[next++]!
      const form = checks.get(key)!
      try {
        verdicts.set(key, await check.leaks(form.url, form.text))
      } catch (e) {
        if (isTransient(e)) {
          stop = true
          throw e
        }
        verdicts.set(key, true)
        fail(safeError(e))
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CHECKS_AT_ONCE, queue.length) }, worker))
  let removed = 0
  const toolLinks: string[][] = texts.map(() => [])
  const out = texts.map((text, t) => {
    const first = scans[t]!
    if (first.overflow) {
      removed++
      return ANSWER_REMOVED
    }
    const tool = toolOf(t)
    // Unreadable, past the cap (no verdict) or refused: removed.
    const leaks = new Set(first.candidates.flatMap((c, i) => (passed(c, typed, approved, tool, drawnOf[t]!, verdicts) ? [] : [i])))
    removed += leaks.size
    const cleaned = replaceCandidates(text, first.candidates, leaks)
    if (leaks.size === 0) {
      toolLinks[t] = [...drawnOf[t]!]
      return cleaned
    }
    const second = scan(cleaned)
    const drawn = second.overflow ? NO_LINKS : toolLinksIn(second.candidates, tool)
    if (!second.overflow && second.candidates.every(c => passed(c, typed, approved, tool, drawn, verdicts))) {
      // Stamped from the text as it is stored: the places the second scan read in it.
      toolLinks[t] = [...drawn]
      return cleaned
    }
    const all = new Set(second.candidates.map((_, i) => i))
    removed += all.size
    const strict = second.overflow ? ANSWER_REMOVED : replaceCandidates(cleaned, second.candidates, all)
    const third = scan(strict)
    return third.overflow || third.candidates.length > 0 ? ANSWER_REMOVED : strict
  })
  return { texts: out, toolLinks, removed, failed }
}

/** One answer text with every leaking address replaced by `LINK_REMOVED`, and how many were. */
export async function cleanAnswerLinks(text: string, leaks: CheckAddress): Promise<{ text: string; removed: number }> {
  const clean = await cleanTexts([text], { leaks })
  return { text: clean.texts[0]!, removed: clean.removed }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The assistant text blocks of one event (the blocks that become an answer's text parts, brand-agent/map-events.ts). */
function textBlocks(ev: RunEvent): Record<string, unknown>[] | null {
  if (ev.type !== 'sdk' || ev.message.type !== 'assistant' || !isRecord(ev.message.message) || !Array.isArray(ev.message.message.content)) return null
  const blocks = (ev.message.message.content as unknown[]).filter((b): b is Record<string, unknown> => isRecord(b) && b.type === 'text' && typeof b.text === 'string')
  return blocks.length === 0 ? null : blocks
}

/** A run's structured output (a routine's result), when the event is the run's end and carries one. */
const structuredOf = (ev: RunEvent): unknown => (ev.type === 'finished' ? ev.structuredOutput : undefined)

/** `value` with each of its strings (in `stringsIn` order: an array's items, an object's values, never its keys) replaced by `next()`. */
function withStrings(value: unknown, next: () => string): unknown {
  if (typeof value === 'string') return next()
  if (Array.isArray(value)) return value.map(v => withStrings(v, next))
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withStrings(v, next)]))
  return value
}

/**
 * A pushed batch with every assistant text block cleaned, marked checked (`LINKS_CHECKED`) and stamped with the tool
 * links it holds (`TOOL_LINKS`: ours alone, so one the runner sent is dropped), every string of a run's structured
 * output cleaned, how many addresses were removed, and the checks that failed for good. Every other event,
 * and every other field of an assistant message, is passed on as it came. Throws only on a transient failure.
 */
export async function cleanPushedAnswers(events: RunEvent[], check: AnswerCheck): Promise<{ events: RunEvent[]; removed: number; failed: CheckFailure | null }> {
  const texts = events.flatMap(ev => [...(textBlocks(ev) ?? []).map(b => b.text as string), ...stringsIn(structuredOf(ev))])
  if (texts.length === 0) return { events, removed: 0, failed: null }
  // An event is an assistant message or a run's end, never both, so each event's texts are all of one kind, in order.
  const answer = events.flatMap(ev => [...(textBlocks(ev) ?? []).map(() => true), ...stringsIn(structuredOf(ev)).map(() => false)])
  const clean = await cleanTexts(texts, check, answer)
  let n = 0
  const out = events.map(ev => {
    const structured = structuredOf(ev)
    if (structured !== undefined) return { ...ev, structuredOutput: withStrings(structured, () => clean.texts[n++]!) } as RunEvent
    if (textBlocks(ev) === null) return ev
    const sdk = ev as Extract<RunEvent, { type: 'sdk' }>
    const inner = sdk.message.message as Record<string, unknown>
    const content = (inner.content as unknown[]).map(b => {
      if (!isRecord(b) || b.type !== 'text' || typeof b.text !== 'string') return b
      const { [TOOL_LINKS]: _sent, ...rest } = b
      const links = clean.toolLinks[n]!
      return { ...rest, text: clean.texts[n++]!, [LINKS_CHECKED]: true, ...(links.length > 0 ? { [TOOL_LINKS]: links } : {}) }
    })
    return { ...sdk, message: { ...sdk.message, message: { ...inner, content } } } as RunEvent
  })
  return { events: out, removed: clean.removed, failed: clean.failed }
}
