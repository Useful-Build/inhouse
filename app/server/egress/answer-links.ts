// The answer-side link check (Stage 2 S-26, PR-8). Since prompt v11 the agent may give a source's address (a page web
// search returned or web fetch opened in the chat, a link in an approved brand fact or a team skill); the prompt says it
// never repeats one from a record, file or message. That rule only guides the agent: this check is the guard for chat
// answers. Every web address in an answer's text goes through the fetch leak check's own `taint.checkUrl`
// (egress/taint.ts) before the answer is stored, and one that carries a token the brand's tools, files or messages
// returned in the last 7 days is replaced with "[link removed]". It runs in the `/events/` route, on each pushed batch
// before the BrandAgent ingests it, so the stored events, the chat, the D1 copy and everything read from them only ever
// hold the cleaned text.
//
// Where an address can be is the shared scanner's call (shared/answer-links.ts): it reads the text as the chat's
// Markdown renderer does (escapes, character references, `<...>` destinations, reference definitions, `https:host`,
// `//host`, code spans), and every form of a place is checked. An address the person typed in this chat, exactly
// (`typedLinkKey`, S-29; no fragment), is theirs and kept unchecked.
//
// A batch is bounded so the runner's resend can't wedge on it: each distinct address is checked once per batch, at most
// `CHECKS_MAX` of them and `CHECKS_AT_ONCE` at a time; an address past the cap is removed unchecked (fail closed). A check
// that fails for good (anything but D1's transient errors) removes its address too. Only a transient failure fails the
// push (500, the runner sends the batch again). Every assistant text block passed on carries the `LINKS_CHECKED` mark.
//
// Not covered (FEATURE_MAP.md S-26): routine structured output (not chat text), a link inside a file the agent makes (the
// file skills' rule is prompt only), an address with no scheme and no `www.`, and a token-free address copied from a
// record (the prompt forbids it; the chat shows it as text unless its host is on the brand's web list).
import type { RunEvent } from '../../shared/protocol/index.ts'
import { typedLinkKey } from '../../shared/protocol/typed-links.ts'
import { addressCandidates, LINK_REMOVED, LINKS_CHECKED, replaceCandidates, type AddressCandidate } from '../../shared/answer-links.ts'

export { LINK_REMOVED, LINKS_CHECKED }

/** The most distinct addresses one batch checks; the rest are removed. A batch is at most 256 KiB of a few events. */
export const CHECKS_MAX = 64
/** The most checks in flight at once (each is a D1 read). */
export const CHECKS_AT_ONCE = 8

/** Whether an address leaks: the leak check's `checkUrl`. */
export type CheckAddress = (url: URL) => Promise<boolean>

export interface AnswerCheck {
  leaks: CheckAddress
  /** The links the person typed in this turn's chat (`typedLinkKey` form). Read only when the batch has an address. */
  typed?: () => Promise<readonly string[]>
}

/** A check that failed for good: its error's name (never its message, which may hold the address) and how many did. */
export interface CheckFailure { error: string; count: number }

/** D1's transient errors, as Cloudflare's D1 retry guidance names them; a Durable Object's `retryable` errors too. */
const TRANSIENT = ['Network connection lost', 'storage caused object to be reset', 'reset because its code was updated']
export function isTransient(e: unknown): boolean {
  if (typeof e === 'object' && e !== null && (e as { retryable?: unknown }).retryable === true) return true
  const message = e instanceof Error ? e.message : typeof e === 'string' ? e : ''
  return TRANSIENT.some(t => message.includes(t))
}

const errorName = (e: unknown) => (e instanceof Error ? e.name : 'unknown')

/** Whether every form of a place is a link the person typed, exactly (no fragment: data could ride there). */
function isTyped(c: AddressCandidate, typed: ReadonlySet<string>): boolean {
  return typed.size > 0 && c.forms.every(f => f.url !== null && f.url.hash === '' && !f.url.href.endsWith('#') && typed.has(typedLinkKey(f.url.href) ?? ''))
}

/** The texts with every leaking address removed, how many were, and the checks that failed for good. */
async function cleanTexts(texts: readonly string[], check: AnswerCheck): Promise<{ texts: string[]; removed: number; failed: CheckFailure | null }> {
  const found = texts.map(addressCandidates)
  if (found.every(c => c.length === 0)) return { texts: [...texts], removed: 0, failed: null }
  let typed: ReadonlySet<string> = new Set()
  if (check.typed !== undefined) {
    try {
      typed = new Set(await check.typed())
    } catch (e) {
      // Without the list every typed link is checked like any other address: removed only if it leaks.
      if (isTransient(e)) throw e
    }
  }
  const skip = found.map(cs => cs.map(c => isTyped(c, typed)))
  // Each distinct address once across the batch, in the order it first appears.
  const urls = new Map<string, URL>()
  found.forEach((cs, t) => cs.forEach((c, i) => {
    if (skip[t]![i]) return
    for (const f of c.forms) if (f.url !== null && !urls.has(f.url.href)) urls.set(f.url.href, f.url)
  }))
  const queue = [...urls.keys()].slice(0, CHECKS_MAX)
  const verdicts = new Map<string, boolean>()
  let failed: CheckFailure | null = null
  let next = 0
  let stop = false
  const worker = async () => {
    while (!stop && next < queue.length) {
      const href = queue[next++]!
      try {
        verdicts.set(href, await check.leaks(urls.get(href)!))
      } catch (e) {
        if (isTransient(e)) {
          stop = true
          throw e
        }
        verdicts.set(href, true)
        failed = { error: failed?.error ?? errorName(e), count: (failed?.count ?? 0) + 1 }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CHECKS_AT_ONCE, queue.length) }, worker))
  let removed = 0
  const out = texts.map((text, t) => {
    const leaks = new Set<number>()
    found[t]!.forEach((c, i) => {
      // Unreadable, past the cap (no verdict) or refused: removed.
      if (!skip[t]![i] && c.forms.some(f => f.url === null || verdicts.get(f.url.href) !== false)) leaks.add(i)
    })
    removed += leaks.size
    return replaceCandidates(text, found[t]!, leaks)
  })
  return { texts: out, removed, failed }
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

/**
 * A pushed batch with every assistant text block cleaned and marked checked (`LINKS_CHECKED`), how many addresses were
 * removed, and the checks that failed for good. Every other event, and every other field of an assistant message, is
 * passed on as it came. Throws only on a transient failure.
 */
export async function cleanPushedAnswers(events: RunEvent[], check: AnswerCheck): Promise<{ events: RunEvent[]; removed: number; failed: CheckFailure | null }> {
  const texts = events.flatMap(ev => (textBlocks(ev) ?? []).map(b => b.text as string))
  if (texts.length === 0) return { events, removed: 0, failed: null }
  const clean = await cleanTexts(texts, check)
  let n = 0
  const out = events.map(ev => {
    if (textBlocks(ev) === null) return ev
    const sdk = ev as Extract<RunEvent, { type: 'sdk' }>
    const inner = sdk.message.message as Record<string, unknown>
    const content = (inner.content as unknown[]).map(b => (isRecord(b) && b.type === 'text' && typeof b.text === 'string' ? { ...b, text: clean.texts[n++]!, [LINKS_CHECKED]: true } : b))
    return { ...sdk, message: { ...sdk.message, message: { ...inner, content } } } as RunEvent
  })
  return { events: out, removed: clean.removed, failed: clean.failed }
}
