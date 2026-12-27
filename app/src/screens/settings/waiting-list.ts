// The Team memory page's waiting list: what waits for an admin's OK, read when the page opens, and each Approve
// or Reject. A plain store the page subscribes to, so its order of reads and decisions is testable without a browser.
// - A 403 is "refused": no section. Any other failed read is "failed": the section says so, with Retry. A read behind
//   facts already shown (the list changed elsewhere) that fails leaves them shown.
// - A decision that settles (done or a conflict) drops its row at once; its buttons wait until the list is read again.
// - A read that finds a shown row at another revision keeps the row in its place, marks it changed and keeps the revision
//   it was opened at, so the next press on it is a conflict that names the words as they are now. New rows go below.
// - Each read has a number: an answer from a read that a later one replaced is dropped, so a decided fact never comes back.
import { AgentError } from '../../agent/types'
import type { WaitingMemory } from '../../agent/types'
import type { ToastTier } from '../../state/store'

export type WaitingStatus = 'unread' | 'ready' | 'failed' | 'refused'
/** `changed`: its words changed since it was shown. `rev` is then still the one it was shown at. */
export type ShownMemory = WaitingMemory & { changed?: true }
export interface WaitingState {
  status: WaitingStatus
  facts: ShownMemory[]
  /** Facts whose decision is on its way, until the list is read again after it. */
  deciding: ReadonlySet<string>
  /** The latest read is out (Retry waits on it). */
  reading: boolean
}
export interface WaitingDeps {
  waitingMemory(): Promise<WaitingMemory[]>
  reviewMemory(key: string, rev: number, approved: boolean): Promise<void>
  refreshMemory(): Promise<void>
  toast(text: string, opts?: { icon?: string; tier?: ToastTier; key?: string }): void
}

export function waitingList(d: WaitingDeps) {
  let state: WaitingState = { status: 'unread', facts: [], deciding: new Set(), reading: false }
  let seq = 0
  const listeners = new Set<() => void>()
  const set = (next: Partial<WaitingState>) => { state = { ...state, ...next }; listeners.forEach(l => l()) }
  const without = (key: string) => state.facts.filter(f => f.key !== key)
  /** A fresh list over the rows already shown. */
  const over = (fresh: WaitingMemory[]): ShownMemory[] => {
    const kept = state.facts.flatMap(old => {
      const now = fresh.find(f => f.key === old.key)
      return now === undefined ? [] : [now.rev === old.rev ? now : { ...now, rev: old.rev, changed: true as const }]
    })
    return [...kept, ...fresh.filter(f => !kept.some(k => k.key === f.key))]
  }
  // A failed memory read already told the person (the client's own notice); nothing more to do here.
  const readMemory = () => { d.refreshMemory().catch(() => undefined) }

  const read = (quiet = false): Promise<void> => {
    const mine = ++seq
    if (!quiet) set({ reading: true })
    return d.waitingMemory().then(
      facts => { if (mine === seq) set({ status: 'ready', facts: over(facts), reading: false }) },
      (e: unknown) => {
        if (mine !== seq) return
        const refused = e instanceof AgentError && e.code === 'forbidden'
        if (quiet && !refused) { console.warn('Inhouse: could not read the waiting memories again.', e); set({ reading: false }); return }
        set({ status: refused ? 'refused' : 'failed', facts: [], reading: false })
      },
    )
  }
  /** The list changed elsewhere: read behind the facts shown, which a failed read leaves as they are. With none shown, as Retry. */
  const changed = (): Promise<void> => read(state.status === 'ready')
  /** The page opened (again): no rows until a fresh read answers, so an old list's buttons are never live. */
  const open = (): Promise<void> => {
    set({ status: 'unread', facts: [] })
    return read()
  }

  /** What the decision means for the agent from now on. */
  const doneWords = (f: WaitingMemory | undefined, approved: boolean): string => {
    const words = f === undefined ? '.' : `: "${f.proposed ?? f.text}"`
    if (f?.retiring === true) return approved ? `Approved. Your Inhouse agent no longer uses this${words}` : 'Rejected. Your Inhouse agent still uses this rule.'
    if (f?.proposed !== undefined && !approved) return 'Rejected. The rule stays as it was.'
    return approved ? `Approved. Your Inhouse agent will use this${words}` : "Rejected. Your Inhouse agent won't use this."
  }

  /** `rev`: the row's as it was drawn, so a dialog opened on one proposal never decides a newer one. */
  const decide = (key: string, rev: number, approved: boolean): void => {
    if (state.deciding.has(key)) return
    const decided = state.facts.find(f => f.key === key)
    set({ deciding: new Set(state.deciding).add(key) })
    const settled = () => { set({ facts: without(key) }) }
    void d.reviewMemory(key, rev, approved).then(
      () => {
        settled()
        d.toast(doneWords(decided, approved))
      },
      (e: unknown) => {
        const current = e instanceof AgentError && e.code === 'conflict' ? e.current : undefined
        if (!current) {
          // Not a conflict (a dropped reply, say): the approve may have landed, so the team list is read again too.
          if (approved) readMemory()
          return
        }
        settled()
        if (current.waiting === true) {
          const now = typeof current.proposed === 'string' ? current.proposed : current.retiring === true ? undefined : current.text
          d.toast(typeof now === 'string' ? `Someone changed this. It's now "${now}".` : 'Someone changed this. It has been updated.', { icon: 'info', tier: 'error', key: 'conflict' })
        } else if (current.forgotten === true) {
          d.toast(decided?.retiring === true ? 'This rule is retired already.' : 'It was rejected or taken back already.', { icon: 'info', tier: 'error', key: 'conflict' })
        } else if (decided?.retiring === true || (decided?.proposed !== undefined && current.text !== decided.proposed)) {
          d.toast('It was rejected or taken back already.', { icon: 'info', tier: 'error', key: 'conflict' })
        } else {
          d.toast('Someone approved this already. Your Inhouse agent uses it.', { icon: 'info', tier: 'error', key: 'conflict' })
          readMemory()
        }
      },
    ).then(() => read()).finally(() => {
      const deciding = new Set(state.deciding)
      deciding.delete(key)
      set({ deciding })
    })
  }

  return {
    get: (): WaitingState => state,
    subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } },
    read: (): Promise<void> => read(),
    changed,
    open,
    decide,
  }
}
