// M5-F: the proactive fixture store as an upstream. One store answers on `PROACTIVE_SHOP_HOST` and sits at a step
// (ids.ts): `setStep` moves `LOW_SKU`'s stock to that step's in the very dataset the upstream serves from, so the grant, the
// tokens and the rate bucket carry on across steps (a rebuilt upstream would forget the tokens it issued). The dataset is
// built at the first request or step, with the clock then: a module is evaluated before workerd has a real clock.
// The step is memory in the isolate that serves the fixture (the hub's singleton test-fakes object); a restart of that
// object starts again at step 0, so a test reads the step back (`state`) before it relies on it.
import { createShopifyUpstream } from '../../server'
import type { Dataset } from '../../dataset'
import { proactiveDataset, setStockInPlace } from './dataset'
import { PROACTIVE_STEPS, type ProactiveStep } from './ids'

export interface ProactiveShop {
  fetch(req: Request): Promise<Response>
  readonly step: ProactiveStep
  setStep(step: number): void
  /** The dataset the store serves, as it stands (built now when nothing has asked yet). */
  dataset(): Dataset
  /** The clock reading the dataset was built with, or null before it was built. */
  readonly builtAtMs: number | null
}

export function createProactiveShop(clock: () => number = Date.now): ProactiveShop {
  let step: ProactiveStep = 0
  let built: { dataset: Dataset; upstream: (req: Request) => Promise<Response>; at: number } | null = null
  const ensure = () => {
    if (built === null) {
      const at = clock()
      const dataset = proactiveDataset(step, at)
      built = { dataset, upstream: createShopifyUpstream(dataset), at }
    }
    return built
  }
  return {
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
    get builtAtMs() {
      return built?.at ?? null
    },
  }
}
