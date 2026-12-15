// What a Today notice's button does: run the check again, open the Store check's panel, open Tools, or open one tool.
import { agent } from '../../agent'
import { useUi } from '../../state/store'
import { MORNING_CHECK, type CheckLine } from '../../state/today'
import type { NoticeFix } from '../../state/today-day'

export const viewRoutine = (): void => useUi.getState().go('routines', { routineOpen: MORNING_CHECK })

/**
 * Starts the check. Shown once the run is taken; a refused run has the agent's own notice instead (as Routines' Run
 * now). Today reads again at once, so the running check shows.
 */
export function runCheck(): Promise<void> {
  return agent.runRoutine(MORNING_CHECK).then(() => {
    void agent.refresh('problems')
    useUi.getState().showToast('The morning check is running now', { icon: 'play_arrow', ms: 4000 })
  })
}

export function runFix(fix: NonNullable<CheckLine['fix']> | NoticeFix): void {
  const { go, openTool } = useUi.getState()
  // The agent says why a run was refused.
  if (fix.kind === 'run') runCheck().catch(() => {})
  else if (fix.kind === 'routine') viewRoutine()
  else if (fix.kind === 'tool') openTool(fix.key)
  else go('apps')
}
