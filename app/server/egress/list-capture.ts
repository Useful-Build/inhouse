// The leak guard's capture of the hub's `tools/list` answer, one connection's part at a time.
//
// A connected server writes its tools' descriptions, so a list carries that server's text and is captured like its
// answers are: each connection's entries under that connection's own account (`connection_tokens`, and `egress_taint`
// as every capture), so `argGuard` reads an id a connection printed in its own description as its own, while the same
// id toward any other untrusted connection is still refused (it sits in `egress_taint` as before). The brand's own
// tools (no `mcp:<slug>` source, or listed as `own`) are one part captured brand-wide, as the whole list was.
//
// Each part is captured once per text: an isolate memo keeps what was already captured, by connection and the SHA-256
// of that part's text. The capture is idempotent, so a miss (a new isolate) only costs a repeat. An entry is served
// for `LIST_CAPTURE_MEMO_MS` only, well under the taint store's full-table guard (`TAINT_FULL_GUARD_MS`): a row the cap
// evicts while under a day old keeps that guard closed until it would be a day old, so a part skipped for at most an
// hour is captured again before the guard could open. An isolate serves one brand's Worker, so the brand is the
// isolate and needs no place in the key.
//
// A part with more tokens than one capture holds (`TaintOverflowError`) is left out of the answer, never shown
// uncaptured; every other part's tools stay, and the answer is still a valid `tools/list` result.
import { sha256Hex } from './http.ts'
import { TaintOverflowError, type CaptureTaint } from './taint.ts'

/** The longest a part's capture is trusted to still be in the store before it is captured again. */
export const LIST_CAPTURE_MEMO_MS = 60 * 60_000
/** The most parts one isolate remembers; past it the oldest go first. */
export const LIST_CAPTURE_MEMO_MAX = 1024

/** Which list parts this isolate captured lately, by connection and text hash. */
export class ListCaptureMemo {
  readonly #seen = new Map<string, number>()

  has(key: string, now: number): boolean {
    const at = this.#seen.get(key)
    if (at === undefined) return false
    if (now < at || now - at >= LIST_CAPTURE_MEMO_MS) {
      this.#seen.delete(key)
      return false
    }
    return true
  }

  add(key: string, now: number): void {
    this.#seen.delete(key)
    this.#seen.set(key, now)
    for (const k of this.#seen.keys()) {
      if (this.#seen.size <= LIST_CAPTURE_MEMO_MAX) break
      this.#seen.delete(k)
    }
  }

  get size(): number {
    return this.#seen.size
  }
}

/**
 * One `tools/list` entry as answered, the connection whose text it carries (none: the brand's own tool), and the tool's
 * description as its server wrote it. The answer quotes a connection's description JSON-encoded inside our words, so
 * the capture reads that leaf with its escapes in place (`\nfern@...` gives `nfern@...`); the raw description beside
 * it gives the id as it is.
 */
export type ListEntry = { accountId?: string; entry: unknown; description: string }

/** What the capture did, for the span: tokens written, whether every part was already captured, the store's time. */
export type ListCaptureOutcome = {
  /** The entries still answered, in the list's order. */
  kept: unknown[]
  /** One per part left out for holding too many tokens. */
  leftOut: { accountId: string | null; tools: number }[]
  /**
   * The connections whose part was captured whole, now or earlier (served by the memo): their tools are offered again, so
   * a left-out mark the copy holds for them can go.
   */
  fit: string[]
  tokens: number
  memoHit: boolean
  storeMs: number
}

/**
 * Captures each connection's part of a list (its entries and raw descriptions as JSON) under that connection's account,
 * skipping a part the memo already holds. The parts are captured side by side, and the list waits for all of them. A
 * part past the capture's token limit is left out; any other failure throws (the caller fails the answer closed).
 */
export async function captureListParts(
  entries: readonly ListEntry[], captureTaint: CaptureTaint, memo: ListCaptureMemo | undefined, now: () => number,
): Promise<ListCaptureOutcome> {
  const parts = new Map<string | null, ListEntry[]>()
  for (const e of entries) {
    const key = e.accountId ?? null
    const list = parts.get(key)
    if (list) list.push(e)
    else parts.set(key, [e])
  }
  const dropped = new Set<string | null>()
  const leftOut: ListCaptureOutcome['leftOut'] = []
  const fit: string[] = []
  const toCapture: { accountId: string | null; text: string; key: string; tools: number }[] = []
  for (const [accountId, part] of parts) {
    const text = JSON.stringify({ tools: part.map(e => e.entry), descriptions: part.map(e => e.description) })
    const key = JSON.stringify([accountId, await sha256Hex(text)])
    // A part the memo serves fit when it was captured, so it fits now: it clears a mark an overflow in between left.
    if (!memo?.has(key, now())) toCapture.push({ accountId, text, key, tools: part.length })
    else if (accountId !== null) fit.push(accountId)
  }
  // Side by side: a new isolate captures every part, and one after another a person's first turn waits on each in turn.
  // All of them settle before a failure is thrown, so no write is still running when the failed answer goes back.
  const since = now()
  const settled = await Promise.allSettled(toCapture.map(async ({ accountId, text, key }) => {
    const n = await captureTaint(text, { route: 'hub', tool: null, ...(accountId !== null ? { accountId } : {}) })
    memo?.add(key, now())
    return typeof n === 'number' ? n : 0
  }))
  const storeMs = Math.max(0, now() - since)
  let tokens = 0
  for (const [i, { accountId, tools }] of toCapture.entries()) {
    const got = settled[i]!
    if (got.status === 'fulfilled') {
      tokens += got.value
      if (accountId !== null) fit.push(accountId)
    } else {
      if (!(got.reason instanceof TaintOverflowError)) throw got.reason
      dropped.add(accountId)
      leftOut.push({ accountId, tools })
    }
  }
  const kept = entries.filter(e => !dropped.has(e.accountId ?? null)).map(e => e.entry)
  return { kept, leftOut, fit, tokens, memoHit: toCapture.length === 0, storeMs }
}
