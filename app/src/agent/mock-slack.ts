// The demo's Inhouse in Slack (Tools > Slack), loaded by the demo agent on first use. One per `MockAgent`, in memory only: a
// reload or Reset demo starts again on, with #ops picked and the person linked. Refusals reject with an AgentError and no
// notice, as the product's do: the page says why itself.
import { NOTIFY_REASON as REASON, SLACK_NOT_SET_UP } from '../../shared/contract/error-codes'
import type { Instant, PutSlackTeammate, SlackTeammate, TeammateChannelChoices } from './types'
import { DEMO_SLACK_CHANNELS } from './mock-notify'
import { AgentError } from './types'

/** The demo's Slack channels (invented): the ones the notices page knows, and two more. */
const CHANNELS = [{ id: 'C0DEMO0005', name: 'ops', shared: false }, { id: 'C0DEMO0006', name: 'marketing', shared: false }, ...DEMO_SLACK_CHANNELS]

interface Host {
  /** Whether the brand has Slack in the scenario shown. */
  hasSlack(): boolean
  now(): Instant
  /** The signed-in person's name. */
  name(): string
}

export function createDemoSlack(host: Host) {
  const linkNow = (): SlackTeammate['me'] => ({ linked: true, name: host.name(), at: host.now() })
  const start = () => ({ on: true, rev: 1, channelIds: ['C0DEMO0005'], me: linkNow() })
  let s = start()
  const view = (): SlackTeammate => ({
    state: !host.hasSlack() ? SLACK_NOT_SET_UP : s.on ? 'on' : 'off', working: host.hasSlack(), rev: s.rev, me: s.me,
    channels: CHANNELS.filter(c => s.channelIds.includes(c.id)).map(({ id, name }) => ({ id, name })),
  })
  return {
    read: async (): Promise<SlackTeammate> => view(),
    channels: async (): Promise<TeammateChannelChoices> => ({ channels: CHANNELS.map(({ id, name, shared }) => ({ id, name, shared })), nextCursor: null }),
    async save(input: PutSlackTeammate): Promise<SlackTeammate> {
      if (input.ifRev !== s.rev) throw new AgentError('conflict', 'Someone changed this.', { current: view() })
      for (const id of input.channelIds) {
        const c = CHANNELS.find(x => x.id === id)
        if (!c || c.shared) throw new AgentError('conflict', "That channel can't be added.", { reason: c ? REASON.sharedChannel : REASON.channelNotFound, current: { channelId: id } })
      }
      s = { ...s, on: input.on, channelIds: input.channelIds, rev: s.rev + 1 }
      return view()
    },
    /** Slack's sign-in is the one step a demo can't make: it links at once, with no page to open. */
    async link(): Promise<null> { s = { ...s, me: linkNow() }; return null },
    async unlink(): Promise<SlackTeammate> { s = { ...s, me: { linked: false } }; return view() },
    /** Reset demo: the settings as a fresh demo has them. */
    reset() { s = start() },
  }
}
export type DemoSlack = ReturnType<typeof createDemoSlack>
