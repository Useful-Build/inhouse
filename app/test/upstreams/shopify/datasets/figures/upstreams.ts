// The figures store's two shops (Today build 2, PR 3), by host: one whose every read answers, one whose refunds read is
// refused. The hub's test build registers `FIGURES_UPSTREAMS` in hub/testing/index.ts like `READ_SIDE_UPSTREAMS` (that line
// is the orchestrator's: the PR body). Each shop's store is built on its first request, not when this module loads:
// workerd's `Date.now()` is 0 until a request is being handled, so a store built at load would hold 1970's orders (as
// test/upstreams/morning-check/upstreams.ts `lazyUpstream`). Imports no npm package (bundled into the hub).
import { createShopifyUpstream } from '../../server.ts'
import { FIGURES_HOST, FIGURES_NO_REFUNDS_HOST, figuresDataset } from './dataset.ts'

export type Upstream = (req: Request) => Promise<Response>

export function figuresUpstreams(clock: () => number = Date.now): Record<string, Upstream> {
  const lazy = (recordRefunds: boolean): Upstream => {
    let built: Upstream | undefined
    return req => (built ??= createShopifyUpstream(figuresDataset(clock(), recordRefunds)))(req)
  }
  return { [FIGURES_HOST]: lazy(true), [FIGURES_NO_REFUNDS_HOST]: lazy(false) }
}

export const FIGURES_UPSTREAMS: Record<string, Upstream> = figuresUpstreams()
