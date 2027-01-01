// Test kit for the Shopify connector (tests only; route.ts and tools/ never import it, so it's never bundled).
// A ShopifyReadClient over H0's SignIn core and a recorded upstream: the same document check, grant, scope check and
// read call the hub runs, minus the Durable Object.
import type { z } from 'zod'
import type { CallerScope, HubResult } from '../../index/contract'
import { ok } from '../../index/errors'
import { parseKeyRing } from '../../crypto/keyring'
import type { ShopifyReadClient, ToolContext, ToolDef } from '../../registry/registry'
import { SignInCore } from '../../signin/core'
import type { Upstream } from './signin/provider'
import { FakeAlarm, MemStore, START_MS, ringJson } from '../../signin/testing/kit'
import { createShopifyUpstream, TEST_CLIENT_ID, TEST_CLIENT_SECRET, type ShopifyUpstreamOptions } from '../../../test/upstreams/shopify/server'
import type { OrderNode } from '../../../test/upstreams/shopify/dataset'
import { dataset as handDataset } from '../../../test/upstreams/shopify/recordings/hand/dataset'
import * as D from './documents'
import { shopifyReadProvider } from './read-provider'
import { shopifyConnector } from './route'
import { currencyExponent } from './shape'
import { collectionGet, collectionGetParser } from './tools/collection-get'
import { collectionsSearch, collectionsSearchParser } from './tools/collections-search'
import { discountsSearch, discountsSearchParser } from './tools/discounts-search'
import { figuresRefundsPage, figuresRefundsPageParser } from './tools/figures-refunds-page'
import { figuresSalesPage, figuresSalesPageParser } from './tools/figures-sales-page'
import { figuresWaitingPage, figuresWaitingPageParser } from './tools/figures-waiting-page'
import { inventoryLevelsGet, inventoryLevelsGetParser } from './tools/inventory-levels-get'
import { orderGet, orderGetParser } from './tools/order-get'
import { orderTrackingGet, orderTrackingGetParser } from './tools/order-tracking-get'
import { ordersSearch, ordersSearchParser } from './tools/orders-search'
import { productGet, productGetParser } from './tools/product-get'
import { productsSearch, productsSearchParser } from './tools/products-search'
import { refundsSearch, refundsSearchParser } from './tools/refunds-search'
import { returnsSearch, returnsSearchParser } from './tools/returns-search'
import { stockLevelsPage, stockLevelsPageParser } from './tools/stock-levels-page'
import { stockSalesPage, stockSalesPageParser } from './tools/stock-sales-page'

export { handDataset }

export const SCOPE: CallerScope = { kind: 'server', job: 'test', requestId: 'req-test' }

export type ToolSpec = { tool: ToolDef<any>; operation: keyof typeof D.TOOL_OPERATIONS; parser: z.ZodType<unknown> }

export const TOOLS: Record<string, ToolSpec> = {
  orders_search: { tool: ordersSearch, operation: 'OrdersSearch', parser: ordersSearchParser },
  order_get: { tool: orderGet, operation: 'OrderGet', parser: orderGetParser },
  order_tracking_get: { tool: orderTrackingGet, operation: 'OrderTrackingGet', parser: orderTrackingGetParser },
  refunds_search: { tool: refundsSearch, operation: 'RefundsSearch', parser: refundsSearchParser },
  returns_search: { tool: returnsSearch, operation: 'ReturnsSearch', parser: returnsSearchParser },
  products_search: { tool: productsSearch, operation: 'ProductsSearch', parser: productsSearchParser },
  inventory_levels_get: { tool: inventoryLevelsGet, operation: 'InventoryLevelsGet', parser: inventoryLevelsGetParser },
  product_get: { tool: productGet, operation: 'ProductGet', parser: productGetParser },
  collections_search: { tool: collectionsSearch, operation: 'CollectionsSearch', parser: collectionsSearchParser },
  collection_get: { tool: collectionGet, operation: 'CollectionGet', parser: collectionGetParser },
  discounts_search: { tool: discountsSearch, operation: 'DiscountsSearch', parser: discountsSearchParser },
  figures_sales_page: { tool: figuresSalesPage, operation: 'FiguresSalesPage', parser: figuresSalesPageParser },
  figures_refunds_page: { tool: figuresRefundsPage, operation: 'FiguresRefundsPage', parser: figuresRefundsPageParser },
  figures_waiting_page: { tool: figuresWaitingPage, operation: 'FiguresWaitingPage', parser: figuresWaitingPageParser },
  stock_sales_page: { tool: stockSalesPage, operation: 'StockSalesPage', parser: stockSalesPageParser },
  stock_levels_page: { tool: stockLevelsPage, operation: 'StockLevelsPage', parser: stockLevelsPageParser },
}

