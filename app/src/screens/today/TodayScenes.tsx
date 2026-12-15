// Today's scenes on a computer: what stands in the page's middle when there are no finding cards (checking, the clear
// day, all handled, day one, a check that stopped, the store disconnected, couldn't load), and what each puts on the
// header's right. Today.tsx draws the frame round them (the header, the composer at the foot, the lift while it's open).
// The scenes load on demand (scenes/Body.tsx), outside Today's first-load budget: a day with cards never needs them, and
// until they're in the middle and the header's right stay empty for that moment.
import { lazy, Suspense } from 'react'
import type { TodaySummary } from '../../../shared/contract/today'
import type { Display } from '../../lib/format'
import type { FIRST_DAY_LISTS } from '../../state/derive'
import type { SceneName, SetupStep, TodayKind } from '../../state/today'
import type { HandledCard } from '../../state/today-day'

/** What a scene is given: the state it stands for and what it can do. */
export interface SceneProps {
  kind: Exclude<TodayKind, 'cards'>
  scene: SceneName
  /** The list whose read failed, for `error`. */
  failing: typeof FIRST_DAY_LISTS[number] | null
  steps: SetupStep[]
  connects: boolean
  /** An admin: gets the fixes a member can only ask for. */
  admin: boolean
  setupHidden: boolean
  onHideSetup: () => void
  onShowSetup: () => void
  summary: TodaySummary | null
  now: number
  d: Display
  /** Puts a question in the composer and opens it, for the person to send. */
  onCompose: (question: string) => void
}

const SceneBody = lazy(() => import('./scenes/Body').then(m => ({ default: m.SceneBody })))
const HandledList = lazy(() => import('./scenes/Body').then(m => ({ default: m.Handled })))
const SceneSide = lazy(() => import('./scenes/Body').then(m => ({ default: m.SceneSide })))

/** The page's middle with no finding cards. */
export function TodayScene(p: SceneProps) {
  return <Suspense fallback={null}><SceneBody {...p} /></Suspense>
}

/** What the scene puts on the header's right (a figure and its ring), or nothing. */
export function TodaySceneSide(p: SceneProps) {
  return <Suspense fallback={null}><SceneSide {...p} /></Suspense>
}

/** The day's handled cards as a list, once none is left to do. */
export function TodayHandledList(p: { handled: HandledCard[]; back: HandledCard[]; next: string | null; d: Display; onShow: () => void }) {
  return <Suspense fallback={null}><HandledList {...p} /></Suspense>
}
