// WriteGateway (Stage 1 M2-C, N13): a named WorkerEntrypoint, re-exported from hub/index/index.ts, bound ONLY by
// `app/server/outbox/dispatch.ts` as `HUB_WRITE`. The agent's sandbox never holds this binding, and ReadGateway never
// writes. Every unexpected exception is logged as `internal` without its text and returned as `sent: 'unknown'`.
//
// Stage 1: writes run only in the test build against the fake upstreams (`example-write.myshopify.com`, `FakeSlackWeb`).
// In the deployable build (`__INHOUSE_HUB_TEST__ === false`), every valid write request answers `not_configured` with
// `sent: 'no'` and never touches a live upstream. Stage 1 M4-W2 (N46): an MCP write likewise, and behind its own switch
// (`MCP_WRITES_ON`, false; gateway.ts refuses it before anything else when off).
import { WorkerEntrypoint } from 'cloudflare:workers'
import type { WriteGateway as WriteApi, WriteRequest, WriteResult } from '../index/contract'
import { hubError } from '../index/errors'
import { log } from '../index/log'
import { flushTestLogs, signInFor } from '../signin/signin'
import { writeSideFor } from '../packs/writes'
import { postSlackOutboxAction, type SlackOutboxStub } from '../connectors/slack/outbox'
import { SLACK_ACCOUNT } from '../connectors/slack/post'
import { MCP_WRITES_ON, mcpWriteVia, runWriteAction, shopifyWriteVia, type ConnectionOpStub, type WriteGatewayDeps } from './gateway'

type HubEnv = Env & { INHOUSE_TEST_BUILD?: string }

export class WriteGateway extends WorkerEntrypoint<Env> implements WriteApi {
  #deps(): WriteGatewayDeps {
    const hubEnv: HubEnv = this.env
    if (__INHOUSE_HUB_TEST__ && hubEnv.INHOUSE_TEST_BUILD === '1') {
      return {
        // Stage 1 M7-H1 (N79): the write SignIn of the pack the key belongs to (hub/packs/writes.ts).
        shopifyWrite: async input => shopifyWriteVia(writeSideFor(input.operation).writeSignIn(hubEnv), input),
        slackChannelPost: input =>
          postSlackOutboxAction(signInFor(this.env, SLACK_ACCOUNT) as unknown as SlackOutboxStub, input),
        // Stage 1 M4-W2 (N46): the connection's own object runs the write (connections/write-call.ts). The test build
        // turns MCP writes on for its own specs; every other build keeps `MCP_WRITES_ON`.
        mcpToolCall: input => mcpWriteVia(signInFor(this.env, input.accountId) as unknown as ConnectionOpStub, input),
        mcpWritesOn: true,
      }
    }
    return {
      shopifyWrite: async () => ({ ok: false, error: hubError('not_configured', 'shopify_write'), sent: 'no' }),
      slackChannelPost: async () => ({ ok: false, error: hubError('not_configured', 'slack_write'), sent: 'no' }),
      mcpToolCall: async () => ({ ok: false, error: hubError('not_configured', 'mcp_write'), sent: 'no' }),
      mcpWritesOn: MCP_WRITES_ON,
    }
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
