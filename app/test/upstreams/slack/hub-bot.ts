// The hub's own bot code over the fake Slack, for the server's tests: what the product gets through HUB_DELIVERY. It lives
// here because a server file may name hub code only as types.
import { slackBot } from '../../../hub/connectors/slack/bot.ts'
import { BOT_CLIENT_ID, BOT_CLIENT_SECRET, BOT_TEAM, BOT_TOKEN } from './bot.ts'
import type { FakeSlackBot } from './bot.ts'

export const hubDelivery = (slack: FakeSlackBot, origin: string): Service => {
  const env = { SLACK_CLIENT_ID: BOT_CLIENT_ID, SLACK_TEAM_ID: BOT_TEAM, SLACK_CLIENT_SECRET: BOT_CLIENT_SECRET, SLACK_BOT_TOKEN: BOT_TOKEN, APP_ORIGIN: origin }
  return { slackBot: (_scope: unknown, call: never) => slackBot({ env, upstream: slack.fetch, nowMs: () => Date.now() }, call) } as unknown as Service
}
