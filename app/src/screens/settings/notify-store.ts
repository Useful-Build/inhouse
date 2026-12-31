// The Notifications page's state: the channel list (route 73) while the page is open, the picker's channels for
// whoever may edit (route 74, page by page), and the saves (route 75), each the whole list with the rev it was read at.
// A plain store with no React, app agent or UI store in it, so its tests drive it with a fake agent; notify-channels.ts
// is the page's hook over it. A refusal says why in a toast, naming the channel, and the list shows as it is now.
import { AgentError } from '../../agent/types'
import type { AgentClient, AvailableChannel, NotifyChannelList } from '../../agent/types'
import { NOTIFY_REASON as REASON } from '../../../shared/contract/error-codes'
import type { ChannelRefusal } from '../../../shared/contract/notify-slack'
import type { NotifyView } from './content'

/** What a refused save says, by reason, with the channel's name (`#name`, or "That channel" when it isn't known). */
export const SAVE_REFUSED = {
  [REASON.sharedChannel]: (n: string) => `${n} is shared with another company, so it can't be listed.`,
  [REASON.archived]: (n: string) => `${n} is archived, so it can't be listed.`,
  [REASON.notPublic]: (n: string) => `${n} isn't public. Only public channels can be listed.`,
  [REASON.notMember]: (n: string) => `The connected Slack account isn't in ${n}. Add it in Slack first.`,
  [REASON.channelNotFound]: (n: string) => `${n} isn't in Slack any more.`,
  [REASON.nameTaken]: (n: string) => `${n} has the same name as another listed channel.`,
  [REASON.slackNotConnected]: () => "Slack isn't connected, or it's paused or needs a reconnect. Check it in Plugins > Connectors.",
} as const satisfies Record<ChannelRefusal | typeof REASON.slackNotConnected, (name: string) => string>

export const STALE_TEXT = 'Someone changed the channel list. It shows the latest now.'
/** Posting was asked for and the answer has no permission: Slack's sign-in, or posting itself, changed under the save. */
export const POST_NOT_GIVEN = "Couldn't turn this on. Check Slack in Plugins > Connectors."
export const SAVE_FAILED = "Couldn't save the channel list. Try again."

/** The most picker pages read (200 channels each, so 2,000 channels). */
export const MAX_PAGES = 10

export type NotifyAgent = Pick<AgentClient, 'listNotifyChannels' | 'availableNotifyChannels' | 'saveNotifyChannels'>

export type NotifyState = Pick<NotifyView, 'status' | 'list' | 'available' | 'pickerError' | 'pickerLoading' | 'truncated' | 'busy'>

const IDLE: NotifyState = { status: 'idle', list: null, available: null, pickerError: null, pickerLoading: false, truncated: false, busy: false }

