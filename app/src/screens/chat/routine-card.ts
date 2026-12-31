// What the chat's routine card says. The card is a snapshot of the routine as the agent made or changed it; once the
// routines list holds the routine, the card reads that instead (its name, schedule, next run and switch), so it never
// shows a switch that disagrees with the Routines page.
import type { RoutineCard, RoutineDef } from '../../agent/types'
import { fmtNextRun } from '../../lib/format'
import { display } from '../../state/display'
import { whenOf } from '../../state/derive'

export interface RoutineCardView {
  kicker: string
  name: string
  when: string
  /** What it does (the list's words once it holds the routine), or null when the card has none. Never `card.what`: on an older card that is the agent's instruction. */
  what: string | null
  /** What the agent was told, from the list alone: null when this viewer isn't sent it, or once it is deleted. */
  instruction: string | null
  /** The line under the schedule: the next run, "Paused" while the agent is paused, "Switched off", or nothing (deleted). */
  line: string | null
  status: 'on' | 'off' | 'deleted'
  /** The switch. Null while the list doesn't hold the routine yet, or once it is deleted. `allowed`: the person may flip it. */
  toggle: { on: boolean; turnsTo: boolean; allowed: boolean } | null
}

/** What the card reads of a routine in the list: the page's own routines and the demo's chat-made ones (no `need`). */
export type ListedRoutine = Pick<RoutineDef, 'name' | 'freq' | 'day' | 'time' | 'times' | 'next'> & { what?: string; instruction?: string; canManage?: boolean }

export function routineCardView(
  card: RoutineCard,
  from: { live: ListedRoutine | undefined; on: boolean | undefined; deleted: boolean; paused: boolean },
): RoutineCardView {
  const kicker = card.change === 'updated' ? 'Updated routine' : 'Created routine'
  const live = from.live
  const what = live?.what ?? card.description ?? null
  if (from.deleted) return { kicker, name: live?.name ?? card.name, when: whenOf(live ?? card), what, instruction: null, line: null, status: 'deleted', toggle: null }
  if (!live) {
    // A routine made in the person's own chat starts on. One saved off (made elsewhere, rewritten by someone else, or
    // paused) shows no next run until a person turns it on.
    const off = card.enabled === false
    return { kicker, name: card.name, when: whenOf(card), what, instruction: null, line: off ? 'Switched off' : fmtNextRun(card.next, display()), status: off ? 'off' : 'on', toggle: null }
  }
  // The routine's own setting: the agent's pause never moves the switch, it shows apart in the line.
  const on = from.on ?? true
  return {
    kicker, name: live.name, when: whenOf(live), what, instruction: live.instruction ?? null, status: on ? 'on' : 'off',
    line: !on ? 'Switched off' : from.paused ? 'Paused' : fmtNextRun(live.next, display()),
    toggle: { on, turnsTo: !on, allowed: live.canManage !== false },
  }
}
