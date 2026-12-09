// Reading a chat's stored thread: its newest page when the chat opens, an older page on "Show earlier messages", and
// the newest page again, behind what is shown, when the thread went stale (a gap in the live updates, or a card that
// reached its turn after the turn ended: store-live.ts).
import { NOT_FOUND } from '../../shared/contract/error-codes'
import { agent } from '../agent'
import { AgentError } from '../agent/types'
import type { ChatMessage } from '../agent/types'
import { eachFileOnce } from '../screens/chat/notes'
import { logFailure, newestPageInto } from './store-helpers'
import { own } from './store-types'
import type { GetUi, SetUi, UiActions } from './store-types'

interface Deps {
  followRuns(list: readonly { runId: string; chatId: string }[]): Promise<void>
  /** The chat code (it loads with the first send, not with the page): the words of a turn's stored end row. */
  loadChat(): Promise<Pick<typeof import('../screens/chat/run'), 'historyMessages'>>
}

export function historyLoader(set: SetUi, get: GetUi, { followRuns, loadChat }: Deps): UiActions['loadHistory'] {
  return (chatId, more = false) => {
    const have = own(get().history, chatId)
    // Read before a gap in the live updates: the newest page again, behind what is shown (no loading state).
    const again = !more && have?.state === 'ready' && have.stale === true
    if (!again && (have?.state === 'loading' || (have && have.state !== 'error' && !more) || (more && (!have || have.next === null)))) return
    const cursor = more ? have?.next ?? undefined : undefined
    set(s => ({ history: { ...s.history, [chatId]: { messages: have?.messages ?? [], files: have?.files ?? [], next: have?.next ?? null, state: again ? 'ready' : 'loading' } } }))
    agent.getChat(chatId, cursor).then(async page => {
      // `runs`: the live run and any ended run whose turns aren't all stored yet (route 24). Each is replayed from its first event;
      // what the history already holds shows once (stable ids).
      void followRuns(page.runs).catch(logFailure('could not follow the answers being written'))
      // The page is newest first; the thread reads oldest first, by stored position. A turn's stored end row is put in
      // the words the live stream used (they load with the chat code, as at a send).
      const sorted = [...page.messages].sort((a, b) => a.pos - b.pos)
      const older: ChatMessage[] = sorted.some(m => m.role === 'event' && m.end !== undefined) ? (await loadChat()).historyMessages(sorted) : sorted
      set(s => {
        const cur = own(s.history, chatId)
        if (again && cur) return { history: { ...s.history, [chatId]: { ...cur, ...newestPageInto(cur, older, page.nextCursor), files: eachFileOnce([...page.files, ...cur.files]) } } }
        const files = more ? eachFileOnce([...page.files, ...(cur?.files ?? [])]) : page.files
        return { history: { ...s.history, [chatId]: { messages: more ? [...older, ...(cur?.messages ?? [])] : older, files, next: page.nextCursor, state: 'ready' } } }
      })
    }).catch((e: unknown) => {
      // A read again that failed leaves what is shown: the next gap's catch-up asks again.
      if (again) { console.warn('Inhouse: could not read the chat history again.', e); return }
      // The read failed, or the chat code for the page's end rows didn't load: either way the page isn't shown.
      // A chat this tab just started whose save failed (or never reached the agent) has no history: it reads as empty, not as an error.
      if (e instanceof AgentError && e.code === NOT_FOUND && get().started.some(c => c.id === chatId)) {
        set(s => ({ history: { ...s.history, [chatId]: { messages: [], files: [], next: null, state: 'ready' } } }))
        return
      }
      console.warn('Inhouse: could not read the chat history.', e)
      set(s => ({ history: { ...s.history, [chatId]: { messages: have?.messages ?? [], files: have?.files ?? [], next: have?.next ?? null, state: 'error' } } }))
    })
  }
}
