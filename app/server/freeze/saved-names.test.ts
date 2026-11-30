// Stage 1 M7-0b (N76): the saved and deployed names the product Worker holds, pinned where each is defined or written.
// A rename orphans saved rows (D1, settings, routines, notices) or breaks a deployed binding, and M7 renames nothing
// (the M7 plan, section 1): a change here is Lane 4 on its own. The hub's own names are pinned in hub/freeze/.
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

/** The server's own sources (no tests), read as text: what reads a deployed secret by name. Comments are stripped. */
const SOURCES = import.meta.glob<string>(['../**/*.ts', '!../**/*.test.ts', '!../**/*.d.ts'], { query: '?raw', import: 'default', eager: true })
const code = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')

describe('saved names (N76), product Worker side', () => {
  it('account ids', () => {
    expect(ACCOUNT_IDS).toEqual({ shopify: 'shopify:store', slack: 'slack:workspace' })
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
      'mcp.tool.call': ['mcp.tool.call', 'mcp.tool.call'], // never called by this name (N46): each connected write is listed under its own
    })
  })

  it('D1: the table privacy_requests and the columns connector_accounts.shop and .currency (the migrations applied)', async () => {
    expect(await first(env.DB, stmt("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'privacy_requests'"))).toEqual({ name: 'privacy_requests' })
    const columns = (await all<{ name: string }>(env.DB, stmt("SELECT name FROM pragma_table_info('connector_accounts')"))).map(c => c.name)
    expect(columns).toContain('shop')
    expect(columns).toContain('currency')
  })

  it('the privacy store writes privacy_requests, and its notice carries the source shopify-privacy', async () => {
    const stores = openStores(env)
    const { id } = await stores.privacyRequests.record(
      { webhookId: 'freeze-webhook-1', bodySha256: '0'.repeat(64), topic: 'shop/redact', parsed: null },
      { nowMs: 1_800_000_000_000, requestId: 'req-freeze' },
    )
    expect(await first(env.DB, stmt('SELECT topic FROM privacy_requests WHERE id = ?', id))).toEqual({ topic: 'shop/redact' })
    expect(await first(env.DB, stmt('SELECT template, source FROM notices WHERE id = ?', `privacy-${id}`))).toEqual({ template: 'privacy_shop_redact', source: 'shopify-privacy' })
    for (const t of ['privacy_data_request', 'privacy_customer_redact', 'privacy_shop_redact']) expect(NOTICE_TEMPLATES[t]?.source, t).toBe('shopify-privacy')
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
