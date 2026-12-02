// The fixture store (the recorded fake Shopify on the eval hub, test/upstreams/shopify/recordings/fixture/dataset.ts),
// parsed once and checked by the fake's own reader: what every task's oracle is a pure function over (N86, section 1).
import { checkDataset, type Dataset } from '../../test/upstreams/shopify/dataset.ts'
import { dataset } from '../../test/upstreams/shopify/recordings/fixture/dataset.ts'

export const FIXTURE_STORE: Dataset = checkDataset(dataset)
