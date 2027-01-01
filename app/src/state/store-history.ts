// Reading a chat's stored thread: its newest page when the chat opens (in the open's own change, so the first frame is the
// kept rows or the skeleton), when the pointer rests on its row, and for the newest chats once the page is idle; an older
// page on "Show earlier messages", and the newest page again, behind what is shown, when the thread went stale (a gap in
// the live updates, or a card that reached its turn after the turn ended: store-live.ts).
// Chats are private: the pages live in the store only (history-keep.ts holds how many and for whom), never on disk, and a
// page that was on its way when the person left or changed is never shown.
// A page read ahead or kept is only what the agent held when it was read. The live run's events and every gap's catch-up
// still land on it (`stale` marks it read again when it shows), and a page read ahead follows its chat's runs as any read does.
import { NOT_FOUND } from '../../shared/contract/error-codes'
import { agent, demo } from '../agent'
import { AgentError } from '../agent/types'
import type { ChatMessage, ChatPage, MessagePart } from '../agent/types'
import { chatSource, eachFileOnce } from '../screens/chat/notes'
import { preloadMarkdown } from '../screens/chat/markdown'
import { filesSince } from './file-marks'
import { HistoryKeep, READS_AHEAD_AT_ONCE } from './history-keep'
import { forgetViews } from '../ui/agent/view-memory'
import { addsAfterGap, logFailure, newestPageInto } from './store-helpers'
import { openChatKey, own, without } from './store-types'
import type { GetUi, SetUi, UiActions } from './store-types'

interface Deps {
  followRuns(list: readonly { runId: string; chatId: string }[]): Promise<void>
  /**
   * The chat code (it loads with the first send, not with the page): the words of a turn's stored end row, and the
   * thread's card store (card-fold.ts) and the cards' code (card-code.ts), as a chat's page needs them.
   */
  loadChat(): Promise<Pick<typeof import('../screens/chat/run'), 'historyMessages' | 'seedCards' | 'cardReady' | 'preloadCard' | 'helpersReady' | 'preloadHelpers'>>
}

/** The parts drawn as cards, whose code loads outside Today's first load (screens/chat/card-code.ts). */
const CARDS: ReadonlySet<MessagePart['type']> = new Set(['ask', 'question', 'approval', 'table', 'skill', 'routine'])

/** What a read is for: the page the chat opens on, an older page, the newest page again behind what shows, or the page read ahead of an open. */
type Mode = 'open' | 'older' | 'again' | 'ahead'

/** Where chat `id`'s messages come from now (notes.ts `chatSource`): opening it reads its history unless it is `fresh`. */
export const chatSourceOf = (chatId: string) => {
  const data = agent.read()
  return chatSource(chatId, { chats: data.chat.chats, status: demo ? null : data.resources.chat.status })
}

