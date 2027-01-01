// Spend-hold measurement (no model call, no cost): the spend gate's worst-case holds on house's $10 cap, from the gate's own
// code (`priceWorst`, `inspectRequest`'s clamps, the start hold) and the catalogue's prices, beside the real turn costs
// of the capability run (2026-12-02, Sonnet 5.5 medium, product target). Prints JSON; the write-up is
// evals/results/2026-12-04-s45-spend-hold.md. Run in app/: `node evals/spend-hold.ts > evals/results/2026-12-04-s45-spend-hold/holds.json`
import { readFileSync } from 'node:fs'
import { CATALOG } from '../server/model/catalog.ts'
import type { Price } from '../server/model/catalog.ts'
import { clampMaxTokens, priceWorst } from '../server/model/pricing.ts'
import { MAX_OUTPUT_TOKENS, MAX_SEARCH_USES, MIN_CLAMPED_OUTPUT_TOKENS, SEARCH_INPUT_ALLOWANCE } from '../server/model/request.ts'

const CAP_MICRO = 10_000_000
/** usage/ledger.ts `START_HOLD_MICRO` and `EXTEND_UNIT_MICRO` (not imported: the ledger brings the Workers types this script's config lacks). */
const START_HOLD_MICRO = 250_000
const EXTEND_UNIT_MICRO = 50_000
const STANDARD = { fast: false, geo: null }
/** The prompt sizes a call carries: the CLI's first call (~17k written to the cache in the capability run), mid-chat, and the 600k compaction point. */
const CONTEXTS = [20_000, 50_000, 100_000, 200_000, 600_000]
const usd = (micro: number) => Math.round(micro / 10_000) / 100
/**
 * The least balance left under the cap that lets a lone first call of worst case `micro` be held: the start hold, plus
 * the extend past it, which the ledger rounds up to its $0.05 unit (ledger.ts `extend`). The gate's room is the same
 * (headroom rounded down to the unit, plus the hold), so a clamp to the room needs this balance too.
 */
const minBalance = (micro: number) => START_HOLD_MICRO + Math.ceil(Math.max(0, micro - START_HOLD_MICRO) / EXTEND_UNIT_MICRO) * EXTEND_UNIT_MICRO

const worst = (price: Price, input: number, maxTokens: number, searches: number) =>
  priceWorst(price, STANDARD, { inputTokens: input + searches * SEARCH_INPUT_ALLOWANCE, rate: 'cacheWrite5m', maxTokens, searchUses: searches })

/** The names two entries had when this was measured; their prices are the same today. */
const MEASURED_AS: Readonly<Record<string, string>> = { opus: 'Opus 5.5', sonnet: 'Sonnet 5.5' }

/** Each model's row under the mode that ran it then, by the name that mode had. */
const RAN_BY: Readonly<Record<(typeof CATALOG)[number]['id'], string>> = { fable: 'Max', opus: 'Smart', sonnet: 'Fast', haiku: 'Instant' }

const models = CATALOG.map(m => {
  const price = m.price as Price
  const perContext = CONTEXTS.map(input => {
    const call = worst(price, input, MAX_OUTPUT_TOKENS, 0)
    const floor = worst(price, input, MIN_CLAMPED_OUTPUT_TOKENS, 0)
    const withSearch = worst(price, input, MAX_OUTPUT_TOKENS, MAX_SEARCH_USES)
    return {
      inputTokens: input,
      // Raw worst cases (what the hold prices). One call as the CLI asks it (max_tokens clamped to 32,000 by the gate).
      call: usd(call),
      // The same call at the clamp's 2,048-token floor.
      callAtFloor: usd(floor),
      // The same call with web search on (`MAX_SEARCH_USES` uses at `SEARCH_INPUT_ALLOWANCE` each, plus their fees). Never clamped.
      callWithSearch: usd(withSearch),
      outputShare: usd(call - worst(price, input, 0, 0)),
      // Four calls in flight at once (the gate's per-turn cap: helpers on this model).
      fourInFlight: usd(4 * call),
      // The least balance left under the cap that a lone first call can be held in (`minBalance`): as asked, at the
      // clamp's floor, and with web search on (not clamped, so as asked). Below it the call is refused.
      minBalance: usd(minBalance(call)),
      minBalanceWithClamp: usd(minBalance(Math.min(call, floor))),
      minBalanceWithSearch: usd(minBalance(withSearch)),
      // With $0.60 of room (the house cap's last 6%): the max_tokens the call is sent with (32,000 when it fits as asked,
      // clamped when it doesn't), or null when even 2,048 doesn't fit and the call is refused.
      maxTokensAt60Cents: call <= 600_000 ? MAX_OUTPUT_TOKENS : clampMaxTokens(price, STANDARD, { inputTokens: input, rate: 'cacheWrite5m', searchUses: 0 }, MAX_OUTPUT_TOKENS, MIN_CLAMPED_OUTPUT_TOKENS, 600_000),
    }
  })
  return { label: RAN_BY[m.id], name: MEASURED_AS[m.id] ?? m.name, perContext }
})

// Real turns: the capability run's 30 repeats (route 42 cost per repeat).
const report = JSON.parse(readFileSync(new URL('./results/2026-12-02-m6-capability-run/report.json', import.meta.url), 'utf8')) as {
  rows: { costUsd: number; tokens: { output: number; cacheRead: number; cacheWrite: number }; helpers: number }[]
}
const costs = report.rows.map(r => r.costUsd).sort((a, b) => a - b)
const real = {
  source: 'evals/results/2026-12-02-m6-capability-run/report.json (Sonnet 5.5, medium)',
  repeats: costs.length,
  medianUsd: Math.round(costs[Math.floor(costs.length / 2)]! * 100) / 100,
  maxUsd: Math.round(costs.at(-1)! * 100) / 100,
  maxOutputTokensInOneRepeat: Math.max(...report.rows.map(r => r.tokens.output)),
}

console.log(JSON.stringify({ capUsd: usd(CAP_MICRO), startHoldUsd: usd(START_HOLD_MICRO), maxOutputTokens: MAX_OUTPUT_TOKENS, clampFloorTokens: MIN_CLAMPED_OUTPUT_TOKENS, rate: 'cacheWrite5m', models, real }, null, 1))
