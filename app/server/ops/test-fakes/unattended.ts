// The `hubUnattended` op (Stage 1 M5-P1a, N64): a background run's hub reads without a container, so a spec can prove what
// the hub lists and runs for an unattended call on the test build. Body `{ op: 'hubUnattended', method, name?, args?, ... }`:
// - default (`via: 'egress'`): the egress `/hub/` route's own handler (handleHub) with a synthetic run grant marked
//   unattended, its restricted context being `slackChannels` and `tools` as given; `slackChannels: null` wires no context
//   reader (the route must refuse before the hub). Answers the hub's HubResult as it came over the binding (`hubAsked`
//   true), or the route's own refusal (`hubAsked` false), plus `options`, every options object the route sent the hub.
// - `via: 'hub'`: the hub's ReadGateway directly, with `options` exactly as given (a missing or malformed context, a
//   context beside `testShopHost`), so a spec reaches the hub's own refusals. Answers the HubResult.
// The test shop override (the `testShop` op) goes on each call as the egress wires it. CLOSE TO AUTH, as the built-in
// `hub` op: a run-kind scope no run token stands behind. Test build only (./registry.ts).
import { z } from 'zod'
import type { CallerScope, CallToolOptions, UnattendedOptions } from '../../../hub/index/contract.ts'
import type { RunGrant } from '../../do/brand-agent/tokens.ts'
import { handleHub, type ReadGatewayLike } from '../../egress/hub.ts'
import { withTestShop } from '@test-shop'
import { defineFakesOp, ok, refuse } from './registry.ts'

const Schema = z.strictObject({
  op: z.literal('hubUnattended'),
  method: z.enum(['listTools', 'callTool']),
  name: z.string().min(1).max(200).optional(),
  args: z.record(z.string(), z.unknown()).optional(),
  via: z.enum(['egress', 'hub']).optional(),
  slackChannels: z.array(z.string().max(30)).max(60).nullable().optional(),
  tools: z.array(z.string().min(1).max(200)).max(120).optional(),
  options: z.record(z.string(), z.unknown()).optional(),
})

const tail = () => crypto.randomUUID().replaceAll('-', '').slice(0, 22)

export const hubUnattendedOp = defineFakesOp({
  name: 'hubUnattended',
  schema: Schema,
  async run(op, env) {
    if (op.method === 'callTool' && op.name === undefined) return refuse(400, 'invalid', 'callTool needs name')
    const hub = withTestShop(env.HUB as ReadGatewayLike, env.DB, env) as ReadGatewayLike
    const scope: CallerScope = { kind: 'run', runId: `r_${tail()}`, principalId: 'm_test_fakes', requestId: `test-fakes-${tail()}` }
    if (op.via === 'hub') {
      const options = op.options as CallToolOptions | undefined
      const result = op.method === 'listTools'
        ? await (options === undefined ? hub.listTools(scope) : hub.listTools(scope, options))
        : await (options === undefined ? hub.callTool(scope, op.name!, op.args ?? {}) : hub.callTool(scope, op.name!, op.args ?? {}, options))
      return ok(result)
    }
    const sent: unknown[] = []
    let result: unknown = null
    let hubAsked = false
    const recorder: ReadGatewayLike = {
      listTools: async (s, options) => {
        sent.push(options ?? null)
        return (result = await (options === undefined ? hub.listTools(s) : hub.listTools(s, options))) as never
      },
      callTool: async (s, name, args, options) => {
        sent.push(options ?? null)
        hubAsked = true
        return (result = await (options === undefined ? hub.callTool(s, name, args) : hub.callTool(s, name, args, options))) as never
      },
    }
    const grant: RunGrant = {
      turnId: `t_fakes_${tail()}`, runId: scope.kind === 'run' ? scope.runId : `r_${tail()}`, chatId: `c_fakes_${tail()}`, memberId: 'm_test_fakes', sessionId: `s_fakes_${tail()}`,
      model: 'test-fakes', sideModel: 'test-fakes', unattended: true, expiresAtMs: Date.now() + 60_000,
    }
    const context: UnattendedOptions | null = op.slackChannels === null ? null : { slackChannels: op.slackChannels ?? [], ...(op.tools ? { tools: op.tools } : {}) }
    let code: string | null = null
    const message = op.method === 'listTools'
      ? { jsonrpc: '2.0', id: 1, method: 'tools/list' }
      : { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: op.name, arguments: op.args ?? {} } }
    const res = await handleHub(
      new Request('https://egress.invalid/hub/', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(message) }),
      grant,
      {
        hub: recorder, now: () => Date.now(), requestId: () => `test-fakes-${tail()}`,
        log: entry => {
          code = typeof entry.code === 'string' ? entry.code : null
          console.log(entry)
        },
        ...(context ? { unattended: async () => context } : {}),
      },
    )
    const answered = JSON.parse(await res.text()) as { result?: { content?: { text?: string }[] } }
    const text = answered.result?.content?.[0]?.text ?? ''
    return ok({ code, hubAsked, sent, result, text })
  },
})
