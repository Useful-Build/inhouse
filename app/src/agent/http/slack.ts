// Inhouse in Slack over HTTP (routes 182 to 187), for Tools > Slack. No zod here (the entry's size budget, schemas.ts): the
// transport parses each answer with the lazily loaded schemas.
import type { PutSlackTeammate, SlackTeammate, TeammateChannelChoices } from '../../../shared/contract/slack'
import { AgentError } from '../types'
import { MESSAGE } from './transport'
import type { Transport } from './transport'

const PATH = '/api/slack'

/** Route 182. */
export const readSlack = (http: Transport): Promise<SlackTeammate> => http.call({ method: 'GET', path: PATH, schema: 'slackTeammate' })

/** Route 184: one page; `cursor` is the last page's `nextCursor`. */
export const readSlackChannels = (http: Transport, cursor?: string): Promise<TeammateChannelChoices> =>
  http.call({ method: 'GET', path: cursor === undefined ? `${PATH}/channels` : `${PATH}/channels?cursor=${encodeURIComponent(cursor)}`, schema: 'slackChannels' })

/**
 * Route 183. A body the shared schema refuses is `invalid` and never sent. A stale save's `current` is passed on only when it
 * parses as the settings; else it's left out and the page reads them again.
 */
export async function putSlack(http: Transport, input: PutSlackTeammate): Promise<SlackTeammate> {
  const k = await http.contract()
  const body = k.BODIES.slackTeammate.safeParse(input)
  if (!body.success) throw new AgentError('invalid', MESSAGE.invalid)
  try {
    return await http.call({ method: 'PUT', path: PATH, schema: 'slackTeammate', json: body.data })
  } catch (e) {
    if (!(e instanceof AgentError) || e.code !== 'conflict' || e.reason || !e.current) throw e
    const current = k.ANSWERS.slackTeammate.safeParse(e.current)
    throw new AgentError('conflict', e.message, current.success ? { current: current.data } : {})
  }
}

/** Route 185: the address of Slack's sign-in page. */
export const startSlackLink = async (http: Transport): Promise<string> =>
  (await http.call({ method: 'POST', path: `${PATH}/link`, schema: 'slackLinkStart', json: {} })).url

/** Route 187. */
export const removeSlackLink = (http: Transport): Promise<SlackTeammate> => http.call({ method: 'DELETE', path: `${PATH}/link`, schema: 'slackTeammate' })
