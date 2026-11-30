// The `testShop` op (Stage 1 M5-F): `{ op: 'testShop', host: string | null }` points the hub's Shopify reads at another shop
// of the hub's test seam (the proactive fixture store, `proactive-fixture.myshopify.com`), or back at the hub's own with
// `null`. It writes (or deletes) the test shop override row (`@test-shop`'s owner and key), which the egress and the
// `hub` op here pass on each read call as `testShopHost` in the test build; the hub's own config is never touched. The hook's
// `reset` removes it. An evals door writes the same row on the eval build; this op runs on the test build only.
import { z } from 'zod'
import { SHOP_HOST, TEST_SHOP_KEY, TEST_SHOP_OWNER } from '@test-shop'
import { defineFakesOp, ok } from './registry.ts'

const ShopSchema = z.strictObject({ op: z.literal('testShop'), host: z.string().regex(SHOP_HOST).nullable() })

export const testShopOp = defineFakesOp({
  name: 'testShop',
  schema: ShopSchema,
  async run(op, env) {
    if (op.host === null) {
      await env.DB.prepare('DELETE FROM settings WHERE owner = ? AND key = ?').bind(TEST_SHOP_OWNER, TEST_SHOP_KEY).run()
    } else {
      await env.DB.prepare(
        `INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES (?, ?, ?, 1, ?, ?, ?)
         ON CONFLICT (owner, key) DO UPDATE SET value_json = excluded.value_json, rev = rev + 1, updated_at_ms = excluded.updated_at_ms`,
      ).bind(TEST_SHOP_OWNER, TEST_SHOP_KEY, JSON.stringify(op.host), Date.now(), TEST_SHOP_OWNER, 'test-shop').run()
    }
    return ok({ host: op.host })
  },
  async reset(env) {
    await env.DB.prepare('DELETE FROM settings WHERE owner = ? AND key = ?').bind(TEST_SHOP_OWNER, TEST_SHOP_KEY).run()
  },
})
