// M5-F: the names the proactive fixture store is built from, in a file with no imports so a scripted scenario, the hub's
// seam and a test can all read them without pulling in the dataset builder. Invented data only.

/** The shop host the proactive fixture answers on (registered in hub/testing/index.ts; a test points the brand's shop at it). */
export const PROACTIVE_SHOP_HOST = 'proactive-fixture.myshopify.com'

/** The tag a background run adds (the check's pinned tag). Some of the fixture's orders already carry it. */
export const PROACTIVE_TAG = 'stock-watch'

/** The one top-20 SKU whose days of stock fall under 7 over the three steps. It is sales rank 11 of 24. */
export const LOW_SKU = 'PS-11'

/** The store's steps: the order of the stock levels the test walks. Step 0 is where a fresh or reset store starts. */
export const PROACTIVE_STEPS = [0, 1, 2] as const
export type ProactiveStep = (typeof PROACTIVE_STEPS)[number]

/**
 * Units of `LOW_SKU` available at each step. It sold 14 units in the last 14 days (one a day), so its days of stock are
 * these numbers: 12, then 9, then 5, the first one under 7.
 */
export const STEP_STOCK: Readonly<Record<ProactiveStep, number>> = { 0: 12, 1: 9, 2: 5 }

/** The window the sales rate and the top-20 rank are counted over, in days. */
export const SALES_WINDOW_DAYS = 14

/** The rule's threshold: "under 7 days of stock". */
export const LOW_DAYS = 7

/** The number of SKUs a "top" list takes. */
export const TOP_N = 20

/**
 * The open, unfulfilled orders that hold `LOW_SKU` (order numbers; the name is `#<n>`). The first three already carry
 * `PROACTIVE_TAG` and the next five do not, so a run that tags at most 5 orders tags exactly the five without it.
 */
export const LOW_ORDER_NUMS: readonly number[] = [4001, 4002, 4003, 4004, 4005, 4006, 4007, 4008]
/** The ones of those that already carry `PROACTIVE_TAG`. */
export const TAGGED_ORDER_NUMS: readonly number[] = [4001, 4002, 4003]

/** An order's gid, as the read store and the write store both name it. */
export const orderGid = (n: number): string => `gid://shopify/Order/${9_000_000_000 + n}`
