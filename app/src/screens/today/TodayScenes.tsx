// Today's scenes on a computer: what stands in the page's middle when there are no finding cards (checking, the clear
// day, all handled, day one, a check that stopped, the store disconnected, couldn't load), and what each puts on the
// header's right. Today.tsx draws the frame round them (header, the composer at the foot, the lift while it's open).
// Until the scenes land this shows Today's no-card content as it was, and nothing on the header's right.
import type { TodaySummary } from '../../../shared/contract/today'
import type { Display } from '../../lib/format'
import type { FIRST_DAY_LISTS } from '../../state/derive'
import { stepsLeft, type SetupStep, type TodayKind } from '../../state/today'
import { FinishSetup, NoCardsContent } from './NoCards'

/** What a scene is given: the state it stands for and what it can do. */
export interface SceneProps {
  kind: Exclude<TodayKind, 'cards'>
  /** The list whose read failed, for `error`. */
  failing: typeof FIRST_DAY_LISTS[number] | null
  steps: SetupStep[]
  connects: boolean
  setupHidden: boolean
  onHideSetup: () => void
  onShowSetup: () => void
  summary: TodaySummary | null
  now: number
  d: Display
  /** Puts a question in the composer and opens it, for the person to send. */
  onCompose: (question: string) => void
}

/** The page's middle with no finding cards. */
export function TodayScene(p: SceneProps) {
  return (
    <div data-today-scene={p.kind} className="flex flex-col items-center">
      {p.kind === 'setup' && p.setupHidden && <FinishSetup left={stepsLeft(p.steps)} onShow={p.onShowSetup} />}
      <div className="w-full">
        <NoCardsContent kind={p.kind} failing={p.failing} steps={p.steps} connects={p.connects} setupHidden={p.setupHidden} onHide={p.onHideSetup} summary={p.summary} now={p.now} d={p.d} />
      </div>
    </div>
  )
}

/** What the scene puts on the header's right (a figure and its ring), or nothing. */
export function TodaySceneSide(props: SceneProps) {
  void props
  return null
}