export function createNotifyStore(deps: { agent: NotifyAgent; toast: (text: string) => void; maxPages?: number }) {
  const maxPages = deps.maxPages ?? MAX_PAGES
  let s: NotifyState = IDLE
  let gen = 0
  /** The read behind the page that is out, and whether a change came during it. */
  let behind: Promise<void> | null = null
  let again = false
  let open = false
  let canEdit = false
  /** A change elsewhere was told during a save: read once the save has answered. */
  let missed = false
  const listeners = new Set<() => void>()
  const set = (p: Partial<NotifyState>) => {
    s = { ...s, ...p }
    for (const l of listeners) l()
  }

  function read(): Promise<void> {
    const g = ++gen
    set({ status: 'loading', ...(canEdit ? { pickerLoading: true, pickerError: null } : {}) })
    const list = deps.agent.listNotifyChannels().then(
      l => { if (g === gen) set({ list: l, status: 'ready' }) },
      () => { if (g === gen) set({ status: 'error' }) },
    )
    if (!canEdit) return list
    const picker = (async () => {
      const all: AvailableChannel[] = []
      let cursor: string | undefined
      let truncated = false
      try {
        for (let i = 0; ; i++) {
          if (i === maxPages) {
            truncated = true
            break
          }
          const page = await deps.agent.availableNotifyChannels(cursor)
          all.push(...page.channels)
          if (!page.nextCursor) break
          cursor = page.nextCursor
        }
        if (g === gen) set({ available: all, truncated, pickerError: null, pickerLoading: false })
      } catch (e) {
        if (g === gen) set({ pickerError: e instanceof AgentError && e.reason === REASON.slackNotConnected ? 'disconnected' : 'unavailable', pickerLoading: false })
      }
    })()
    return Promise.all([list, picker]).then(() => undefined)
  }

  /** `#name` of a channel the page knows (listed or offered), else "That channel". */
  const nameOf = (current: Record<string, unknown> | undefined): string => {
    const id = typeof current?.channelId === 'string' ? current.channelId : null
    const known = id ? (s.list?.channels.find(c => c.channelId === id) ?? s.available?.find(c => c.channelId === id)) : undefined
    return known ? `#${known.name}` : 'That channel'
  }

  /** Answers whether it was saved: a refusal has said why in a toast. */
  async function save(next: (l: NotifyChannelList) => { channelIds: string[]; alertsChannelId: string | null; summaryChannelId?: string | null; post?: boolean }): Promise<boolean> {
    const l = s.list
    if (!l || s.busy) return false
    set({ busy: true })
    try {
      const input = { ...next(l), ifRev: l.rev }
      const list = await deps.agent.saveNotifyChannels(input)
      set({ list })
      if (!input.post || list.channels.some(c => c.alerts && c.permission)) return true
      deps.toast(POST_NOT_GIVEN)
      return false
    } catch (e) {
      if (e instanceof AgentError && e.code === 'conflict' && !e.reason) {
        // A stale rev: the latest list, from the answer when it carried one, else read again.
        if (e.current) set({ list: e.current as unknown as NotifyChannelList })
        else if (open) void read()
        deps.toast(STALE_TEXT)
      } else if (e instanceof AgentError && e.reason && Object.hasOwn(SAVE_REFUSED, e.reason)) {
        deps.toast(SAVE_REFUSED[e.reason as keyof typeof SAVE_REFUSED](nameOf(e.current ?? undefined)))
      } else deps.toast(SAVE_FAILED)
      return false
    } finally {
      set({ busy: false })
      if (missed) { missed = false; void changed() }
    }
  }

  /**
   * The list changed elsewhere (another Admin's save, Slack connected or gone): read it again behind what the page
   * shows. Never under a save: the change may be later than the one the save's answer holds, so it is read once the
   * save has answered. One read at a time: a change during a read reads once more after it, since two reads side by
   * side can carry the same revision (Slack's posting and its grant change without moving it) and the older could
   * land last. An older list never replaces the save's answer; a failed read leaves the page as it is.
   */
  function changed(): Promise<void> {
    if (!open || s.status !== 'ready') return Promise.resolve()
    if (s.busy) { missed = true; return Promise.resolve() }
    if (behind) { again = true; return behind }
    const g = gen
    const read = deps.agent.listNotifyChannels().then(
      l => {
        if (g !== gen) return
        if (s.busy) missed = true
        else if (l.rev >= (s.list?.rev ?? 0)) set({ list: l })
      },
      (e: unknown) => { console.warn('Inhouse: could not read the channel list again.', e) },
    ).then(() => {
      behind = null
      if (!again) return
      again = false
      return changed()
    })
    behind = read
    return read
  }

  /** The listed channels, and `id` with them when it isn't listed yet: picking a channel for something lists it in the same save. */
  const withChannel = (l: NotifyChannelList, id: string | null) => {
    const ids = l.channels.map(c => c.channelId)
    return id === null || ids.includes(id) ? ids : [...ids, id]
  }
  const alertsOf = (l: NotifyChannelList) => l.channels.find(c => c.alerts)?.channelId ?? null
  return {
    subscribe(l: () => void) {
      listeners.add(l)
      return () => { listeners.delete(l) }
    },
    getSnapshot: () => s,
    /** The page opened (or who may edit changed): read. The returned close drops answers still on their way. */
    open(edit: boolean): () => void {
      open = true
      canEdit = edit
      void read()
      return () => {
        open = false
        gen++
      }
    },
    retry: (): Promise<void> => (open ? read() : Promise.resolve()),
    changed,
    add: (id: string) => save(l => ({ channelIds: [...l.channels.map(c => c.channelId), id], alertsChannelId: alertsOf(l) })),
    remove: (id: string) => save(l => ({ channelIds: l.channels.map(c => c.channelId).filter(x => x !== id), alertsChannelId: alertsOf(l) === id ? null : alertsOf(l) })),
    setAlerts: (id: string | null) => save(l => ({ channelIds: withChannel(l, id), alertsChannelId: id })),
    setSummary: (id: string | null) => save(l => ({ channelIds: withChannel(l, id), alertsChannelId: alertsOf(l), summaryChannelId: id })),
    setPost: (on: boolean) => save(l => ({ channelIds: l.channels.map(c => c.channelId), alertsChannelId: alertsOf(l), post: on })),
  }
}
