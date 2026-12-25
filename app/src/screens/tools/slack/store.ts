// What Tools > Slack shows and does: the settings and the person's own link (route 182), the channels an Admin can add
// (route 184, page by page) and the changes, each save the whole choice at the rev it was read at. No React in it, so its
// tests drive it with a fake agent; use-slack.ts is the hook over it. A refusal says why in a toast.
import { AgentError } from '../../../agent/types'
import type { SlackClient, SlackTeammate, TeammateChannelChoices } from '../../../agent/types'
import type { SLACK_CHANNELS_MAX } from '../../../../shared/contract/slack'
import { CONFLICT, NOTIFY_REASON } from '../../../../shared/contract/error-codes'
import { CHANGED, CHANNEL_REFUSED, LINK_ENDED, LINK_FAILED, NOT_CONNECTED, SAVE_FAILED, TURNED_OFF, UNLINK_FAILED } from './words'

/** The contract's own number, held to it by its type: importing the value would bring zod to the page. */
export const CHANNELS_MAX = 30 satisfies typeof SLACK_CHANNELS_MAX
/** The most pages of channels read (200 each, so 2,000 channels). */
export const MAX_PAGES = 10

export type SlackBusy = 'save' | 'link' | 'unlink'
export interface SlackState {
  /** Null until the first read answers. What was read last stays through a read that fails. */
  slack: SlackTeammate | null
  /** The first read failed. */
  failed: boolean
  picker: { status: 'loading' | 'ready' | 'error'; channels: TeammateChannelChoices['channels']; truncated: boolean }
  busy: SlackBusy | null
}

export interface SlackDeps {
  slack: SlackClient
  /** `failed`: what was asked for didn't happen. */
  toast(text: string, failed?: boolean): void
  /** Sends the browser to Slack's sign-in page. */
  leave(url: string): void
}

export function createSlackStore({ slack: client, toast, leave }: SlackDeps) {
  let s: SlackState = { slack: null, failed: false, picker: { status: 'loading', channels: [], truncated: false }, busy: null }
  const listeners = new Set<() => void>()
  const set = (p: Partial<SlackState>) => { s = { ...s, ...p }; listeners.forEach(l => l()) }
  /** Moves with each change, so a read that left before one never lands over its answer. */
  let changes = 0

  async function read(): Promise<void> {
    const at = changes
    try {
      const slack = await client.read()
      if (at === changes) set({ slack, failed: false })
    } catch (e) {
      console.warn('Inhouse: could not read the Slack settings.', e)
      if (at === changes) set({ failed: s.slack === null })
    }
  }

  async function loadChannels(): Promise<void> {
    set({ picker: { ...s.picker, status: 'loading' } })
    const channels: TeammateChannelChoices['channels'] = []
    try {
      let cursor: string | undefined
      let more = true
      for (let i = 0; more && i < MAX_PAGES; i++) {
        const page = await client.channels(cursor)
        channels.push(...page.channels)
        cursor = page.nextCursor ?? undefined
        more = cursor !== undefined
      }
      set({ picker: { status: 'ready', channels, truncated: more } })
    } catch (e) {
      console.warn("Inhouse: could not read Slack's channels.", e)
      set({ picker: { ...s.picker, status: 'error' } })
    }
  }

  /** One change at a time. `run` answers the settings after it, or null when it left for Slack (still busy: the page is going). */
  async function change(busy: SlackBusy, run: () => Promise<SlackTeammate | null>, refused: (e: AgentError | null) => string): Promise<void> {
    if (s.busy !== null) return
    changes++
    set({ busy })
    try {
      const slack = await run()
      if (slack !== null) set({ slack, busy: null })
    } catch (e) {
      const err = e instanceof AgentError ? e : null
      // A save's conflict with no reason is a stale rev. Linking's only conflict is that it's turned off.
      const stale = busy === 'save' && err?.code === CONFLICT && !err.reason
      set({ busy: null, ...(stale && err.current ? { slack: err.current as unknown as SlackTeammate } : {}) })
      toast(stale ? CHANGED : refused(err), true)
      // What the change was made against may be old (a read it overtook was dropped).
      if (!(stale && err.current)) await read()
    }
  }

  const save = (next: { on?: boolean; channelIds?: string[] }, name = 'That channel') => {
    const now = s.slack
    if (now === null) return Promise.resolve()
    return change('save', () => client.save({ on: now.state === 'on', channelIds: now.channels.map(c => c.id), ...next, ifRev: now.rev }), e =>
      e?.reason && Object.hasOwn(CHANNEL_REFUSED, e.reason) ? CHANNEL_REFUSED[e.reason]!(name) : e?.reason === NOTIFY_REASON.slackNotConnected ? NOT_CONNECTED : SAVE_FAILED)
  }

  return {
    subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } },
    getSnapshot: () => s,
    read,
    loadChannels,
    turn: (on: boolean) => save({ on }),
    add: (c: { id: string; name: string }) => save({ channelIds: [...(s.slack?.channels ?? []).map(x => x.id), c.id] }, `#${c.name}`),
    remove: (id: string) => save({ channelIds: (s.slack?.channels ?? []).map(c => c.id).filter(x => x !== id) }),
    link: () => change('link', async () => {
      const url = await client.link()
      if (url !== null) { leave(url); return null }
      toast(LINK_ENDED.linked)
      return client.read()
    }, e => (e?.code === CONFLICT ? TURNED_OFF : LINK_FAILED)),
    unlink: () => change('unlink', () => client.unlink(), () => UNLINK_FAILED),
    /** Back from Slack's page through the browser's own cache: nothing is on its way any more. */
    restored: () => set({ busy: null }),
  }
}
export type SlackStore = ReturnType<typeof createSlackStore>
