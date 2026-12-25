// The saved and deployed names the product Worker holds, pinned where each is defined or written.
// A rename orphans saved rows (D1, settings, routines, notices) or breaks a deployed binding, so a change here
// is Lane 4 on its own. The hub's own names are pinned in hub/freeze/.
// Expected values are literals written here.
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { accessMatrix } from '../access-matrix.ts'
import { all, first, stmt } from '../db/sql.ts'
import { openStores } from '../db/stores.ts'
import { NOTICE_TEMPLATES } from '../notices/templates.ts'
import { ACCOUNT_IDS } from '../outbox/facts.ts'
import { OPERATIONS } from '../outbox/operations/index.ts'
import { RESULT_HANDLERS } from '../routines/results.ts'
import { SYSTEM_ROUTINE_DESCRIPTIONS, SYSTEM_ROUTINE_PROMPTS } from '../routines/prompts.ts'
import { routes, webhookRoutes } from '../routes.ts'
import { RESERVED_CONNECTION_SLUGS } from '../../shared/contract/connections.ts'

/** The server's own sources (no tests, nor the write-safety tests' harness), read as text: what reads a deployed secret by name. Comments are stripped. */
const SOURCES = import.meta.glob<string>(['../**/*.ts', '!../**/*.test.ts', '!../outbox/write-safety/test-support.ts', '!../**/*.d.ts'], { query: '?raw', import: 'default', eager: true })
const code = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')

