// S-21 (2026-12-03): a connected tool's answer past the hub's cap is cut, never refused whole. What fits is kept in order
// (whole text parts, then the start of the one that crosses, never half a character), and one last text part says how
// much was left out: `cut here: N more bytes`, N the UTF-8 bytes of text not kept. A connection's `structuredContent`
// can't be cut as JSON, so a cut answer carries it as one more text part after the others (MCP servers send the same
// JSON as text too, so it is usually what goes). The result's JSON is at most the cap, checked on the real JSON before
// it is returned; past that check nothing is returned (null), and the caller refuses the answer as before.
// Round 1 (#902): the egress's leak check captures at most TAINT_MAX_TOKENS_PER_RESULT ids, emails and order numbers
// from one answer and refuses one with more. A dense answer is cut further, to what the same capture (shared/taint,
// read here over the answer as the egress frames it) can read with room to spare, so it is cut, not refused.
// Plain logic, no Workers import, so the Node project tests it.
import { resultTokens, TAINT_MAX_TOKENS_PER_RESULT, TaintOverflowError } from '../../shared/taint/tokens'
import type { ConnectionReadAnswer, McpToolResult } from './registry'

/** The most tokens a kept answer may carry: the capture's limit less room for the egress's envelope. */
export const CUT_TOKEN_ROOM = TAINT_MAX_TOKENS_PER_RESULT - 100

/** Whether the egress's capture reads `v` within CUT_TOKEN_ROOM, framed as `/hub/` frames an answer (a JSON text part). */
export function capturable(v: unknown): boolean {
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify(v) }] } })
  try {
    return resultTokens(body, { route: 'hub', tool: null }).length <= CUT_TOKEN_ROOM
  } catch (e) {
    if (e instanceof TaintOverflowError) return false
    throw e
  }
}

/** The byte cut at `maxBytes`, or, when that keeps more tokens than the capture reads, the longest smaller cut that doesn't. */
function withinTokens<T>(cutTo: (maxBytes: number) => T | null, maxBytes: number): T | null {
  const first = cutTo(maxBytes)
  if (first === null || capturable(first)) return first
  let lo = 0
  let hi = maxBytes - 1
  let best: T | null = null
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2)
    const c = cutTo(mid)
    if (c !== null && capturable(c)) {
      best = c
      lo = mid + 1
    } else hi = mid - 1
  }
  return best
}

/** The last text part of a cut answer. */
export const cutLine = (moreBytes: number): string => `cut here: ${moreBytes} more bytes`

const enc = new TextEncoder()
const utf8 = (s: string): number => enc.encode(s).byteLength
const isHighSurrogate = (c: number): boolean => c >= 0xd800 && c <= 0xdbff

/**
 * The parts kept within `room` bytes, each costing `cost(part)` plus one comma after the first, with the cut line last.
 * `cost` is a part's own bytes in the answer's JSON. Null when not even the cut line fits.
 */
function keepWithin(parts: readonly string[], room: number, cost: (s: string) => number): string[] | null {
  const total = parts.reduce((n, p) => n + utf8(p), 0)
  // The line is priced at its longest (nothing kept), so the real one, with a smaller or equal N, fits too.
  const lineCost = cost(cutLine(total))
  let left = room - lineCost
  if (left < 0) return null
  const kept: string[] = []
  let keptBytes = 0
  for (const p of parts) {
    const whole = cost(p) + 1
    if (whole <= left) {
      kept.push(p)
      keptBytes += utf8(p)
      left -= whole
      continue
    }
    // The longest start of this part that fits (its cost grows with its length).
    let lo = 0
    let hi = p.length
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      if (cost(p.slice(0, mid)) + 1 <= left) lo = mid
      else hi = mid - 1
    }
    let k = lo
    if (k > 0 && isHighSurrogate(p.charCodeAt(k - 1))) k -= 1
    if (k > 0) {
      kept.push(p.slice(0, k))
      keptBytes += utf8(p.slice(0, k))
    }
    break
  }
  return [...kept, cutLine(total - keptBytes)]
}

const fits = (v: unknown, maxBytes: number): boolean => utf8(JSON.stringify(v)) <= maxBytes

/** A connection's read answer within `maxBytes` of JSON and the capture's tokens: as it is when it fits, else cut (see the header). */
export function cutConnectionAnswer(a: ConnectionReadAnswer, maxBytes: number): ConnectionReadAnswer | null {
  return withinTokens(m => cutConnectionBytes(a, m), maxBytes)
}

/** A compiled MCP connector's result (Slack's) within `maxBytes` of JSON and the capture's tokens: as it is when it fits, else cut. */
export function cutMcpResult(r: McpToolResult, maxBytes: number): McpToolResult | null {
  return withinTokens(m => cutMcpBytes(r, m), maxBytes)
}

/** The byte cut of a connection's answer. */
function cutConnectionBytes(a: ConnectionReadAnswer, maxBytes: number): ConnectionReadAnswer | null {
  if (fits(a, maxBytes)) return a
  const parts = [...a.texts, ...(a.structuredContent !== undefined ? [JSON.stringify(a.structuredContent)] : [])]
  const base = utf8(JSON.stringify({ texts: [], dropped: a.dropped }))
  // A part's bytes as a JSON string inside `texts`.
  const kept = keepWithin(parts, maxBytes - base, s => utf8(JSON.stringify(s)))
  if (kept === null) return null
  const out: ConnectionReadAnswer = { texts: kept, dropped: a.dropped }
  return fits(out, maxBytes) ? out : null
}

/** The byte cut of a compiled MCP connector's result. */
function cutMcpBytes(r: McpToolResult, maxBytes: number): McpToolResult | null {
  if (fits(r, maxBytes)) return r
  const base = utf8(JSON.stringify({ content: [] }))
  const kept = keepWithin(r.content.map(p => p.text), maxBytes - base, s => utf8(JSON.stringify({ type: 'text', text: s })))
  if (kept === null) return null
  const out: McpToolResult = { content: kept.map(text => ({ type: 'text' as const, text })) }
  return fits(out, maxBytes) ? out : null
}
