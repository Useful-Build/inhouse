// One read of route 140 for every card asking at once (the cards a thread mounts together, the cards a live notice wakes):
// each read makes the server check every wait, so cards that ask together share it.
import { agent } from '../../agent'
import type { Question } from '../../agent/types'

let reading: Promise<Question[]> | null = null
export const openQuestions = (): Promise<Question[]> => (reading ??= agent.questions().finally(() => { reading = null }))
