// WriteGateway (Stage 1 M2-C, N13): a named WorkerEntrypoint, re-exported from hub/index/index.ts, bound ONLY by
// `app/server/outbox/dispatch.ts` as `HUB_WRITE`. The agent's sandbox never holds this binding, and ReadGateway never
// writes. Every unexpected exception is logged as `internal` without its text and returned as `sent: 'unknown'`.
//
// Stage 2 A0 (live writes on): every build runs a Shopify write when its pack's write app is configured (`shopOf`, i.e.
// `parseShopifyWriteConfig` gives a config; else `not_configured`, `sent: 'no'`, the write SignIn not woken) and a Slack
// post when the Slack account is active (connectors/slack/outbox.ts checks it before and right before the post). Every
// check below the gateway stays: the write SignIn's config gate, the core's store, scope, paused and connectedAtMs
// re-checks, the idempotency key. The test build reaches the fake upstreams (`example-write.myshopify.com`,
// `FakeSlackWeb`) through `upstreamFor`. Stage 2 A6: an MCP write runs through the connection's own object in every
// build, behind the hub's half of its master switch (connections/mcp-writes.ts `hubMcpWritesOn`: the `MCP_WRITES`
// variable, on only when exactly "on"); gateway.ts refuses it before anything else when off. The test build turns it on
// for its own specs.
import { WorkerEntrypoint } from 'cloudflare:workers'
import type { WriteGateway as WriteApi, WriteRequest, WriteResult } from '../index/contract'
import { hubError } from '../index/errors'
import { log } from '../index/log'
import { flushTestLogs, signInFor } from '../signin/signin'
import { writeSideFor } from '../packs/writes'
import { postSlackOutboxAction, type SlackOutboxStub } from '../connectors/slack/outbox'
import { SLACK_ACCOUNT } from '../connectors/slack/post'
import { hubMcpWritesOn } from '../connections/mcp-writes'
import type { McpWriteInput } from '../connections/write-call'
import {
  mcpWriteVia, runWriteAction, shopifyWriteVia,
  type ConnectionOpStub, type ShopifyWriteOperationInput, type WriteGatewayDeps, type WriteOperationInput,
} from './gateway'

type HubEnv = Env & { INHOUSE_TEST_BUILD?: string; MCP_WRITES?: string }

export class WriteGateway extends WorkerEntrypoint<Env> implements WriteApi {
  #deps(): WriteGatewayDeps {
    const hubEnv: HubEnv = this.env
    const live = {
      // Stage 2 A0: the write SignIn of the pack the key belongs to (Stage 1 M7-H1, N79, hub/packs/writes.ts), only when
      // that pack's write app is configured. Unconfigured: refused here, nothing woken or sent.
      shopifyWrite: async (input: ShopifyWriteOperationInput): Promise<WriteResult> => {
        const side = writeSideFor(input.operation)
        if (side.shopOf(hubEnv) === null) return { ok: false, error: hubError('not_configured', 'shopify_write'), sent: 'no' }
        return shopifyWriteVia(side.writeSignIn(hubEnv), input)
      },
      // Stage 2 A0: refused `not_configured` unless the Slack account is active (connectors/slack/outbox.ts).
      slackChannelPost: (input: WriteOperationInput) =>
        postSlackOutboxAction(signInFor(this.env, SLACK_ACCOUNT) as unknown as SlackOutboxStub, input),
      // Stage 1 M4-W2 (N46): the connection's own object runs the write (connections/write-call.ts), its pins checked
      // there against the record now. Reached only while `mcpWritesOn` below is true.
      mcpToolCall: (input: McpWriteInput) => mcpWriteVia(signInFor(this.env, input.accountId) as unknown as ConnectionOpStub, input),
    }
    if (__INHOUSE_HUB_TEST__ && hubEnv.INHOUSE_TEST_BUILD === '1') {
      // The test build turns MCP writes on for its own specs (compiled in AND switched on).
      return { ...live, mcpWritesOn: true }
    }
    // Stage 2 A6: every other build reads the hub's half of the master switch from its own variable, at each call.
    return { ...live, mcpWritesOn: hubMcpWritesOn(hubEnv) }
  }

  async runAction(req: WriteRequest): Promise<WriteResult> {
    try {
      return await runWriteAction(this.#deps(), req)
    } catch {
      log('hub_internal', { code: 'internal' })
      return { ok: false, error: hubError('internal'), sent: 'unknown' }
    } finally {
      await flushTestLogs(this.env)
    }
  }
}
