// The chats a person starts here: the agent is told of each without waiting, and told again when that failed.
import { agent, demo } from '../agent'
import { shortTitleOf } from './chat-title'
import { logFailure } from './store-helpers'
import { afterChatsRead } from './store-session'
import type { ChatEntry, GetUi, SetUi } from './store-types'

/** `saved`: the chats started before a reload, from the saved session. */
export function startedChats(set: SetUi, get: GetUi, saved: ChatEntry[] = []) {
  /** The product's server has a started chat: one started here is marked `made` (saved no more), one from before a reload leaves the list. */
  const made = (id: string, before: boolean) => set(s => ({ started: before ? s.started.filter(x => x.id !== id) : s.started.map(x => (x.id === id ? { ...x, made: true as const } : x)) }))
  /** Started chats whose create failed, by id: whether each is from before a reload, and the end of its watch on the agent's list. The next send in one creates it first. */
  const unmade = new Map<string, { before: boolean; off: () => void }>()
  /** Tells the agent about a chat the person started. A failure shows the agent's notice (it told the person); the chat stays on screen. */
  const createChat = (c: ChatEntry, before = false) => {
    agent.createChat({ id: c.id, title: c.title }).then(() => { if (!demo) made(c.id, before) }, (e: unknown) => {
      logFailure('the agent could not make the chat')(e)
      // Only the answer may have been lost: once the agent lists the chat, the server has it.
      const off = agent.subscribe(() => { if (!agent.allChatIds().includes(c.id)) return; off(); unmade.delete(c.id); if (!demo) made(c.id, before) })
      unmade.set(c.id, { before, off })
    })
  }
  /** A send into a chat the agent never got: it is created again, under the same id, before the file or the message goes. */
  const createAgain = (cid: string) => {
    const failed = unmade.get(cid)
    const c = get().started.find(x => x.id === cid)
    if (!failed || !c) return
    // Before the new try: its own row in the agent's list isn't the server's word.
    failed.off()
    unmade.delete(cid)
    createChat(c, failed.before)
  }
  // Chats started before a reload: the demo's agent (chats in memory only) learns them again at once. The product saved only
  // those whose create wasn't confirmed: each is created once the chat list is read, unless the list holds it already.
  if (demo) saved.forEach(c => createChat(c))
  else afterChatsRead(listed => { for (const c of saved) if (get().started.some(x => x.id === c.id)) { if (listed.has(c.id)) made(c.id, true); else createChat(c, true) } })
  /**
   * The demo's short title: a chat started here takes it once an answer ends (the product's agent names the chat and its
   * chat list brings the name). Applied again after a later answer, a short title stays as it is.
   */
  const nameStartedChat = (cid: string) => {
    const c = get().started.find(x => x.id === cid)
    const title = c === undefined ? undefined : shortTitleOf(c.title)
    if (title === undefined || title === c?.title) return
    set(s => ({ started: s.started.map(x => (x.id === cid ? { ...x, title } : x)) }))
  }
  return { createChat, createAgain, nameStartedChat }
}