describe('saved names (N76), product Worker side', () => {
  it('account ids', () => {
    // Slack has no saved account id since open-tools T3b: the brand's Slack is its connection's `mcp:<slug>`, named by the hub.
    expect(ACCOUNT_IDS).toEqual({ shopify: 'shopify:store' })
  })

  it('the eight operation keys and their agent tool names', () => {
    expect(Object.fromEntries(Object.entries(OPERATIONS).map(([k, e]) => [k, [e.key, e.tool]]))).toEqual({
      'shopify.order.tag_add': ['shopify.order.tag_add', 'shopify_order_tag_add'],
      'slack.channel.post': ['slack.channel.post', 'slack_channel_post'],
      'shopify.order.tag_remove': ['shopify.order.tag_remove', 'shopify_order_tag_remove'],
      'shopify.draft_order.create': ['shopify.draft_order.create', 'shopify_draft_order_create'],
      'shopify.inventory.restock': ['shopify.inventory.restock', 'shopify_inventory_restock'],
      'shopify.inventory.reduce': ['shopify.inventory.reduce', 'shopify_inventory_reduce'],
      'shopify.refund.create': ['shopify.refund.create', 'shopify_refund_create'],
      'shopify.product.stop_overselling': ['shopify.product.stop_overselling', 'shopify_product_stop_overselling'],
      'shopify.product.allow_overselling': ['shopify.product.allow_overselling', 'shopify_product_allow_overselling'],
      'shopify.product.pause_selling': ['shopify.product.pause_selling', 'shopify_product_pause_selling'],
      'shopify.product.resume_selling': ['shopify.product.resume_selling', 'shopify_product_resume_selling'],
      'shopify.order.hold': ['shopify.order.hold', 'shopify_order_hold'],
      'shopify.order.release_hold': ['shopify.order.release_hold', 'shopify_order_release_hold'],
      'mcp.tool.call': ['mcp.tool.call', 'mcp.tool.call'], // never called by this name: each connected write is listed under its own
      'purchase_order.create': ['purchase_order.create', 'purchase_order_create'],
    })
  })

  it('D1: the table privacy_requests and the columns connector_accounts.shop and .currency (the migrations applied)', async () => {
    expect(await first(env.DB, stmt("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'privacy_requests'"))).toEqual({ name: 'privacy_requests' })
    const columns = (await all<{ name: string }>(env.DB, stmt("SELECT name FROM pragma_table_info('connector_accounts')"))).map(c => c.name)
    expect(columns).toContain('shop')
    expect(columns).toContain('currency')
  })

  it('the privacy store writes privacy_requests for each topic, and each notice carries its template, the source shopify-privacy and its words', async () => {
    const NOTICES = {
      'customers/data_request': ['privacy_data_request', 'Shopify sent a customer data request. Inhouse support (wasim@usefulbuild.com) will answer it within 30 days'],
      'customers/redact': ['privacy_customer_redact', "Shopify asked to erase a customer's data. Inhouse support (wasim@usefulbuild.com) will handle it within 30 days"],
      'shop/redact': ['privacy_shop_redact', "Shopify asked to erase this store's data. Inhouse support (wasim@usefulbuild.com) will follow up with you"],
    } as const
    const stores = openStores(env)
    for (const [topic, [template, text]] of Object.entries(NOTICES) as [keyof typeof NOTICES, (typeof NOTICES)[keyof typeof NOTICES]][]) {
      const { id, created } = await stores.privacyRequests.record(
        { webhookId: `freeze-webhook-${topic}`, bodySha256: topic.length.toString(16).padStart(64, '0'), topic, parsed: null },
        { nowMs: 1_800_000_000_000, requestId: `req-freeze-${template}` },
      )
      expect(created, topic).toBe(true)
      expect(await first(env.DB, stmt('SELECT topic FROM privacy_requests WHERE id = ?', id)), topic).toEqual({ topic })
      expect(await first(env.DB, stmt('SELECT template, source FROM notices WHERE id = ?', `privacy-${id}`)), topic).toEqual({ template, source: 'shopify-privacy' })
      expect(NOTICE_TEMPLATES[template], topic).toMatchObject({ source: 'shopify-privacy', text })
    }
  })

  it('the slugs no connection may take, in the product\'s two copies (the hub\'s in hub/freeze/saved-names.test.ts)', () => {
    expect([...RESERVED_CONNECTION_SLUGS]).toEqual(['shopify', 'slack', 'code', 'inhouse', 'member', 'index'])
    // The connect screen's copy, read as text: the browser module doesn't typecheck under the server's settings.
    const flow = Object.values(import.meta.glob<string>('../../src/screens/tools/connect/flow.ts', { query: '?raw', import: 'default', eager: true }))[0] ?? ''
    expect(/^export const RESERVED_SLUGS: readonly string\[\] = (\[[^\]\n]*\])$/m.exec(flow)?.[1]).toBe("['shopify', 'slack', 'code', 'inhouse', 'member', 'index']")
  })

  it('the morning check: prompt_ref morning-check and result kind morning_check, in code and in the seeded routine row', async () => {
    expect(Object.keys(SYSTEM_ROUTINE_PROMPTS)).toEqual(['morning-check'])
    expect(Object.keys(SYSTEM_ROUTINE_DESCRIPTIONS)).toEqual(['morning-check'])
    expect(Object.keys(RESULT_HANDLERS)).toEqual(['morning_check'])
    expect(await first(env.DB, stmt("SELECT kind, prompt_ref FROM routines WHERE id = 'routine-morning-check'"))).toEqual({ kind: 'morning_check', prompt_ref: 'morning-check' })
  })

  it('routes 91 to 94 and their access rows', () => {
    expect(webhookRoutes.map(r => [r.method, r.pattern])).toEqual([
      ['POST', '/api/webhooks/shopify/customers-data-request'],
      ['POST', '/api/webhooks/shopify/customers-redact'],
      ['POST', '/api/webhooks/shopify/shop-redact'],
      ['POST', '/api/webhooks/slack/events'],
      ['POST', '/api/webhooks/slack/actions'],
    ])
    expect(routes.filter(r => r.pattern === '/api/ops/privacy-requests/:id/close').map(r => r.method)).toEqual(['POST'])
    expect(accessMatrix.filter(r => r.pattern.startsWith('/api/webhooks/shopify/') || r.pattern === '/api/ops/privacy-requests/:id/close')).toEqual([
      { method: 'POST', pattern: '/api/webhooks/shopify/customers-data-request', class: 'webhook', allow: [] },
      { method: 'POST', pattern: '/api/webhooks/shopify/customers-redact', class: 'webhook', allow: [] },
      { method: 'POST', pattern: '/api/webhooks/shopify/shop-redact', class: 'webhook', allow: [] },
      { method: 'POST', pattern: '/api/ops/privacy-requests/:id/close', class: 'open', allow: [], services: ['release'] },
    ])
  })

  it('the secret SHOPIFY_WEBHOOK_SECRETS is the one SHOPIFY_* name the server reads off its env', () => {
    expect(Object.keys(SOURCES).length).toBeGreaterThan(100)
    const read = new Set(Object.values(SOURCES).flatMap(t => [...code(t).matchAll(/\.(SHOPIFY_[A-Z0-9_]+)\b/g)].map(m => m[1]!)))
    expect([...read].sort()).toEqual(['SHOPIFY_WEBHOOK_SECRETS'])
  })
})
