// WriteGateway: a named WorkerEntrypoint, re-exported from hub/index/index.ts, bound ONLY by
// `app/server/outbox/dispatch.ts` as `HUB_WRITE`. The agent's sandbox never holds this binding, and ReadGateway never
// writes. Every unexpected exception is logged as `internal` without its text and returned as `sent: 'unknown'`.
//
// Stage 2 A0 (live writes on): every build runs a Shopify write when its pack's write app is configured (`shopOf`, i.e.
// `parseShopifyWriteConfig` gives a config; else `not_configured`, `sent: 'no'`, the write SignIn not woken) and a Slack
// post when its Slack connection can post (connectors/slack/outbox.ts checks it before and right before the post). Every
// check below the gateway stays: the write SignIn's config gate, the core's store, scope, paused and connectedAtMs
// re-checks, the idempotency key. The test build reaches the fake upstreams (`example-write.myshopify.com`,
// `FakeSlackWeb`) through `upstreamFor`. An MCP write runs through the connection's own object in every build, which
// checks its pins against the record now (the tool confirmed `write` at its hash, the generation, the policy revision,
// not paused).
import { WorkerEntrypoint } from 'cloudflare:workers'
import type { WriteGateway as WriteApi, WriteRequest, WriteResult } from '../index/contract'
import { hubError } from '../index/errors'
import { CONNECTION_ACCOUNT_ID } from '../index/schemas'
import { log } from '../index/log'
import { safeError } from '../../server/safe-error'
import { flushTestLogs, signInFor, upstreamFor } from '../signin/signin'
import { writeSideFor } from '../packs/writes'
import { postSlackOutboxAction, type SlackOutboxStub } from '../connectors/slack/outbox'
import { slackBot, type SlackBotEnv } from '../connectors/slack/bot'
import type { McpWriteInput } from '../connections/write-call'
import {
  mcpWriteVia, runWriteAction, shopifyWriteVia,
  type ConnectionOpStub, type ShopifyWriteOperationInput, type WriteGatewayDeps, type WriteOperationInput,
} from './gateway'

type HubEnv = Env & { INHOUSE_TEST_BUILD?: string }

export class WriteGateway extends WorkerEntrypoint<Env> implements WriteApi {
  #deps(): WriteGatewayDeps {
    const hubEnv: HubEnv = this.env
    return {
      // The write SignIn of the pack the key belongs to (Stage 1 M7-H1, N79, hub/packs/writes.ts), only when
      // that pack's write app is configured. Unconfigured: refused here, nothing woken or sent.
      shopifyWrite: async (input: ShopifyWriteOperationInput): Promise<WriteResult> => {
        const side = writeSideFor(input.operation)
        if (side.shopOf(hubEnv) === null) return { ok: false, error: hubError('not_configured', 'shopify_write'), sent: 'no' }
        return shopifyWriteVia(side.writeSignIn(hubEnv), input)
      },
      // The Slack connection the action was approved on; refused unless it is one and can post (connectors/slack/outbox.ts).
      // A malformed account id wakes no object.
      slackChannelPost: (input: WriteOperationInput) =>
        CONNECTION_ACCOUNT_ID.test(input.accountId)
          ? postSlackOutboxAction(signInFor(this.env, input.accountId) as unknown as SlackOutboxStub, input, async post =>
            slackBot({ env: this.env as unknown as SlackBotEnv, upstream: await upstreamFor(this.env), nowMs: Date.now }, { do: 'post', ...post }))
          : Promise.resolve({ ok: false, error: hubError('invalid_args', 'accountId'), sent: 'no' }),
      // The connection's own object runs the write (connections/write-call.ts), its pins checked
      // there against the record now.
      mcpToolCall: (input: McpWriteInput) => mcpWriteVia(signInFor(this.env, input.accountId) as unknown as ConnectionOpStub, input),
    }
  }

  async runAction(req: WriteRequest): Promise<WriteResult> {
    try {
      return await runWriteAction(this.#deps(), req)
    } catch (e) {
      // By name, under the action's request id (never the request itself, which holds the write's arguments).
      log('hub_internal', { code: 'internal', outcome: safeError(e), ...(typeof req?.requestId === 'string' ? { requestId: req.requestId } : {}) })
      return { ok: false, error: hubError('internal'), sent: 'unknown' }
    } finally {
      await flushTestLogs(this.env)
    }
  }
}
