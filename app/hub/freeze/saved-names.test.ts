// Stage 1 M7-0b (N76): the saved and deployed names the hub holds, pinned where each is defined. A rename orphans a
// SignIn object's storage, a Durable Object's data or a deployed secret, and M7 renames nothing (the M7 plan, section
// 1): a change here is Lane 4 on its own. The product Worker's own names are pinned in server/freeze/; the main
// module's export names (the DO class among them) in main-exports.workers.test.ts. Expected values are literals here.
/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest'
import { connectors } from '../connectors/index'
import { SLACK_ACCOUNT } from '../connectors/slack/post'
import { RESERVED_CONNECTION_SLUGS } from '../index/schemas'
import { testUpstreams } from '../testing/index'

const text = (files: Record<string, string>, f: string): string => {
  const t = files[f]
  if (t === undefined) throw new Error(`no file ${f}`)
  return t
}
const CONFIGS = import.meta.glob<string>(['../../wrangler.hub.jsonc', '../../wrangler.hub.test.jsonc'], { query: '?raw', import: 'default', eager: true })
const DEPLOYABLE = text(CONFIGS, '../../wrangler.hub.jsonc')
const TEST = text(CONFIGS, '../../wrangler.hub.test.jsonc')

/** The hub's deployable sources (no tests, no test seam), read as text, comments stripped. */
const SOURCES = import.meta.glob<string>(['../**/*.ts', '!../**/*.test.ts', '!../**/*.d.ts', '!../**/testing/**', '!../node_modules/**'], { query: '?raw', import: 'default', eager: true })
const code = (t: string): string => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')

describe('saved names (N76), hub side', () => {
  it('connector id shopify on account shopify:store (its tools and code mode), and Slack on slack:workspace', () => {
    expect(connectors.map(c => [c.id, c.accountId])).toEqual([['shopify', 'shopify:store'], ['shopify', 'shopify:store'], ['slack', 'slack:workspace']])
    expect(SLACK_ACCOUNT).toBe('slack:workspace')
  })

  it('the slugs no connection may take (the hub copy; the product\'s two in server/freeze/saved-names.test.ts)', () => {
    expect([...RESERVED_CONNECTION_SLUGS]).toEqual(['shopify', 'slack', 'code', 'inhouse', 'member', 'index'])
  })

  it('the DO class ShopifyWriteSignIn, its migration tag v2 and its binding SHOPIFY_WRITE_SIGNIN, in both hub configs', () => {
    for (const config of [DEPLOYABLE, TEST]) {
      expect(config).toContain('{ "name": "SHOPIFY_WRITE_SIGNIN", "class_name": "ShopifyWriteSignIn" }')
      expect(config).toContain('{ "tag": "v2", "new_sqlite_classes": ["ShopifyWriteSignIn"] }')
    }
  })

  it('the SHOPIFY_* env, secret and binding names the hub reads off its env', () => {
    expect(Object.keys(SOURCES).length).toBeGreaterThan(100)
    const read = new Set(Object.values(SOURCES).flatMap(t => [...code(t).matchAll(/[eE]nv\.(SHOPIFY_[A-Z0-9_]+)\b/g)].map(m => m[1]!)))
    expect([...read].sort()).toEqual([
      'SHOPIFY_CLIENT_ID', 'SHOPIFY_CLIENT_SECRET', 'SHOPIFY_SHOP',
      'SHOPIFY_WRITE_CLIENT_ID', 'SHOPIFY_WRITE_CLIENT_SECRET', 'SHOPIFY_WRITE_SHOP', 'SHOPIFY_WRITE_SIGNIN',
    ])
  })

  it('the fake hosts example-fixture.myshopify.com and example-write.myshopify.com, and the test config that names them', () => {
    expect([...testUpstreams.keys()]).toEqual(expect.arrayContaining(['example-fixture.myshopify.com', 'example-write.myshopify.com']))
    expect(TEST).toMatch(/"SHOPIFY_SHOP": "example-fixture",/)
    expect(TEST).toMatch(/"SHOPIFY_WRITE_SHOP": "example-write",/)
  })
})
