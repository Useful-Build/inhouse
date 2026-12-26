// A new chat's session started ahead (`SESSION_PRESTART`): while a new chat's page is open, the agent is told the id
// its first question will use (made ahead, store-helpers.ts `pendingChatId`) and the composer's model, so the server
// can start the chat's session before the question comes. Said when the page opens and while the person types, at most
// once every 35 s for each chat from this tab, so chats opened in a row each say theirs (the server caps a person's own). On a page just loaded the socket isn't
// open yet: the client holds the signal for the open (stream/socket.ts), so a hard load of a new chat still says it.
// Nothing the person typed is sent. A model picked after it was said goes with the next one: until the server has
// started a session on it, the first question just starts as it always did. A started chat's page says its own id the same way (open, first key typed), so the server can
// resume the chat's session ahead of the next question.
import { agent } from '../agent'
import { activeMode } from './derive'
import { pendingChatId } from './store-helpers'

/**
 * At most one `prepare` per this long for one chat. Over the server's own 30 s (prestart-hold.ts), or a signal that
 * travelled faster than the one before it is dropped there; under the 60 s a new chat's session waits.
 */
export const PREPARE_EVERY_MS = 35_000

/** When each chat's last went. */
const lastAt = new Map<string, number>()

/**
 * A new chat's page opened, or its question is being typed. `modelSel`: the composer's pick (null: the default). False when
 * there is no model to say yet (the app shows before the models are read), so a caller may try again once they are.
 */
export function prepareNewChat(modelSel: string | null, nowMs = Date.now()): boolean {
  return prepareChatAhead(null, modelSel, nowMs)
}

/** A chat's page opened, or its question is being typed: `chatId` null for a new chat's (the id its first question will use). */
export function prepareChatAhead(chatId: string | null, modelSel: string | null, nowMs = Date.now()): boolean {
  if (agent.prepareChat === undefined) return true
  const id = chatId ?? pendingChatId()
  // `nowMs < at`: the clock stepped back, and waiting for it to catch up could take hours.
  for (const [said, at] of lastAt) if (nowMs < at || nowMs - at >= PREPARE_EVERY_MS) lastAt.delete(said)
  if (lastAt.has(id)) return true
  // The model the question would be sent with (store.ts `runAsk` picks it the same way); none read yet: nothing to say.
  const mode = activeMode(agent.read(), agent.getSnapshot().settings, modelSel)
  if (!mode) return false
  if (agent.prepareChat(id, mode.id)) lastAt.set(id, nowMs)
  return true
}

/**
 * A chat's page opened (`chatId` null: a new chat's): says so now, or, when the models aren't read yet (the app shows
 * after its first read, the models come after), as soon as they are, so a page nobody has typed in still says it.
 * Returns what stops the waiting.
 */
export function prepareOnOpen(modelSel: () => string | null, chatId: string | null = null): () => void {
  const say = () => prepareChatAhead(chatId, modelSel())
  if (say()) return () => undefined
  let off: (() => void) | null = null
  let done = false
  const stop = () => { done = true; off?.() }
  off = agent.subscribe(() => { if (!done && say()) stop() })
  if (done) off()
  return stop
}