/** A read client over a fresh SignIn core and `upstream`. */
export function signInClient(upstream: Upstream, nowMs: () => number = () => START_MS): { client: ShopifyReadClient; core: SignInCore } {
  const ring = ringJson(['k1'], 'k1')
  const core = new SignInCore({
    store: new MemStore(),
    now: nowMs,
    alarm: new FakeAlarm(),
    upstream: async () => upstream,
    keyring: () => parseKeyRing(ring),
    shopify: () => ({ shop: 'example-fixture', clientId: TEST_CLIENT_ID, clientSecret: TEST_CLIENT_SECRET }),
    readProvider: shopifyReadProvider,
    scopesFor: async id => (id === shopifyConnector.accountId ? shopifyConnector.scopes : null),
  })
  return { client: coreClient(core), core }
}

/** A read client over `core`, as signin.ts builds one. `customerDetails`: the registry's word for the call (registry.ts `runTool`). */
export const coreClient = (core: SignInCore, customerDetails = false): ShopifyReadClient => ({
  graphql: (document, variables, apiVersion) =>
    core.query({ accountId: shopifyConnector.accountId, document, variables, apiVersion: apiVersion ?? D.SHOPIFY_API_VERSION }),
  protectedRead: (name, args) => core.protectedRead({ accountId: shopifyConnector.accountId, name, args, apiVersion: D.SHOPIFY_API_VERSION, customerDetails }),
})

export const fakeClient = (dataset: unknown = handDataset, options: ShopifyUpstreamOptions = {}) =>
  signInClient(createShopifyUpstream(dataset, options)).client

/** A client that answers every call with this `data` (for parser and mapper properties). */
export const dataClient = (data: unknown): ShopifyReadClient => ({ graphql: async () => ok({ data }) })

export const ctxFor = (shopify: ShopifyReadClient, nowMs = START_MS): ToolContext => ({ shopify, scope: SCOPE, nowMs })

/** Parses input with the tool's own schema (as the gateway does) and runs it. */
export async function call(name: string, input: unknown, shopify: ShopifyReadClient, nowMs = START_MS): Promise<HubResult<unknown>> {
  const spec = TOOLS[name]
  if (!spec) throw new Error(`no tool ${name}`)
  const parsed = spec.tool.input.safeParse(input)
  if (!parsed.success) throw new Error(`bad input for ${name}: ${parsed.error.message}`)
  return spec.tool.run(ctxFor(shopify, nowMs), parsed.data)
}

/** `call`'s value; a refusal throws with its code. */
export async function value<T>(name: string, input: unknown, shopify: ShopifyReadClient = fakeClient()): Promise<T> {
  const r = await call(name, input, shopify)
  if (!r.ok) throw new Error(`${name} failed: ${r.error.code}`)
  return r.value as T
}

/** A client credentials grant asked of a recorded upstream itself, past the SignIn core. */
export const grant = (up: Upstream, secret = TEST_CLIENT_SECRET): Promise<Response> =>
  up(
    new Request('https://example-fixture.myshopify.com/admin/oauth/access_token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: TEST_CLIENT_ID, client_secret: secret }).toString(),
    }),
  )
export const token = async (up: Upstream): Promise<string> => ((await (await grant(up)).json()) as { access_token: string }).access_token

