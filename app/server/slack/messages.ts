// The words Inhouse says in Slack, as Slack blocks. Fixed texts of ours only: nothing a person or a tool wrote goes in one
// without `plain`, which keeps Slack from reading it as a mention, a link or formatting.
import { SLACK_PAGE } from './link-page.ts'

/** `text` is what a notification shows; `blocks` are what the thread shows. */
export interface SlackMessage { text: string; blocks: unknown[] }

const section = (text: string) => ({ type: 'section', text: { type: 'plain_text', text } })
const linkButton = (text: string, url: string) => ({ type: 'actions', elements: [{ type: 'button', text: { type: 'plain_text', text }, url, action_id: 'open' }] })
const says = (text: string, ...more: unknown[]): SlackMessage => ({ text, blocks: [section(text), ...more] })

export const linkText = (origin: string) => says('Link your Slack account first, so Inhouse knows it’s you. Then ask again.', linkButton('Link Slack', origin + SLACK_PAGE))
export const guestText = () => says('Inhouse only answers full members of this workspace.')
export const sharedText = () => says('Inhouse doesn’t work in channels shared with another company.')
export const notHereText = (origin: string) => says('Inhouse isn’t on in this channel. An Admin can add it, or you can message Inhouse directly.', linkButton('Open Slack settings', origin + SLACK_PAGE))
