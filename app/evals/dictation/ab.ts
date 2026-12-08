// The product-name A/B for dictation, as pure code so each rule has a test: the `initial_prompt` built from product names,
// the latency percentiles and the pass bar. `run.ts --ab` does the calls and hands the numbers to these.
//
// The bar, fixed before any run: the `prompt` arm (the product names as `initial_prompt`) beats the `route` arm (what the
// app sends today) when
//   1. its p50 and its p95 latency are within noise of the route's (at most NOISE_RATIO or NOISE_FLOOR_MS slower, whichever is more), and
//   2. its product-name entity accuracy is higher (at least one more name exact).
// Other kinds are printed, not gated, so a loss elsewhere is visible next to the win.
import type { Phrase } from './dataset.ts'
import type { Scored } from './score.ts'
import { summarise } from './score.ts'

/** The most prompt tokens Whisper keeps (half its 448-token context); staying under it means nothing is cut from the front. */
export const PROMPT_TOKEN_CAP = 224
/** Slower than the route by more than this share, or this many ms (whichever is larger), is not noise. */
export const NOISE_RATIO = 0.15
export const NOISE_FLOOR_MS = 100
const PROMPT_LEAD = 'Products: '

/**
 * A safe upper estimate of Whisper's BPE tokens (no tokenizer is bundled): three characters a token, where English text
 * is nearer four, and rare product names (the ones that need the prompt) run nearer three.
 */
export const estimateTokens = (text: string): number => Math.ceil(text.length / 3)

/**
 * The product names of a phrase set, most-said first and rare ones last (how many references say the name, ties in
 * set order), so the prompt's cut-off drops the rarest and the rare names sit nearest the speech.
 */
export function productNames(phrases: readonly Phrase[]): string[] {
  const names = [...new Set(phrases.filter(p => p.kind === 'product').flatMap(p => p.entities))]
  const said = (name: string) => phrases.filter(p => p.reference.toLowerCase().includes(name.toLowerCase())).length
  return names.map((name, at) => ({ name, at, said: said(name) })).sort((a, b) => b.said - a.said || a.at - b.at).map(n => n.name)
}

/**
 * `initial_prompt` text for the names, in the order given (top names first, rare last). A name that would pass the token
 * cap is left out (and a shorter one after it can still fit), so the prompt is always an ordered subset of `names`.
 */
export function buildProductPrompt(names: readonly string[], cap: number = PROMPT_TOKEN_CAP): { prompt: string; used: string[]; dropped: string[] } {
  const seen = new Set<string>()
  const used: string[] = []
  const dropped: string[] = []
  for (const raw of names) {
    const name = raw.trim().replace(/\s+/g, ' ')
    const key = name.toLowerCase()
    if (name === '' || seen.has(key)) continue
    seen.add(key)
    if (estimateTokens(render([...used, name])) <= cap) used.push(name)
    else dropped.push(name)
  }
  return { prompt: used.length === 0 ? '' : render(used), used, dropped }
}
const render = (names: readonly string[]): string => `${PROMPT_LEAD}${names.join(', ')}.`

/** Nearest-rank percentile (`p` in 0..100) of the values. Throws on none, since a latency of nothing is not 0. */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) throw new Error('percentile of no values')
  if (!(p >= 0 && p <= 100)) throw new Error(`percentile ${p} is outside 0..100`)
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)]!
}

/** p50 and p95 of the calls that answered (a failed call has no latency worth comparing), and how many failed. */
export function latencySummary(calls: readonly { ms: number | null }[]): { n: number; failed: number; p50: number | null; p95: number | null } {
  const ms = calls.flatMap(c => (c.ms === null ? [] : [c.ms]))
  return { n: ms.length, failed: calls.length - ms.length, p50: ms.length ? percentile(ms, 50) : null, p95: ms.length ? percentile(ms, 95) : null }
}

export type ArmRow = Scored & { ms: number | null }

export interface Verdict { pass: boolean; p50Ok: boolean; p95Ok: boolean; productsUp: boolean; failuresOk: boolean; reasons: string[] }

/** Whether `candidate` ms is within noise of `base` ms (a slower candidate only; faster is always fine). */
export const withinNoise = (base: number, candidate: number): boolean => candidate - base <= Math.max(NOISE_FLOOR_MS, NOISE_RATIO * base)

/** The pass bar, applied to the two arms' rows. */
export function judge(route: readonly ArmRow[], prompt: readonly ArmRow[]): Verdict {
  const lr = latencySummary(route)
  const lp = latencySummary(prompt)
  const reasons: string[] = []
  // A timeout has no latency, so its slow tail is missing from p50 and p95: more failures than the route is a loss.
  const failuresOk = lp.failed <= lr.failed
  if (!failuresOk) reasons.push(`failed calls: route ${lr.failed}, prompt ${lp.failed} (more failures than the route; their latency is not in p50 or p95)`)
  const latency = (label: string, a: number | null, b: number | null): boolean => {
    if (a === null || b === null) { reasons.push(`${label}: no answered calls to compare`); return false }
    const ok = withinNoise(a, b)
    reasons.push(`${label}: route ${a} ms, prompt ${b} ms (${b - a >= 0 ? '+' : ''}${b - a} ms), ${ok ? 'within' : 'outside'} noise (${NOISE_RATIO * 100}% or ${NOISE_FLOOR_MS} ms)`)
    return ok
  }
  const p50Ok = latency('p50', lr.p50, lp.p50)
  const p95Ok = latency('p95', lr.p95, lp.p95)
  const rp = summarise(route).byKind.product
  const pp = summarise(prompt).byKind.product
  const productsUp = rp !== undefined && pp !== undefined && pp.entityExact > rp.entityExact
  reasons.push(rp && pp ? `product-name entities exact: route ${(rp.entityExact * 100).toFixed(0)}%, prompt ${(pp.entityExact * 100).toFixed(0)}% (${productsUp ? 'up' : 'not up'})` : 'product-name entities: none in the set')
  return { pass: p50Ok && p95Ok && productsUp && failuresOk, p50Ok, p95Ok, productsUp, failuresOk, reasons }
}
