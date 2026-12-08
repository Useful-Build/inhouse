// One read of the open questions (route 140) and one of the open actions (route 120) for every caller asking at once:
// the cards a thread mounts together, and every card and list a live notice wakes, share it. A caller that asks while an
// older read is out gets one more read after it (shared by everyone asking meanwhile), so a question asked or a card
// changed mid-read is never answered from the older read.
import { agent } from '../../agent'
import type { ActionCard, Question } from '../../agent/types'
import { OPEN_STATES } from '../chat/ask-card'

function shared<T>(read: () => Promise<T>): () => Promise<T> {
  let reading: Promise<T> | null = null
  // The read out started in this task: a caller now asks after the same change, so it joins.
  let joinable = false
  let again: Promise<T> | null = null
  const start = (): Promise<T> => {
    joinable = true
    queueMicrotask(() => { joinable = false })
    const r = read().finally(() => { if (reading === r) reading = null })
    reading = r
    return r
  }
  return () => {
    if (reading === null) return start()
    if (joinable) return reading
    again ??= reading.then(() => undefined, () => undefined).then(() => { again = null; return start() })
    return again
  }
}

export const openQuestions: () => Promise<Question[]> = shared(() => agent.questions())
export const openActions: () => Promise<ActionCard[]> = shared(() => agent.actions({ states: OPEN_STATES }))
