// Routines: the jobs the agent runs on a schedule, and a Run now.
import { z } from 'zod'
import { ClockTimeSchema, InstantSchema, StageIndexSchema } from './common.ts'

export const RoutineDefSchema = z.strictObject({
  /** The agent's own id for the routine: stable, and what runRoutine, deleteRoutine and restoreRoutine take. */
  id: z.string(),
  name: z.string(),
  what: z.string(),
  /** 'Daily', 'Weekdays', 'Weekly' (`day` lists the days) or 'Monthly' (`day` is "5th" or "last day"); any other text is shown as it is. */
  freq: z.string(),
  day: z.string(),
  /** The time of day it runs, in the brand's time zone: the earliest, when it runs more than once a day. */
  time: ClockTimeSchema,
  /** All its times of day, earliest first (2 to 6), only when it runs more than once a day. */
  times: z.array(ClockTimeSchema).min(2).max(6).optional(),
  /** When it runs next. */
  next: InstantSchema,
  need: StageIndexSchema,
  money: z.boolean().optional(),
  /**
   * Its last run: when, and what it found ("found 6 things"). `summary`: a team routine's run in fixed words ("Sent 1
   * notice"), only for a viewer who may read that run's chat.
   */
  last: z.object({ at: InstantSchema, result: z.string(), summary: z.string().min(1).optional() }).optional(),
  /** Made in a sample chat (the stuck orders chat): listed only from the stage it needs, since below it the chat couldn't make it. */
  inChat: z.boolean().optional(),
  /** Who made it, as shown ("Inhouse", a member's name). Absent: the panel leaves its "Made by" line out. */
  by: z.string().optional(),
  /** Whether the signed-in person may switch, run or delete it. Absent means yes (the demo, and a server that doesn't say). */
  canManage: z.boolean().optional(),
  /** Revision of this routine (a switch, a delete or a restore bumps it): a write sends it back as `ifRev`. */
  rev: z.number().int().min(1),
})
export type RoutineDef = z.infer<typeof RoutineDefSchema>

/** One Run now. `routine` is the routine's `id`; `at` is when; `trace` is the run's steps when the agent has them; `result` is what the run found, when the agent says. */
export const RoutineRunSchema = z.object({ routine: z.string(), at: InstantSchema, trace: z.string().optional(), result: z.string().optional() })
export type RoutineRun = z.infer<typeof RoutineRunSchema>
