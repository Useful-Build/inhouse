// The four product writes in the brand's connected Shopify store, two settings and their undos:
// - `shopify.product.stop_overselling` and `.allow_overselling`: whether one variant sells after its stock runs out. No
//   effect flag, so "Always allow" may cover them, and many collect into one card;
// - `shopify.product.pause_selling` and `.resume_selling`: one product hidden from shoppers (draft), then back to the
//   status it had. Every shopper sees the difference, so each is an exact approval (`customer`), never under a grant.
// A pause names the status the product has now and its undo the one to restore, so the undo is the same arguments under
// the other tool. The hub checks the arguments again, reads the current value right before it sends and refuses when it
// moved (hub/packs/ecommerce-shopify/write/ops/product.ts). A member may approve any of them.
import { z } from 'zod'
import { countOf } from '../../../outbox/operations/count-words.ts'
import type { OperationEntry } from '../../../outbox/operations/types.ts'
import type { ResolveFacts } from '../../../permissions/types.ts'
import { detailOf, PRODUCTS_UNREAD_TEXT, variantRow } from '../../../outbox/detail.ts'
import type { CardFactsView } from '../../../outbox/detail.ts'
import { shopScope } from './shopify-order-tags.ts'

export const OversellingArgsSchema = z.strictObject({ variantId: z.string().regex(/^gid:\/\/shopify\/ProductVariant\/[1-9][0-9]{0,19}$/) })
export type OversellingArgs = z.infer<typeof OversellingArgsSchema>
/** `status` as the reads return it: the one the product has while it sells. */
export const SellingArgsSchema = z.strictObject({
  productId: z.string().regex(/^gid:\/\/shopify\/Product\/[1-9][0-9]{0,19}$/),
  status: z.enum(['ACTIVE', 'UNLISTED']),
})
export type SellingArgs = z.infer<typeof SellingArgsSchema>

const num = (id: string) => id.slice(id.lastIndexOf('/') + 1)
const at = (f: ResolveFacts) => (f.accounts.shopify?.shop ? ` (${f.accounts.shopify.shop})` : '')
const NO_EFFECTS = { money: false, customer: false, destructive: false, access: false, unreviewed: false } as const

const named = (id: string) => ({
  facts: { orderIds: [], variantIds: [id] },
  detail: (f: CardFactsView) => detailOf([variantRow(f, id)]),
})
/** What all four share: one record each, in the connected store. */
const one = { connector: 'shopify', records: () => 1, units: () => 1, memberMay: true, reversible: true, idempotent: false, unreadNote: PRODUCTS_UNREAD_TEXT } as const

const overselling = {
  ...one,
  args: OversellingArgsSchema,
  unitsLabel: 'variants',
  facts: (a: OversellingArgs) => named(a.variantId).facts,
  detail: (a: OversellingArgs, f: CardFactsView) => named(a.variantId).detail(f),
  effects: NO_EFFECTS,
  coalesces: true,
  defaults: { grant: { perDay: 50, unitsMax: 1 }, ceiling: { perDayMax: 200, unitsMax: 1 } },
} as const

export const shopifyStopOverselling: OperationEntry<OversellingArgs> & { key: 'shopify.product.stop_overselling' } = {
  ...overselling,
  key: 'shopify.product.stop_overselling',
  tool: 'shopify_product_stop_overselling',
  description: 'Stop one product variant in the connected Shopify store from selling after its stock runs out. It still sells what is in stock. Refused when it already stops at zero. Undo it with shopify_product_allow_overselling. A person approves it first unless they or an Admin set it to "Always allow".',
  promptWords: 'stop a product variant in the Shopify store from selling past zero stock',
  pageLine: 'Stop a product variant from selling after its stock runs out in Shopify. It still sells what is in stock.',
  scope: (_a, f) => shopScope('shopify.product.stop_overselling', f),
  itemLine: (a, f) => `Variant ${num(a.variantId)}${at(f)}: stop overselling`,
  itemRow: a => ({ ref: `Variant ${num(a.variantId)}`, change: 'stop overselling' }),
  batchTitle: c => `Stop overselling ${countOf(c.records, 'variant', 'variants')}`,
  card: a => ({ title: `Stop overselling variant ${num(a.variantId)}`, lines: ['It still sells what’s in stock, then stops at zero.'] }),
  like: { record: 'variantId', what: () => 'stopping overselling' },
  always: () => ({ what: 'stopping overselling' }),
}

