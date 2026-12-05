// The figures store's two shops (Today build 2, PR 3), by host: one whose every read answers, one whose refunds read is
// refused. The hub's test build registers `FIGURES_UPSTREAMS` in hub/testing/index.ts like `READ_SIDE_UPSTREAMS` (that line
// is the orchestrator's: the PR body). Built when this module loads. Imports no npm package (bundled into the hub).
import { createShopifyUpstream } from '../../server.ts'
import { FIGURES_HOST, FIGURES_NO_REFUNDS_HOST, figuresDataset } from './dataset.ts'

export type Upstream = (req: Request) => Promise<Response>

export function figuresUpstreams(nowMs: number = Date.now()): Record<string, Upstream> {
  return {
    [FIGURES_HOST]: createShopifyUpstream(figuresDataset(nowMs)),
    [FIGURES_NO_REFUNDS_HOST]: createShopifyUpstream(figuresDataset(nowMs, false)),
  }
}

export const FIGURES_UPSTREAMS: Record<string, Upstream> = figuresUpstreams()
