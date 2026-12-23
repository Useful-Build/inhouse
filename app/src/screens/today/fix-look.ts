// What a Today card says about its problem's fix and what its dock offers, worked out from what the server said (the open
// fix, who it waits on, the counted line, what the button can do) and nothing else. Pure: FixCard.tsx draws it.
import type { TodayCan, TodayFix } from '../../../shared/contract/today'

type Step = Extract<TodayCan, { step: unknown }>['step']
/** The dock's main answer: start it (or again), open the person's own task, take the missing step, or answer in Approvals. */
export type FixMain =
  | { kind: 'start'; label: string }
  | { kind: 'open'; label: string; taskId: string }
  | { kind: 'step'; step: Step }
  | { kind: 'approvals'; label: string }

export interface FixLook {
  mark: 'dots' | 'person' | 'check_circle' | 'error' | 'lock' | 'spark'
  text: string
  main: FixMain | null
  /** The person's own task, as a quiet answer beside the main one. */
  open: string | null
  /** Whether the card can still be put off or called no problem. With a fix running, Done alone takes it off Today. */
  putOff: boolean
}

const WAITS = { starter: 'their answer', admin: "an admin's answer" } as const

/** The way past what's missing, only where this person can take it. */
const stepMain = (can: TodayCan | undefined): FixMain | null => (can && 'step' in can && can.step.by === 'you' ? { kind: 'step', step: can.step } : null)

function fixLook(fix: TodayFix, can: TodayCan | undefined, who: { mine: boolean; name: string; admin: boolean }): FixLook {
  const { mine, name } = who
  const { taskId } = fix
  const words = (...s: (string | undefined)[]) => s.filter(Boolean).join(' ')
  if (fix.state === 'stopped') {
    const setup = can && 'step' in can ? can.step.text : undefined
    return {
      mark: 'error', open: taskId, putOff: true,
      text: words(mine ? undefined : `${name} started this.`, fix.result?.line ?? (mine ? 'Your Inhouse agent stopped without proposing a change.' : 'It stopped without proposing a change.'), setup),
      main: setup === undefined ? { kind: 'start', label: 'Try again' } : stepMain(can),
    }
  }
  // No failure: the agent said what it found, in the task. The person says what the problem is now.
  if (fix.state === 'answered') {
    return {
      mark: 'check_circle', open: taskId, putOff: true, main: null,
      text: mine ? 'Your Inhouse agent answered in its task. Nothing was changed.' : `${name} started this. Your Inhouse agent answered in their task. Nothing was changed.`,
    }
  }
  if (fix.state === 'working') {
    return { mark: mine ? 'dots' : 'person', text: words(mine ? 'Your Inhouse agent is working on it.' : `${name} is on it.`, fix.result?.line), main: null, open: taskId, putOff: false }
  }
  const by = fix.waitingFor === undefined ? 'an answer' : mine && fix.waitingFor === 'starter' ? 'your answer' : WAITS[fix.waitingFor]
  const yours = mine && fix.waitingFor === 'starter' && taskId !== null
  return {
    mark: mine ? 'check_circle' : 'person', putOff: false, open: yours ? null : taskId,
    text: words(mine ? undefined : `${name} is on it.`, `It's waiting for ${by}.`, fix.result?.line),
    // Whatever waits on an Admin is in Approvals, for every Admin.
    main: yours ? { kind: 'open', label: 'Review the fix', taskId } : !mine && who.admin && fix.waitingFor === 'admin' ? { kind: 'approvals', label: 'Open Approvals' } : null,
  }
}

/** Null: no fix, and nothing known about what a button could do, so the card is as it was before fixes. */
export function lookOf(o: { fix: TodayFix | undefined; can: TodayCan | undefined; next: string; meId: string; name: string; admin: boolean }): FixLook | null {
  const { fix, can, next } = o
  if (fix) return fixLook(fix, can, { mine: fix.by === o.meId, name: o.name, admin: o.admin })
  if (can === undefined) return null
  // Something is missing first: the step says what.
  if ('step' in can) return { mark: 'lock', text: can.step.text, main: stepMain(can), open: null, putOff: true }
  switch (can.mode) {
    case 'agent': return { mark: 'spark', text: can.text ?? next, main: { kind: 'start', label: can.label }, open: null, putOff: true }
    case 'guide': return { mark: 'spark', text: `${next.replace(/\.$/, '')}. I'll prepare it and walk you through it.`, main: { kind: 'start', label: can.label }, open: null, putOff: true }
  }
}

/** The step's button: what it opens is the tool's page, or What the agent can do for a change an Admin hasn't allowed. */
export const stepLabel = (step: Step, tool: string): string =>
  step.key === 'allow' ? 'Open settings' : step.key === 'connect' ? `Connect ${tool}` : step.key === 'reconnect' ? `Reconnect ${tool}` : `Open ${tool}`
