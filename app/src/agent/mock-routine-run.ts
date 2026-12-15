// The routine run a sample approval card was asked in (actions.json `routineRun`), as the card names it: "From Held orders
// check, today 7:35 AM", linking to the run's report. Loaded with the demo's actions, outside Today's first load.
import type { ActionCard } from './types'
import { routineIdOf, sampleRuns } from './data'

/** A sample run by its routine's name and its place in routines.json. */
export interface SampleRunRef { routine: string; run: number }

/** A run that isn't in the sample, or that has no report to open, fails loud. */
export function routineRunOf({ routine, run }: SampleRunRef): NonNullable<ActionCard['routineRun']> {
  const r = sampleRuns[routine]?.[run]
  if (r?.chatId === undefined) throw new Error(`Sample data: a card names run ${run} of "${routine}", which has no report.`)
  return { routineId: routineIdOf(routine), routineName: routine, runChatId: r.chatId, runAt: r.at }
}
