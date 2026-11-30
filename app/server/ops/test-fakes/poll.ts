// The `proactivePoll` op (Stage 1 M5-P1b, N60): one poll of a check given in the body, run by the server's own `runPoll`
// (server/proactive/poll.ts) against the hub's ReadGateway over the real service binding, so a spec proves the whole poll
// on the test build before E1 schedules any. Body `{ op: 'proactivePoll', checkId, script, scriptHash?, tools, rule,
// entity, dueMs, slackChannels? }`: `scriptHash` defaults to the script's own (send another to prove a changed script is
// refused before the hub). Answers the outcome and `hubAsked`, the number of calls that reached the hub. The test shop
// override (the `testShop` op) goes on each call as the egress wires it. Nothing is stored. Test build only (./registry.ts).
import { z } from 'zod'
import { ScriptHashSchema, WatchCheckIdSchema, WatchRuleSchema, WatchToolSchema, WATCH_LIMITS } from '../../../shared/contract/watchlist.ts'
import type { ReadGatewayLike } from '../../egress/hub.ts'
import { runPoll, type PollHub } from '../../proactive/poll.ts'
import { withTestShop } from '@test-shop'
import { defineFakesOp, ok } from './registry.ts'

const Schema = z.strictObject({
  op: z.literal('proactivePoll'),
  checkId: WatchCheckIdSchema,
  script: z.string().min(1).max(WATCH_LIMITS.scriptMax),
  scriptHash: ScriptHashSchema.optional(),
  tools: z.array(WatchToolSchema).max(WATCH_LIMITS.toolsMax),
  rule: WatchRuleSchema,
  entity: z.string().min(1).max(64),
  dueMs: z.number().int().min(0),
  slackChannels: z.array(z.string().max(30)).max(60).optional(),
})

const hex = async (s: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map(b => b.toString(16).padStart(2, '0')).join('')

export const proactivePollOp = defineFakesOp({
  name: 'proactivePoll',
  schema: Schema,
  async run(op, env) {
    const inner = withTestShop(env.HUB as ReadGatewayLike, env.DB, env) as ReadGatewayLike
    let hubAsked = 0
    const hub: PollHub = {
      callTool: async (scope, name, args, options) => {
        hubAsked++
        return inner.callTool(scope, name, args, options) as never
      },
    }
    const check = { id: op.checkId, script: op.script, scriptHash: op.scriptHash ?? await hex(op.script), tools: op.tools, rule: op.rule, entity: op.entity }
    const outcome = await runPoll({ hub, slackChannels: op.slackChannels ?? [] }, check, { dueMs: op.dueMs })
    return ok({ outcome, hubAsked })
  },
})
