// A routine's last finished run's tool keys and write, from its kept tool calls. Ways it can fail:
//  - a built-in tool or a live connection is left out, or an unknown slug is claimed;
//  - a Slack post is missed (a `notification_send` that asked for a post, or the Slack action tool), or a bell-only
//    notice is taken for one;
//  - a tool write is lost or called a Slack post.
import { describe, expect, test } from 'vitest'
import { packOfConnector } from '../../shared/packs/installed.ts'
import { NOTIFICATION_SEND_TOOL } from '../../shared/protocol/writes.ts'
import { STORE_READS, runCallSummary } from './run-tools.ts'

const SLUGS = new Set(['desk'])

describe('runCallSummary', () => {
  test('every read the Shopify pack offers counts as a store read', () => {
    expect([...STORE_READS].toSorted()).toEqual(packOfConnector('shopify')!.reads.map(read => `mcp__apps__${read.key}`).toSorted())
  })

  test("the store's unprefixed reads are Shopify, and a catalog tool connected by address keeps its connection key", () => {
    expect(runCallSummary(['mcp__apps__orders_search', 'mcp__apps__inventory_levels_get', 'mcp__apps__stripe_charges_list', 'mcp__apps__refunds_search'], new Set(['stripe']), false))
      .toEqual({ tools: ['shopify', 'mcp:stripe'] })
  })

  test('names built-in tools, live connections and Slack, once each, in call order', () => {
    expect(runCallSummary([
      'mcp__apps__shopify_orders_search',
      'mcp__apps__desk_search',
      'mcp__apps__stripe_charges_list',
      'mcp__apps__shopify_products_search',
      'mcp__apps__unknown_thing',
      'mcp__inhouse__memory_search',
    ], SLUGS, false)).toEqual({ tools: ['shopify', 'mcp:desk', 'stripe'] })
  })

  test('a Slack post says Posts to Slack, whether by notification_send with a post action or the Slack action tool', () => {
    expect(runCallSummary([NOTIFICATION_SEND_TOOL, 'mcp__apps__shopify_orders_search'], SLUGS, true)).toEqual({ tools: ['slack', 'shopify'], write: 'slack' })
    expect(runCallSummary(['mcp__actions__slack_channel_post'], SLUGS, false)).toEqual({ tools: ['slack'], write: 'slack' })
    expect(runCallSummary([NOTIFICATION_SEND_TOOL, 'mcp__apps__shopify_orders_search'], SLUGS, false)).toEqual({ tools: ['shopify'] })
  })

  test('another tool write says tools; an apps read alone writes nothing', () => {
    expect(runCallSummary(['mcp__apps__shopify_orders_search', 'mcp__actions__shopify_order_tag_add'], SLUGS, false)).toEqual({ tools: ['shopify'], write: 'tools' })
    expect(runCallSummary(['mcp__actions__desk_ticket_close'], SLUGS, false)).toEqual({ tools: ['mcp:desk'], write: 'tools' })
    expect(runCallSummary(['mcp__apps__desk_search'], SLUGS, false)).toEqual({ tools: ['mcp:desk'] })
    expect(runCallSummary([], SLUGS, false)).toEqual({ tools: [] })
  })
})
