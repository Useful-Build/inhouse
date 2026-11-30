// M5-F: the proactive fixture store as an upstream. One store answers on `PROACTIVE_SHOP_HOST` and sits at a step
// (ids.ts): `setStep` moves `LOW_SKU`'s stock to that step's in the very dataset the upstream serves from, so the grant, the
// tokens and the rate bucket carry on across steps (a rebuilt upstream would forget the tokens it issued). The dataset is
// built at the first request or step, with the clock then: a module is evaluated before workerd has a real clock.
// Its order dates are relative to an anchor, the clock reading they were built at. A brand clock that moves two or more days,
// or back, would drift the 14-day sales window off 12, 9, 5 days of stock, so `reanchor(atMs)` shifts the dates in place to
// a new anchor (tokens kept); `reset` goes back to the real clock. The step and the anchor are memory in the isolate that
// serves the fixture; the hub's `proactive` op keeps them in the object's storage and restores them after a restart
// (hub/testing/proactive.ts).
import { createShopifyUpstream } from '../../server'
import type { Dataset } from '../../dataset'
import { proactiveDataset, setStockInPlace, shiftDatesInPlace } from './dataset'
import { PROACTIVE_STEPS, type ProactiveStep } from './ids'

export interface ProactiveShop {
  fetch(req: Request): Promise<Response>
  readonly step: ProactiveStep
  setStep(step: number): void
  /** The dataset the store serves, as it stands (built now when nothing has asked yet). */
  dataset(): Dataset
  /** The clock reading the order dates are relative to (built at, or re-anchored to), or null before either. */
  readonly anchorMs: number | null
  /** Whether the dataset has been built. */
  readonly built: boolean
  /** Moves the sales window to `atMs`: a built dataset's dates are shifted in place; an unbuilt one is built there. */
  reanchor(atMs: number): void
  /** Step 0 and the real clock: re-anchored to the clock this was made with. */
  reset(): void
}

export function createProactiveShop(clock: () => number = Date.now): ProactiveShop {
  let step: ProactiveStep = 0
  let anchor: number | null = null
  let built: { dataset: Dataset; upstream: (req: Request) => Promise<Response> } | null = null
  const ensure = () => {
    if (built === null) {
      anchor ??= clock()
      const dataset = proactiveDataset(step, anchor)
      built = { dataset, upstream: createShopifyUpstream(dataset) }
    }
    return built
  }
  const shop: ProactiveShop = {
    fetch: req => ensure().upstream(req),
    get step() {
      return step
    },
    setStep(next) {
      const s = PROACTIVE_STEPS.find(x => x === next)
      if (s === undefined) throw new Error(`the proactive store has no step ${next}`)
      step = s
      if (built !== null) setStockInPlace(built.dataset, s)
    },
    dataset: () => ensure().dataset,
    get anchorMs() {
      return anchor
    },
    get built() {
      return built !== null
    },
    reanchor(atMs) {
      if (!Number.isSafeInteger(atMs) || atMs < 0) throw new Error(`the proactive store can't anchor at ${atMs}`)
      if (built !== null) shiftDatesInPlace(built.dataset, atMs - anchor!)
      anchor = atMs
    },
    reset() {
      shop.setStep(0)
      if (built !== null) shop.reanchor(clock())
      else anchor = null
    },
  }
  return shop
}