export const shopifyAllowOverselling: OperationEntry<OversellingArgs> & { key: 'shopify.product.allow_overselling' } = {
  ...overselling,
  key: 'shopify.product.allow_overselling',
  tool: 'shopify_product_allow_overselling',
  description: 'Let one product variant in the connected Shopify store keep selling after its stock runs out: the undo of shopify_product_stop_overselling. Refused when it already does. A person approves it first unless they or an Admin set it to "Always allow".',
  promptWords: 'let a product variant in the Shopify store sell past zero stock again',
  pageLine: 'Let a product variant keep selling after its stock runs out in Shopify.',
  scope: (_a, f) => shopScope('shopify.product.allow_overselling', f),
  itemLine: (a, f) => `Variant ${num(a.variantId)}${at(f)}: allow overselling`,
  itemRow: a => ({ ref: `Variant ${num(a.variantId)}`, change: 'allow overselling' }),
  batchTitle: c => `Allow overselling on ${countOf(c.records, 'variant', 'variants')}`,
  card: a => ({ title: `Allow overselling on variant ${num(a.variantId)}`, lines: ['It keeps selling after its stock runs out.'] }),
  like: { record: 'variantId', what: () => 'allowing overselling' },
  always: () => ({ what: 'allowing overselling' }),
}

const selling = {
  ...one,
  args: SellingArgsSchema,
  unitsLabel: 'products',
  facts: (a: SellingArgs) => named(a.productId).facts,
  detail: (a: SellingArgs, f: CardFactsView) => named(a.productId).detail(f),
  effects: { ...NO_EFFECTS, customer: true },
  coalesces: false,
  defaults: { grant: null, ceiling: { perDayMax: 50, unitsMax: 1 } },
} as const

export const shopifyPauseSelling: OperationEntry<SellingArgs> & { key: 'shopify.product.pause_selling' } = {
  ...selling,
  key: 'shopify.product.pause_selling',
  tool: 'shopify_product_pause_selling',
  description: 'Pause selling one product in the connected Shopify store: it becomes a draft, which hides every variant of it on every sales channel, stock left or not. `status` is the status it has now, as products_search returns it; refused when that changed. Undo it with shopify_product_resume_selling and the same arguments. A person approves every one exactly.',
  promptWords: 'pause selling a product in the Shopify store, which hides all its variants',
  pageLine: 'Hide a product and all its variants from shoppers in Shopify by making it a draft.',
  scope: (_a, f) => shopScope('shopify.product.pause_selling', f),
  itemLine: (a, f) => `Product ${num(a.productId)}${at(f)}: pause selling, ${a.status.toLowerCase()} to draft`,
  itemRow: a => ({ ref: `Product ${num(a.productId)}`, change: `pause selling, ${a.status.toLowerCase()} to draft` }),
  card: a => ({ title: `Pause selling product ${num(a.productId)}`, lines: ['Hides every variant of it on every sales channel.', `Status: ${a.status.toLowerCase()} to draft`] }),
}

/** What approving does, in full: the draft may never have been on sale, so the card never says "back". */
const RESUMED: Readonly<Record<SellingArgs['status'], string>> = {
  ACTIVE: 'Puts it on sale to everyone on its sales channels, with every variant.',
  UNLISTED: 'Makes it unlisted: only people with its link can see and buy it.',
}

export const shopifyResumeSelling: OperationEntry<SellingArgs> & { key: 'shopify.product.resume_selling' } = {
  ...selling,
  key: 'shopify.product.resume_selling',
  tool: 'shopify_product_resume_selling',
  description: 'Sell one draft product in the connected Shopify store again: the undo of shopify_product_pause_selling. ACTIVE puts it on sale to everyone; UNLISTED lets only people with its link reach it. Only for a product that was on sale before, with the `status` it had then: when you don\'t know either, ask the person first. Refused when the product is no longer a draft. A person approves every one exactly.',
  promptWords: 'sell a paused product in the Shopify store again',
  pageLine: 'Put a draft product on sale in Shopify, to everyone or only to people with its link.',
  scope: (_a, f) => shopScope('shopify.product.resume_selling', f),
  itemLine: (a, f) => `Product ${num(a.productId)}${at(f)}: resume selling, draft to ${a.status.toLowerCase()}`,
  itemRow: a => ({ ref: `Product ${num(a.productId)}`, change: `resume selling, draft to ${a.status.toLowerCase()}` }),
  card: a => ({ title: `Resume selling product ${num(a.productId)}`, lines: [RESUMED[a.status], `Status: draft to ${a.status.toLowerCase()}`] }),
}
