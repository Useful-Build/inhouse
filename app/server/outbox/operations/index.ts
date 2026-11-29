// The operation table (N9): the one catalogue of writes. Typed as `OperationTable`, so it and the hub's
// `WRITE_OPERATIONS` can't drift: a key missing here, or an entry under another key, fails the typecheck.
import { shopifyDraftOrderCreate } from './shopify-draft-order-create.ts'
import { shopifyInventoryReduce } from './shopify-inventory-reduce.ts'
import { shopifyInventoryRestock } from './shopify-inventory-restock.ts'
import { shopifyOrderTagAdd } from './shopify-order-tag-add.ts'
import { shopifyOrderTagRemove } from './shopify-order-tag-remove.ts'
import { shopifyRefundCreate } from './shopify-refund-create.ts'
import { slackChannelPost } from './slack-channel-post.ts'
import { mcpToolCall } from './mcp-tool-call.ts'
import type { GrantDefaults, OperationEntry, OperationTable, WriteOperationKey } from './types.ts'

export const OPERATIONS: OperationTable = {
  'shopify.order.tag_add': shopifyOrderTagAdd,
  'slack.channel.post': slackChannelPost,
  'shopify.order.tag_remove': shopifyOrderTagRemove, // M3-S1
  'shopify.draft_order.create': shopifyDraftOrderCreate, // M3-S1
  'shopify.inventory.restock': shopifyInventoryRestock, // M3-S2
  'shopify.inventory.reduce': shopifyInventoryReduce, // M3-S2
  'shopify.refund.create': shopifyRefundCreate, // M3-S2
  'mcp.tool.call': mcpToolCall, // M4-W2 (N46): a connected tool's write, listed per tool, never under its own name
}

export const OPERATION_KEYS = Object.keys(OPERATIONS) as WriteOperationKey[]

/** The entry for a key that may come from outside (a stored row, a cast): null when it names no operation. */
export function operationEntry(key: string): OperationEntry | null {
  return Object.hasOwn(OPERATIONS, key) ? OPERATIONS[key as WriteOperationKey] : null
}

/**
 * Stage 1 M3-A: a grant's default limits. Only an operation with no effect flag has them; any caller asking for another's
 * is a bug (an exact-only operation never gets "Always allow"), so it fails loud.
 */
export function grantDefaults(key: WriteOperationKey): GrantDefaults {
  const grant = OPERATIONS[key].defaults.grant
  if (!grant) throw new Error(`${key}: no grant defaults (every call is an exact approval)`)
  return grant
}

/**
 * The compiled operation the agent's tool name names (`shopify_order_tag_add`), or null. Never `mcp.tool.call`
 * (Stage 1 M4-W2, N46): a connected tool's write is found by its own listed name (egress/actions.ts), so no call can
 * name that operation, or its connection and tool, itself.
 */
export function operationForTool(tool: string): WriteOperationKey | null {
  return OPERATION_KEYS.find(k => OPERATIONS[k].connector !== 'mcp' && OPERATIONS[k].tool === tool) ?? null
}
