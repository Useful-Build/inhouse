// What a routine's last finished run called, from its kept `tool_calls` and the live connections: the tool keys the
// row shows logos for, and whether the run posted to Slack or changed another tool. Pure, so the mapping has one oracle.
import { stepOf } from '../../shared/step-label.ts'
import { ACTIONS_TOOL_PREFIX, NOTIFICATION_SEND_TOOL } from '../../shared/protocol/writes.ts'
import { CHECK_TOOLS } from '../../shared/contract/today-kinds.ts'
import { CHECK_SOURCES } from '../today/view.ts'

const HUB_CALL = /^mcp__(?:apps|actions)__([a-z][a-z0-9]*)_/
const SLACK_POST_TOOL = `${ACTIONS_TOOL_PREFIX}slack_channel_post`
const BUILTIN = new Set<string>(CHECK_TOOLS)
/** The store's reads no check source is made of: a task asks them, the store check never does. */
const TASK_READS = ['product_get', 'collections_search', 'collection_get', 'discounts_search', 'customer_lookup', 'disputes_search', 'analytics_query']
/** The store's reads carry no connector prefix on the `apps` server (`orders_search`). */
export const STORE_READS: ReadonlySet<string> = new Set([...CHECK_SOURCES.flatMap(s => s.reads), ...TASK_READS].map(r => `mcp__apps__${r}`))

export interface RunCallSummary { tools: string[]; write?: 'slack' | 'tools' }

/**
 * `calls`: the run's allowed `PreToolUse` tool names, in call order. `slugs`: the live connections' slugs (`desk` is
 * `mcp:desk`). `slackPost`: its chat holds a routine Slack post action (a `notification_send` to a listed channel asked
 * for one). A built-in connector keeps its own key; a connection call its `mcp:<slug>`; Slack is `slack`.
 */
export function runCallSummary(calls: readonly string[], slugs: ReadonlySet<string>, slackPost: boolean): RunCallSummary {
  const tools: string[] = []
  const add = (key: string) => { if (!tools.includes(key)) tools.push(key) }
  let write: 'slack' | 'tools' | undefined
  for (const call of calls) {
    if (call === NOTIFICATION_SEND_TOOL) {
      if (!slackPost) continue
      add('slack')
      write = 'slack'
      continue
    }
    if (!call.startsWith('mcp__apps__') && !call.startsWith(`${ACTIONS_TOOL_PREFIX}`)) continue
    // A connection's slug wins over a check tool's key: a catalog tool connected by address is `mcp:stripe` on Tools.
    const head = HUB_CALL.exec(call)?.[1]
    const app = stepOf(call).app
    if (head !== undefined && slugs.has(head)) add(`mcp:${head}`)
    else if (STORE_READS.has(call)) add('shopify')
    else if (app !== undefined) add(app)
    else if (head !== undefined && BUILTIN.has(head)) add(head)
    if (call.startsWith(ACTIONS_TOOL_PREFIX)) {
      if (call === SLACK_POST_TOOL) write = 'slack'
      else if (write !== 'slack') write = 'tools'
    }
  }
  return { tools, ...(write === undefined ? {} : { write }) }
}
