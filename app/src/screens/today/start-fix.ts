// Starting a Today card's fix: one press or many make one task, which opens once the server has it. A refusal is kept by
// card, for the card to say, until the next press.
import { create } from 'zustand'
import { AgentError } from '../../agent/types'
import { agent } from '../../agent'
import type { TodayFix } from '../../../shared/contract/today'
import { NOT_FOUND, RATE_LIMITED, REASON } from '../../../shared/contract/error-codes'
import { activeMode } from '../../state/derive'
import { useUi } from '../../state/store'

interface Starts {
  /** The cards whose start is on its way. */
  going: Readonly<Record<string, true>>
  /** Why a card's last start was refused. */
  refused: Readonly<Record<string, string>>
}
export const useFixStarts = create<Starts>(() => ({ going: {}, refused: {} }))

const without = <T>(all: Readonly<Record<string, T>>, id: string) => Object.fromEntries(Object.entries(all).filter(([k]) => k !== id))

/** Why it didn't start, in the person's words. */
export function refusalText(e: unknown, nameOf: (memberId: string) => string): string {
  if (!(e instanceof AgentError)) return 'Something went wrong. Try again.'
  if (e.code === 'conflict' && e.current) return `${nameOf((e.current as unknown as TodayFix).by)} started on this first.`
  switch (e.reason) {
    case REASON.paused: return "Your Inhouse agent is paused, so it can't start until an admin resumes it."
    case REASON.modelOff: return 'Your team turned this model off. Pick another below and try again.'
    case REASON.draining: return 'Inhouse is restarting. Try again in a minute.'
    case REASON.waitingAnswer: return 'Its task is waiting for an answer from you first.'
    default: break // No reason with words of its own: the code says why, below.
  }
  if (e.code === NOT_FOUND) return "This card isn't on Today any more."
  if (e.code === RATE_LIMITED) return 'Too many tasks at once. Try again in a minute.'
  if (e.code === 'unavailable') return "It couldn't start. Try again in a moment."
  return e.message
}

export async function startFix(cardId: string, nameOf: (memberId: string) => string): Promise<void> {
  if (useFixStarts.getState().going[cardId]) return
  const model = activeMode(agent.read(), agent.getSnapshot().settings, useUi.getState().modelSel)
  useFixStarts.setState(s => ({ going: { ...s.going, [cardId]: true }, refused: without(s.refused, cardId) }))
  try {
    if (!model) throw new AgentError('invalid', 'No model is on. An admin can turn one on in Settings.')
    const { taskId } = await agent.startFix(cardId, model.id)
    // Someone who has moved on isn't pulled away: the card opens it when they're back.
    const ui = useUi.getState()
    if (ui.page === 'today') ui.openChat(taskId)
  } catch (e) {
    console.warn('Inhouse: the fix did not start.', e)
    const text = refusalText(e, nameOf)
    // The card shows a teammate's fix from now on, so who was first is said beside it, not in its place.
    if (e instanceof AgentError && e.code === 'conflict' && e.current) useUi.getState().showToast(text, { icon: 'person' })
    else useFixStarts.setState(s => ({ refused: { ...s.refused, [cardId]: text } }))
  } finally {
    useFixStarts.setState(s => ({ going: without(s.going, cardId) }))
  }
}
