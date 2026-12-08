// The poster: the one way any hub code posts to Slack, the outbox included. A thin wrapper over the Slack connection's
// SignIn `slackPost`, so every caller gets the id check, the channel re-check at Slack, the bounds with the one escape
// and the fixed parameters by construction. The request is rebuilt from its four keys, so nothing else a caller puts on
// it reaches the SignIn.
import type { HubResult } from '../../index/contract'
import type { SlackPostExpect, SlackPostRequest } from './contract'

/** The Slack connection's SignIn stub method the poster calls (`signInFor(env, accountId)`). */
export type SlackPostStub = {
  slackPost(accountId: string, req: SlackPostRequest, expect?: SlackPostExpect): Promise<HubResult<{ ts: string }>>
}

/** `expect` (the outbox only): the connection the post was approved against; delivery leaves it out. */
export function postToSlack(signIn: SlackPostStub, accountId: string, req: SlackPostRequest, expect?: SlackPostExpect): Promise<HubResult<{ ts: string }>> {
  const clean: SlackPostRequest = { channelId: req.channelId, title: req.title, text: req.text }
  if (req.link !== undefined) clean.link = req.link
  if (expect === undefined) return signIn.slackPost(accountId, clean)
  return signIn.slackPost(accountId, clean, { connectedAtMs: expect.connectedAtMs })
}
