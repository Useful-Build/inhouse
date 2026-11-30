// M5-F: the write store's side of the proactive fixture: the eight open orders that hold `LOW_SKU` (dataset.ts), with the
// tags each already carries. Three carry the pinned tag, one carries another tag, four carry nothing, so five orders lack
// the pinned tag (the most one background action may name). `tag_add` and its Undo work on the write store, which keeps the
// tags; the read store has no tags field. Seeded by the hub's `proactive` op (hub/testing/proactive.ts). No npm imports.
import type { FakeWriteOrder } from '../../write/server'
import { LOW_ORDER_NUMS, orderGid, PROACTIVE_TAG, TAGGED_ORDER_NUMS } from './ids'

/** The tags an order starts with: the pinned tag on the first three (one also `vip`), `vip` alone on the fourth. */
const startTags = (n: number): string[] =>
  TAGGED_ORDER_NUMS.includes(n) ? (n === 4002 ? [PROACTIVE_TAG, 'vip'] : [PROACTIVE_TAG]) : n === 4004 ? ['vip'] : []

/** A fresh copy each call: the write store changes its orders' tags. */
export const proactiveWriteOrders = (): FakeWriteOrder[] =>
  LOW_ORDER_NUMS.map(n => ({ id: orderGid(n), name: `#${n}`, tags: startTags(n) }))
