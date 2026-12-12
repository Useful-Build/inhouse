// What the thread's status line needs to know of a chat's question, which ends its turn (status.ts): the composer asks
// one now (ComposerQuestion.tsx, outside Today's first load, tells this), or the person just answered one and the agent
// carries on, though the turn the answer resumes hasn't reached this tab yet. Carrying on lasts from the click's frame
// until the chat answers (that turn is here) or its thread holds more of the agent's messages than it did (the demo's
// follow-up joins as a stored message), or the answer was refused.
import { useSyncExternalStore } from 'react'

/** Each carrying chat, with how many agent messages its thread held when it was answered (null until its thread first asks). */
const carried = new Map<string, number | null>()
/** The question the composer asks in each chat. */
const asked = new Map<string, string>()
const listeners = new Set<() => void>()
let version = 0
const publish = () => { version++; listeners.forEach(l => l()) }

/** The person answered in chat `chatId`. */
export function carryOn(chatId: string): void {
  carried.set(chatId, null)
  publish()
}

/** The answer was refused: nothing carries on. */
export function dropCarry(chatId: string): void {
  if (carried.delete(chatId)) publish()
}

/**
 * Whether chat `chatId`, whose thread holds `messages` agent messages, carries on from an answer: true until it answers
 * or holds more than at the first ask after the answer (its thread asks on the answer's own render, long before anything
 * the answer resumes can come). Either ends it for good.
 */
export function carrying(chatId: string, messages: number, answering: boolean): boolean {
  const at = carried.get(chatId)
  if (at === undefined) return false
  if (answering || (at !== null && messages > at)) {
    carried.delete(chatId)
    return false
  }
  if (at === null) carried.set(chatId, messages)
  return true
}

/**
 * What chat `chatId`'s question tells its thread's status line (status.ts `CardWait`): the composer asks it, or the agent
 * carries on from its answer. Read on every render of the thread, even one whose line speaks for the live turn's own card:
 * so the turn the answer resumes (`answering`) ends carrying on for good, and the count it ends on is taken on the
 * answer's own render, not on a later visit after the reply is already in.
 */
export function composerWait(chatId: string, messages: number, answering: boolean): 'answer' | 'carrying' | null {
  // Carrying on wins: the composer still asks the question until the server takes the answer, but the line moves on
  // from the click's frame.
  if (carrying(chatId, messages, answering)) return 'carrying'
  return asking(chatId) ? 'answer' : null
}

/** The composer asks question `questionId` in chat `chatId` now, or none (null). */
export function noteAsking(chatId: string, questionId: string | null): void {
  if (questionId === null ? !asked.delete(chatId) : asked.get(chatId) === questionId) return
  if (questionId !== null) asked.set(chatId, questionId)
  publish()
}

/** Whether the composer asks a question in chat `chatId`. */
export const asking = (chatId: string): boolean => asked.has(chatId)

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } }
/** Re-renders when a chat starts or stops asking or carrying on. */
export const useCarryOn = (): number => useSyncExternalStore(subscribe, () => version)