export const usd = (amount: string) => ({ shopMoney: { amount, currencyCode: 'USD' } })
/** An instant on a whole second, as Shopify writes it. */
export const iso = (ms: number): string => new Date(ms).toISOString().replace('.000Z', 'Z')

/** A paid, shipped order of one line, with no refund or return, but for what `over` says. */
export const orderNode = (over: Pick<OrderNode, 'id' | 'name' | 'processedAt'> & Partial<OrderNode>): OrderNode => ({
  updatedAt: over.processedAt,
  cancelledAt: null,
  displayFinancialStatus: 'PAID',
  displayFulfillmentStatus: 'FULFILLED',
  returnStatus: 'NO_RETURN',
  currentTotalPriceSet: usd('10.00'),
  totalRefundedSet: usd('0.00'),
  totalPriceSet: usd('10.00'),
  test: false,
  currentSubtotalLineItemsQuantity: 1,
  lineItems: { nodes: [{ sku: 'SKU-1', title: 'Title', currentQuantity: 1, unfulfilledQuantity: 0, originalUnitPriceSet: usd('10.00') }] },
  refunds: [],
  returns: { nodes: [] },
  ...over,
})

/** Shopify's Decimal for a minor amount: the currency's fraction digits, and one digit for a currency with none ("1500.0"). */
export function decimal(minor: bigint, currency: string): string {
  const exponent = currencyExponent(currency)
  const neg = minor < 0n
  const digits = (neg ? -minor : minor).toString().padStart(exponent + 1, '0')
  return `${neg ? '-' : ''}${digits.slice(0, digits.length - exponent)}.${exponent ? digits.slice(digits.length - exponent) : '0'}`
}

export const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).byteLength

// Worst-case upstream data: every list at the length its document asks for, every string far past its cap in the
// costliest characters for JSON (a quote, an astral code point, a control character, a two-byte letter), every
// nullable present, every number at its widest.
export const WORST = {
  /** Exactly `cap` JSON bytes of four-byte code points, then costly overflow the cap must cut. Every cap is a multiple of 4. */
  str: (cap: number) => {
    if (cap % 4 !== 0) throw new Error('caps are multiples of 4')
    return '🏕'.repeat(cap / 4) + '\u0001"é🏕'.repeat(20)
  },
  id: `gid://shopify/${'A'.repeat(32)}/${'9'.repeat(20)}`,
  money: { shopMoney: { amount: '-90071992547409.91', currencyCode: 'USD' } },
  // Year 10000 once in UTC: `iso` becomes '+010000-…' (27 bytes), the widest a 4-digit-year input can produce.
  instant: '9999-12-31T23:59:59.999-23:59',
  enum: 'A'.repeat(40),
  int: -2147483648,
  cursor: 'A'.repeat(512),
}
const rep = <T>(n: number, f: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => f(i))
const W = WORST
const L = D.LIMITS
const CAPS = D.CAPS
const more = { hasNextPage: true }
const page = { hasNextPage: true, endCursor: W.cursor }
const core = () => ({
  id: W.id,
  name: W.str(CAPS.orderName),
  processedAt: W.instant,
  cancelledAt: W.instant,
  test: false,
  displayFinancialStatus: W.enum,
  displayFulfillmentStatus: W.enum,
  returnStatus: W.enum,
  currentTotalPriceSet: W.money,
  totalOutstandingSet: W.money,
  totalRefundedSet: W.money,
  fulfillments: rep(L.fulfillments, () => ({ createdAt: W.instant, status: 'SUCCESS' })),
})
const refundNode = (lines: number) => ({
  createdAt: W.instant,
  note: W.str(CAPS.refundNoteGet),
  totalRefundedSet: W.money,
  refundLineItems: { nodes: rep(lines, () => ({ quantity: W.int, restockType: W.enum, lineItem: { sku: W.str(CAPS.sku) } })), pageInfo: more },
})
const returnNode = (lines: number) => ({
  name: W.str(CAPS.returnName),
  status: W.enum,
  createdAt: W.instant,
  returnLineItems: {
    nodes: rep(lines, () => ({
      quantity: W.int,
      unprocessedQuantity: W.int,
      returnReasonDefinition: { name: W.str(CAPS.reason) },
      fulfillmentLineItem: { lineItem: { sku: W.str(CAPS.sku) } },
    })),
    pageInfo: more,
  },
})