export function historyActions(set: SetUi, get: GetUi, { followRuns, loadChat }: Deps): Pick<UiActions, 'loadHistory' | 'prefetchChat' | 'warmChats' | 'dropKeptChats'> {
  const keep = new HistoryKeep()
  /** The chats still to read ahead at idle, in order: the next one starts as a read ahead ends. */
  let warming: string[] = []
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

  /** The server has no such chat for this person: a 404, or a chat deleted since (route 24 still answers for that one, marked).
   *  Opened, it is gone and the app moves on (App.tsx); read ahead with nobody opening it since, nothing is kept. */
  const gone = (chatId: string, mode: Mode) => {
    if (mode === 'ahead' && !keep.wasOpened(chatId)) { set(s => ({ history: without(s.history, chatId) })); return }
    set(s => ({ history: { ...s.history, [chatId]: { messages: [], files: [], next: null, state: 'error', gone: true } } }))
  }

  const read = (chatId: string, mode: Mode): void => {
    const have = own(get().history, chatId)
    const again = mode === 'again'
    const cursor = mode === 'older' ? have?.next ?? undefined : undefined
    const born = epoch
    let landed = false
    // When the page's read leaves: the cards it carries are as they were then (card-fold.ts `seedCards`).
    const leftAt = Date.now()
    if (mode === 'ahead') keep.readingAhead(chatId)
    set(s => ({ history: { ...s.history, [chatId]: { messages: have?.messages ?? [], files: have?.files ?? [], next: have?.next ?? null, slack: have?.slack, state: again ? 'ready' : 'loading' } } }))
    const show = (page: ChatPage, code: Awaited<ReturnType<Deps['loadChat']>>) => {
      if (born !== epoch) return
      // Deleted since (another tab, another device): gone, as a 404 is. A chat this tab started is the tab's own, as below:
      // deleting it here moves off it already, and Undo brings it back (store.ts `deleteChats`).
      if (page.chat.deleted && (mode === 'open' || mode === 'ahead') && !get().started.some(c => c.id === chatId)) { gone(chatId, mode); return }
      // `runs`: the live run and any ended run whose turns aren't all stored yet (route 24). Each is replayed from its first event;
      // what the history already holds shows once (stable ids).
      void followRuns(page.runs).catch(logFailure('could not follow the answers being written'))
      // The page is newest first; the thread reads oldest first, by stored position. A turn's stored end row and its file
      // notes are put in the words the live stream used.
      const sorted = [...page.messages].sort((a, b) => a.pos - b.pos)
      const older: ChatMessage[] = code.historyMessages(sorted)
      // The cards the page asks for, known before the thread draws it (card-fold.ts).
      code.seedCards(page.messages, page.cards, leftAt)
      const pageFiles = filesSince(page.files, leftAt)
      set(s => {
        const cur = own(s.history, chatId)
        // The thread starts over from this page: what this tab saw live before a gap doesn't belong under it.
        const startsOver = () => addsAfterGap(s, chatId, sorted[0], page.nextCursor !== null)
        if (again && cur) {
          const next = newestPageInto(cur, older, page.nextCursor)
          return { ...(next.messages === older ? startsOver() : {}), history: { ...s.history, [chatId]: { ...cur, ...next, slack: page.slack, files: eachFileOnce([...pageFiles, ...cur.files]) } } }
        }
        const more = mode === 'older'
        // A read again replaced the thread while this page was out: it is older than a page no longer shown, so it would
        // land in front of the new one with the turns between missing. The next ask reads on from the new cursor.
        if (more && cur && cur.next !== cursor) return { history: { ...s.history, [chatId]: { ...cur, state: 'ready' } } }
        const files = more ? eachFileOnce([...pageFiles, ...(cur?.files ?? [])]) : pageFiles
        return { ...(more ? {} : startsOver()), history: { ...s.history, [chatId]: { messages: more ? [...older, ...(cur?.messages ?? [])] : older, files, next: page.nextCursor, slack: page.slack, state: 'ready' } } }
      })
      landed = true
    }
    // The chat code and the markdown renderer load beside the page: a turn's end row needs the code's words, and an answer
    // drawn before the renderer is in shows as raw text, then changes height when it formats.
    Promise.all([agent.getChat(chatId, cursor), loadChat(), preloadMarkdown()]).then(([page, code]) => {
      // And the cards' code for a page that has one, so the card draws in its first frame, never its loading look.
      const needs = [
        !code.cardReady() && page.messages.some(m => m.role === 'agent' && CARDS.has(m.part.type)) ? code.preloadCard() : undefined,
        // A turn with helpers draws its crew in its steps row's first frame, which needs the helpers' code in.
        !code.helpersReady() && page.messages.some(m => m.role === 'agent' && m.steps?.helpers !== undefined) ? code.preloadHelpers() : undefined,
      ].filter(p => p !== undefined)
      if (needs.length > 0) return Promise.all(needs).then(() => show(page, code))
      show(page, code)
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
      // The read failed, or the chat code (or renderer) for the page didn't load: either way the page isn't shown.
      // A chat this tab just started whose save failed (or never reached the agent) has no history: it reads as empty, not as an error.
      const notFound = e instanceof AgentError && e.code === NOT_FOUND
      if (notFound && get().started.some(c => c.id === chatId)) {
        set(s => ({ history: { ...s.history, [chatId]: { messages: [], files: [], next: null, state: 'ready' } } }))
        return
      }
      // Any other chat the server doesn't have is gone (a stale or typed link, a deleted chat): the app says so and moves on.
      // A read ahead the open joined is the open's read.
      if (notFound && (mode === 'open' || mode === 'ahead')) { gone(chatId, mode); return }
      console.warn('Inhouse: could not read the chat history.', e)
      set(s => ({ history: { ...s.history, [chatId]: { messages: have?.messages ?? [], files: have?.files ?? [], next: have?.next ?? null, state: 'error' } } }))
    }).finally(() => {
      if (born !== epoch) return
      if (mode === 'ahead') { keep.readAhead(chatId, landed); warmNext() }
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

  /** A chat's newest page read ahead: a stored chat this tab doesn't hold, at most 3 reads ahead out at once. */
  const prefetch = (chatId: string) => {
    if (!keep.mayReadAhead(chatId) || own(get().history, chatId) !== undefined || chatSourceOf(chatId) !== 'stored') return
    read(chatId, 'ahead')
  }
  const warmNext = () => { while (warming.length > 0 && keep.readsOut() < READS_AHEAD_AT_ONCE) prefetch(warming.shift()!) }

  const dropKeptChats = () => {
    epoch++
    warming = []
    forgetViews()
    keep.clear()
    rereads.clear()
    set({ history: {} })
  }
  // Another person signed in, or the sign-in ended (the signed-out screen): what was kept belongs to the person before.
  // The first person to be known is no change.
  let signedAs: string | null = null
  /** The chats the list held, not deleted, at its last change. */
  let listed = new Set<string>()
  /**
   * The list read dropped the open chat. It is one page, so the chat may only be older: its own read says, and only a chat
   * the server says is deleted (or doesn't have) is gone, one this tab started included.
   */
  const lookAt = (chatId: string) => {
    const born = epoch
    agent.getChat(chatId).then(
      page => { if (born === epoch && page.chat.deleted) gone(chatId, 'open') },
      (e: unknown) => {
        if (born !== epoch) return
        if (e instanceof AgentError && e.code === NOT_FOUND) gone(chatId, 'open')
        else console.warn('Inhouse: could not check whether the chat is still there.', e)
      })
  }
  agent.subscribe(() => {
    const now = agent.read().resources.meta.status === 'ready' ? agent.me()?.memberId ?? '' : null
    if (signedAs !== null && now !== signedAs) { listed = new Set(); dropKeptChats() }
    signedAs = now
    const { chats } = agent.read().chat
    const open = openChatKey(get(), agent.read())
    const dropped = open !== null && listed.has(open) && !chats.some(c => c.id === open)
    const { chatDeleted } = agent.getSnapshot()
    listed = new Set(chats.flatMap(c => (chatDeleted[c.id] ? [] : [c.id])))
    if (dropped) lookAt(open)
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
    // The pointer rested on a chat's row, the row took focus or was pressed: its newest page is read now, so opening it
    // paints from memory. A normal authorised read, at most 3 at a time. Every chat in the chat list, one this tab started
    // included once it is there. A chat this tab already holds, one the list doesn't hold yet and one the agent keeps no
    // history for (a sample chat) read nothing.
    prefetchChat: prefetch,
    // The newest chats, once the list is in and the page is idle (App.tsx), so a tap, a shortcut or the search opens them
    // from memory too. The same read-ahead slots as a resting pointer: 3 out at once, 5 kept.
    warmChats: chatIds => {
      warming = [...chatIds]
      warmNext()
    },
    // Sign out (the account menu), or the person changed (above): every page goes, and a page still on its way is not shown.
    dropKeptChats,
  }
}
