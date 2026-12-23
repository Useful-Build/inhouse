// The product's one way to Slack as Inhouse's own bot: the hub's DeliveryGateway, server code only. The token stays in the hub.
import type { DeliveryGateway, HubResult, SlackBotAnswers, SlackBotAsks, SlackBotDo } from '../../hub/index/contract.ts'

export type SlackBot = <K extends SlackBotDo>(what: K, args: SlackBotAsks[K]) => Promise<HubResult<SlackBotAnswers[K]>>

/** `wrangler types` gives the binding as a bare `Service`, so it's typed from the hub's plain contract. A call that throws is Slack not reached. */
export function slackBotOf(env: Pick<Env, 'HUB_DELIVERY'>, requestId: string): SlackBot {
  const hub = env.HUB_DELIVERY as unknown as Pick<DeliveryGateway, 'slackBot'>
  return async (what, args) => {
    try {
      return await hub.slackBot({ kind: 'server', job: 'slack', requestId }, { do: what, ...args } as never)
    } catch (err) {
      console.error({ event: 'slack_bot_failed', requestId, call: what, error: err instanceof Error ? err.name : 'unknown' })
      return { ok: false, error: { code: 'upstream_unavailable', message: 'the connector hub gave no answer' } }
    }
  }
}
