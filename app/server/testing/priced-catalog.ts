import { CATALOG } from '../model/catalog.ts'
import type { CatalogModel } from '../model/catalog.ts'

/** The shipped catalogue with a simple price on every model, for tests where the values don't matter. */
export const PRICED_CATALOG: CatalogModel[] = CATALOG.map(m => ({
  ...m, price: { tiers: [{ uptoInputTokens: null, input: 1, output: 1, cacheWrite5m: 1, cacheWrite1h: 1, cacheRead: 1 }], fastModeMultiplier: null, geoMultipliers: {}, webSearchPerUse: 1 },
}))