export const WORST_NAME = `#${'A'.repeat(32)}`
export const WORST_SKU = 'S'.repeat(64)

const worstVariant = (i: number) => `gid://shopify/ProductVariant/${'9'.repeat(17)}${String(i).padStart(3, '0')}`

const WORST_PRODUCT = `gid://shopify/Product/${'9'.repeat(20)}`
const WORST_COLLECTION = `gid://shopify/Collection/${'9'.repeat(20)}`
const collectionNode = () => ({ id: WORST_COLLECTION, title: W.str(CAPS.title), handle: W.str(CAPS.handle), productsCount: { count: 2147483647 }, sources: [{ id: 'gid://shopify/CollectionConditionsSource/1', shareable: false, targetType: 'PRODUCTS', inclusion: { conditions: [] }, exclusion: null }] })

/** The maximal input and upstream data per tool. */
export const MAXIMAL: Record<string, { input: unknown; data: unknown }> = {
  orders_search: {
    input: { first: L.ordersSearch.maxFirst },
    data: {
      orders: {
        nodes: rep(L.ordersSearch.maxFirst, () => ({
          ...core(),
          currentSubtotalLineItemsQuantity: 2147483647,
          lineItems: { nodes: rep(L.ordersSearch.lines, () => ({ sku: W.str(CAPS.sku), currentQuantity: W.int })), pageInfo: more },
        })),
        pageInfo: page,
      },
    },
  },
  order_get: {
    input: { name: WORST_NAME },
    data: {
      orders: {
        nodes: [
          {
            ...core(),
            name: WORST_NAME,
            // Short enough that all of them fit the shared cap, so the list really reaches its length.
            tags: rep(L.orderGet.tags + 1, () => '🏕'.repeat(11)),
            lineItems: {
              nodes: rep(L.orderGet.lines, () => ({
                id: W.id,
                sku: W.str(CAPS.sku),
                title: W.str(CAPS.title),
                currentQuantity: W.int,
                unfulfilledQuantity: W.int,
                originalUnitPriceSet: W.money,
                discountedUnitPriceAfterAllDiscountsSet: W.money,
              })),
              pageInfo: more,
            },
            refunds: rep(L.orderGet.refunds + 1, () => refundNode(L.orderGet.refundLines)),
            returns: { nodes: rep(L.orderGet.returns, () => returnNode(L.orderGet.returnLines)), pageInfo: more },
          },
        ],
      },
    },
  },
  order_tracking_get: {
    input: { name: WORST_NAME },
    data: {
      orders: {
        nodes: [
          {
            id: W.id,
            name: WORST_NAME,
            cancelledAt: W.instant,
            displayFulfillmentStatus: W.enum,
            fulfillments: rep(L.orderTracking.shipments + 1, () => ({
              createdAt: W.instant,
              status: W.enum,
              displayStatus: W.enum,
              estimatedDeliveryAt: W.instant,
              // Exactly at its cap: a longer number is left out whole.
              trackingInfo: rep(L.orderTracking.tracking + 1, () => ({ company: W.str(CAPS.carrier), number: '🏕'.repeat(CAPS.trackingNumber / 4) })),
            })),
          },
        ],
      },
    },
  },
  refunds_search: {
    input: { createdFrom: '2000-01-01T00:00:00Z', first: L.refundsSearch.maxFirst },
    data: {
      orders: {
        nodes: rep(L.refundsSearch.maxFirst, () => ({
          id: W.id,
          // Exactly at the cap, so the name is listed in ordersWithUnreadRefunds (a longer one is left out).
          name: '🏕'.repeat(CAPS.orderName / 4),
          test: false,
          refunds: rep(L.refundsSearch.scan + 1, () => refundNode(L.refundsSearch.refundLines)),
        })),
        pageInfo: page,
      },
    },
  },
  returns_search: {
    input: { first: L.returnsSearch.maxFirst },
    data: {
      orders: {
        nodes: rep(L.returnsSearch.maxFirst, () => ({
          id: W.id,
          name: W.str(CAPS.orderName),
          test: false,
          returns: { nodes: rep(L.returnsSearch.returns, () => returnNode(L.returnsSearch.returnLines)), pageInfo: more },
        })),
        pageInfo: page,
      },
    },
  },
  products_search: {
    input: { first: L.productsSearch.maxFirst },
    data: {
      shop: { currencyCode: 'USD' },
      products: {
        nodes: rep(L.productsSearch.maxFirst, () => ({
          id: W.id,
          title: W.str(CAPS.title),
          status: W.enum,
          totalInventory: W.int,
          tracksInventory: true,
          variants: {
            nodes: rep(L.productsSearch.variants, () => ({
              id: `gid://shopify/ProductVariant/${'9'.repeat(20)}`, sku: W.str(CAPS.sku), title: W.str(CAPS.variantTitle), price: '-90071992547409.91',
              inventoryQuantity: W.int, inventoryPolicy: 'DENY', inventoryItem: { tracked: true },
            })),
            pageInfo: page,
          },
        })),
        pageInfo: page,
      },
    },
  },
  product_get: {
    input: { productId: WORST_PRODUCT },
    data: {
      shop: { currencyCode: 'USD' },
      products: {
        nodes: [{
          id: WORST_PRODUCT,
          title: W.str(CAPS.fullTitle),
          status: W.enum,
          descriptionHtml: W.str(CAPS.description),
          // Short enough that all of them fit the shared cap, so the list really reaches its length.
          tags: rep(L.productGet.tags + 1, () => '🏕'.repeat(5)),
          seo: { title: W.str(CAPS.fullTitle), description: W.str(CAPS.seoDescription) },
          media: { nodes: rep(L.productGet.images, () => ({ alt: W.str(CAPS.imageAlt), preview: { image: { url: W.str(CAPS.imageUrl) } } })), pageInfo: more },
          variants: {
            nodes: rep(L.productGet.variants, () => ({
              id: `gid://shopify/ProductVariant/${'9'.repeat(20)}`, sku: W.str(CAPS.sku), title: W.str(CAPS.variantTitle), price: '-90071992547409.91', compareAtPrice: '-90071992547409.91',
            })),
            pageInfo: page,
          },
        }],
      },
    },
  },
  collections_search: {
    input: { first: L.collectionsSearch.maxFirst },
    data: { collections: { nodes: rep(L.collectionsSearch.maxFirst, collectionNode), pageInfo: page } },
  },
  collection_get: {
    input: { collectionId: WORST_COLLECTION },
    data: {
      collections: {
        nodes: [{ ...collectionNode(), products: { nodes: rep(L.collectionGet.products, () => ({ id: W.id, title: W.str(CAPS.title), status: W.enum })), pageInfo: page } }],
      },
    },
  },
  // The figure reads' worst case: a full page spread over the longest range (31 days), every refund list one past its cap.
  figures_sales_page: {
    input: { tz: 'Europe/Berlin', from: '2026-10-01', to: '2026-11-01' },
    data: {
      orders: {
        nodes: rep(L.figures.salesFirst, i => ({
          processedAt: `2026-10-${String((i % 31) + 1).padStart(2, '0')}T12:00:00Z`,
          cancelledAt: null,
          test: false,
          totalPriceSet: { shopMoney: { amount: '1000000.00', currencyCode: 'USD' } },
        })),
        pageInfo: page,
      },
    },
  },
  figures_refunds_page: {
    input: { tz: 'Europe/Berlin', from: '2026-10-01', to: '2026-11-01' },
    data: {
      orders: {
        nodes: rep(L.figures.refundsFirst, o => ({
          processedAt: '2026-09-01T00:00:00Z',
          cancelledAt: null,
          test: false,
          refunds: rep(L.figures.refunds + 1, i => ({
            createdAt: `2026-10-${String(((o * L.figures.refunds + i) % 31) + 1).padStart(2, '0')}T12:00:00Z`,
            totalRefundedSet: { shopMoney: { amount: '1000000.00', currencyCode: 'USD' } },
          })),
        })),
        pageInfo: page,
      },
    },
  },
  figures_waiting_page: {
    input: {},
    data: {
      orders: {
        nodes: rep(L.figures.waitingFirst, i => ({ processedAt: `2026-11-${String((i % 28) + 1).padStart(2, '0')}T12:00:00Z`, cancelledAt: null, test: false })),
        pageInfo: page,
      },
    },
  },
  // The stock reads' worst case: every line another variant with the longest id, but for the last order, which is too long
  // for the page; and every variant of a page with a supplier and a cost, but for the last, which is gone.
  stock_sales_page: {
    input: { tz: 'Europe/Berlin', from: '2026-10-01', to: '2026-11-01' },
    data: {
      orders: {
        nodes: rep(L.stock.ordersFirst, o => ({
          id: `gid://shopify/Order/${'9'.repeat(20)}`, processedAt: `2026-10-${String((o % 31) + 1).padStart(2, '0')}T12:00:00Z`, cancelledAt: null, test: false,
          lineItems: {
            nodes: rep(L.stock.lines, l => ({ quantity: 2147483647, variant: { id: `gid://shopify/ProductVariant/${'9'.repeat(16)}${String(o * L.stock.lines + l).padStart(4, '0')}` } })),
            pageInfo: { hasNextPage: o === L.stock.ordersFirst - 1, endCursor: W.cursor },
          },
        })),
        pageInfo: page,
      },
    },
  },
  stock_levels_page: {
    input: { ids: rep(L.stock.variants, worstVariant) },
    data: {
      shop: { name: 'Example Shop', currencyCode: 'USD' },
      nodes: rep(L.stock.variants, i => (i === L.stock.variants - 1 ? null : {
        id: worstVariant(i), sku: W.str(CAPS.sku), title: W.str(CAPS.variantTitle), createdAt: W.instant, inventoryQuantity: W.int, inventoryPolicy: 'CONTINUE',
        product: { title: W.str(CAPS.title), vendor: W.str(CAPS.vendor), status: 'ACTIVE' },
        inventoryItem: {
          tracked: true, unitCost: { amount: '90071992547409.91', currencyCode: 'USD' },
          inventoryLevels: { nodes: rep(L.stock.levels, () => ({ quantities: [{ name: 'incoming', quantity: W.int }] })), pageInfo: { hasNextPage: false } },
        },
      })),
    },
  },
  discounts_search: {
    input: { first: L.discountsSearch.maxFirst },
    data: {
      discountNodes: {
        nodes: rep(L.discountsSearch.maxFirst, () => ({
          discount: {
            __typename: 'DiscountCodeBasic', status: 'SCHEDULED', startsAt: W.instant, endsAt: W.instant, usageLimit: 2147483647, appliesOncePerCustomer: false,
            asyncUsageCount: 2147483647, codesCount: { count: 2147483647 }, codes: { nodes: [{ code: W.str(CAPS.discountCode) }] },
            customerGets: { value: { amount: { amount: '90071992547409.91', currencyCode: 'USD' } } },
          },
        })),
        pageInfo: page,
      },
    },
  },
  inventory_levels_get: {
    input: { sku: WORST_SKU },
    data: {
      productVariants: {
        nodes: rep(L.inventoryLevelsGet.first, () => ({
          id: W.id,
          sku: WORST_SKU,
          title: W.str(CAPS.variantTitle),
          inventoryPolicy: 'CONTINUE',
          product: { id: W.id, title: W.str(CAPS.title), status: W.enum },
          inventoryItem: {
            id: W.id,
            tracked: true,
            inventoryLevels: {
              nodes: rep(L.inventoryLevelsGet.levels, () => ({
                location: { id: W.id, name: W.str(CAPS.location) },
                quantities: D.QUANTITY_NAMES.map(name => ({ name, quantity: W.int })),
              })),
              pageInfo: more,
            },
          },
        })),
        pageInfo: more,
      },
    },
  },
}
