// Reading a chat's stored thread: its newest page when the chat opens (or when the pointer rests on its row), an older
// page on "Show earlier messages", and the newest page again, behind what is shown, when the thread went stale (a gap in
// the live updates, or a card that reached its turn after the turn ended: store-live.ts).
// Chats are private: the pages live in the store only (history-keep.ts holds how many and for whom), never on disk, and a
// page that was on its way when the person left or changed is never shown.
// A page read ahead or kept is only what the agent held when it was read. The live run's events and every gap's catch-up
// still land on it (`stale` marks it read again when it shows), and a page read ahead follows its chat's runs as any read does.
import { NOT_FOUND } from '../../shared/contract/error-codes'
import { agent } from '../agent'
import { AgentError } from '../agent/types'
import type { ChatMessage } from '../agent/types'
import { eachFileOnce, historyWanted } from '../screens/chat/notes'
import { HistoryKeep } from './history-keep'
import { logFailure, newestPageInto } from './store-helpers'
import { openChatKey, own, without } from './store-types'
import type { GetUi, SetUi, UiActions } from './store-types'

interface Deps {
  followRuns(list: readonly { runId: string; chatId: string }[]): Promise<void>
  /** The chat code (it loads with the first send, not with the page): the words of a turn's stored end row. */
  loadChat(): Promise<Pick<typeof import('../screens/chat/run'), 'historyMessages'>>
}

/** What a read is for: the page the chat opens on, an older page, the newest page again behind what shows, or the page read ahead of an open. */
type Mode = 'open' | 'older' | 'again' | 'ahead'

export function historyActions(set: SetUi, get: GetUi, { followRuns, loadChat }: Deps): Pick<UiActions, 'loadHistory' | 'prefetchChat' | 'dropKeptChats'> {
  const keep = new HistoryKeep()
  /** Bumped when the kept pages are dropped: a read that began before it is not shown. */
  let epoch = 0
  /** A chat's re-read that is out, and whether another was asked for meanwhile: a burst of notices is one read in flight and one after it. */
  const rereads = new Map<string, { again: boolean }>()

  /** The pages past the keep's limits go. The chat on screen and a read still out stay. */
  const trim = () => {
    const open = openChatKey(get(), agent.read())
    const drop = keep.over(id => id === open || own(get().history, id)?.state === 'loading')
    if (drop.length === 0) return
    set(s => ({ history: drop.reduce(without, s.history) }))
  }

  const read = (chatId: string, mode: Mode): void => {
    const have = own(get().history, chatId)
    const again = mode === 'again'
    const cursor = mode === 'older' ? have?.next ?? undefined : undefined
    const born = epoch
    let landed = false
    if (mode === 'ahead') keep.readingAhead(chatId)
    set(s => ({ history: { ...s.history, [chatId]: { messages: have?.messages ?? [], files: have?.files ?? [], next: have?.next ?? null, state: again ? 'ready' : 'loading' } } }))
    // The chat code loads beside the page: its words for a turn's end row are needed the moment the page lands.
    Promise.all([agent.getChat(chatId, cursor), loadChat()]).then(([page, code]) => {
      if (born !== epoch) return
      // `runs`: the live run and any ended run whose turns aren't all stored yet (route 24). Each is replayed from its first event;
      // what the history already holds shows once (stable ids).
      void followRuns(page.runs).catch(logFailure('could not follow the answers being written'))
      // The page is newest first; the thread reads oldest first, by stored position. A turn's stored end row is put in
      // the words the live stream used.
      const sorted = [...page.messages].sort((a, b) => a.pos - b.pos)
      const older: ChatMessage[] = sorted.some(m => m.role === 'event' && m.end !== undefined) ? code.historyMessages(sorted) : sorted
      set(s => {
        const cur = own(s.history, chatId)
        if (again && cur) return { history: { ...s.history, [chatId]: { ...cur, ...newestPageInto(cur, older, page.nextCursor), files: eachFileOnce([...page.files, ...cur.files]) } } }
        const more = mode === 'older'
        // A read again replaced the thread while this page was out: it is older than a page no longer shown, so it would
        // land in front of the new one with the turns between missing. The next ask reads on from the new cursor.
        if (more && cur && cur.next !== cursor) return { history: { ...s.history, [chatId]: { ...cur, state: 'ready' } } }
        const files = more ? eachFileOnce([...page.files, ...(cur?.files ?? [])]) : page.files
        return { history: { ...s.history, [chatId]: { messages: more ? [...older, ...(cur?.messages ?? [])] : older, files, next: page.nextCursor, state: 'ready' } } }
      })
      landed = true
    }).catch((e: unknown) => {
      if (born !== epoch) return
      // A read ahead nobody has opened since fails quietly and leaves nothing: opening the chat reads it again.
      if (mode === 'ahead' && !keep.wasOpened(chatId)) {
        console.warn('Inhouse: could not read the chat ahead.', e)
        set(s => ({ history: without(s.history, chatId) }))
        return
      }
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
    }).finally(() => {
      if (born !== epoch) return
      if (mode === 'ahead') keep.readAhead(chatId, landed)
      if (again) {
        const next = rereads.get(chatId)?.again === true
        rereads.delete(chatId)
        if (next && own(get().history, chatId)?.state === 'ready') reread(chatId)
      }
      trim()
    })
  }

  /** The newest page again, behind what shows. One read is out at a time per chat: a second ask waits and becomes one read after it. */
  const reread = (chatId: string) => {
    const out = rereads.get(chatId)
    if (out) { out.again = true; return }
    rereads.set(chatId, { again: false })
    read(chatId, 'again')
  }

  const dropKeptChats = () => {
    epoch++
    keep.clear()
    rereads.clear()
    set({ history: {} })
  }
  // Another person signed in, or the sign-in ended (the signed-out screen): what was kept belongs to the person before.
  // The first person to be known is no change.
  let signedAs: string | null = null
  agent.subscribe(() => {
    const now = agent.read().resources.meta.status === 'ready' ? agent.me()?.memberId ?? '' : null
    if (signedAs !== null && now !== signedAs) dropKeptChats()
    signedAs = now
  })

  return {
    loadHistory: (chatId, more = false) => {
      const have = own(get().history, chatId)
      if (!more) keep.open(chatId)
      // Read before a gap in the live updates: the newest page again, behind what is shown (no loading state).
      if (!more && have?.state === 'ready' && have.stale === true) { reread(chatId); return }
      if (have?.state === 'loading' || (have && have.state !== 'error' && !more) || (more && (!have || have.next === null))) { trim(); return }
      read(chatId, more ? 'older' : 'open')
    },
    // The pointer rested on a chat's row, or the row took focus: its newest page is read now, so opening it paints from
    // memory. A normal authorised read, at most 3 at a time. A chat this tab already holds, one it started itself (its
    // save may still be on its way) and one the agent keeps no history for (a sample chat) read nothing.
    prefetchChat: chatId => {
      if (!keep.mayReadAhead(chatId) || own(get().history, chatId) !== undefined) return
      if (!historyWanted(agent.read().chat.chats, chatId) || get().started.some(c => c.id === chatId)) return
      read(chatId, 'ahead')
    },
    // Sign out (the account menu), or the person changed (above): every page goes, and a page still on its way is not shown.
    dropKeptChats,
  }
}
