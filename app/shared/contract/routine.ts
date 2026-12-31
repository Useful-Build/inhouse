// Routines: the jobs the agent runs on a schedule, and a Run now.
import { z } from 'zod'
import { ClockTimeSchema, InstantSchema, StageIndexSchema } from './common.ts'

/**
 * The open question a run asked: whether it's the viewer's to answer, else who it waits on (a member's name, or `admins`
 * for any Admin). Never the question or an answer.
 */
export const RoutineOpenQuestionSchema = z.object({ isSelf: z.boolean(), waitingOn: z.string().min(1).optional(), admins: z.literal(true).optional() })
export type RoutineOpenQuestion = z.infer<typeof RoutineOpenQuestionSchema>

export const RoutineDefSchema = z.strictObject({
  /** The agent's own id for the routine: stable, and what runRoutine, deleteRoutine and restoreRoutine take. */
  id: z.string(),
  name: z.string(),
  /** What it does, in plain words for a person. Empty when nobody wrote it: its name and schedule say it alone. Never the instruction. */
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
   * Its last run: when, what it found ("found 6 things") and what its steps did. `summary`: a team routine's run in
   * fixed words ("Sent 1 notice"), only for a viewer who may read that run's chat; `privateTo` for any other viewer of
   * a run that started. `tools` and `write` come from the last finished run's steps, only for a viewer who may read it:
   * the tool keys its steps called (a built-in key, a connection's `mcp:<slug>`, or `slack`) and what it changed. A run
   * waiting on an answer also says who it waits on, for everyone, never its question or answer.
   */
  last: z.object({
    at: InstantSchema, result: z.string(), summary: z.string().min(1).optional(),
    /** A run that started and only its maker reads: the maker's name, for "Private to Sam". */
    privateTo: z.string().min(1).optional(),
    /** The tools its last finished run called, as the keys whose logos the row shows: a built-in key, `mcp:<slug>`, or `slack`. */
    tools: z.array(z.string().min(1)).optional(),
    /** What its last finished run changed: a post to Slack or another tool write; absent when it only read. */
    write: z.enum(['slack', 'tools']).optional(),
    /** Its last finished run's open question, who it waits on; never its words. */
    openQuestion: RoutineOpenQuestionSchema.optional(),
  }).optional(),
  /**
   * Its newest run, when that one never finished (it missed its time, couldn't start or stopped with no end): when, and
   * what became of it in plain words. `last` stays the last run that did finish.
   */
  notRun: z.object({ at: InstantSchema, result: z.string() }).optional(),
  /** Made in a sample chat (the stuck orders chat): listed only from the stage it needs, since below it the chat couldn't make it. */
  inChat: z.boolean().optional(),
  /** Who made it, as shown ("Inhouse", a member's name). Absent: the panel leaves its "Made by" line out. */
  by: z.string().optional(),
  /** Set up by Inhouse (a system routine, such as the store check): listed apart, under Built-in checks. */
  builtIn: z.literal(true).optional(),
  /**
   * The weekdays its later times run on, only when that differs from its own days (bit 0 Monday ... bit 6 Sunday), so
   * the schedule reads "7:30 AM daily · 11:30 AM, 2:00 PM, 6:00 PM weekdays".
   */
  moreDaysMask: z.number().int().min(1).max(127).optional(),
  /** Whether a run of it has drafted an action for approval. Absent reads as no: a built-in check never drafts. */
  drafts: z.boolean().optional(),
  /**
   * It may use its maker's own sign-ins, so only the maker reads its runs: the maker's name and the tools they signed in
   * to themselves (their names only; empty when none can be named).
   */
  personal: z.object({ by: z.string(), tools: z.array(z.string()) }).optional(),
  /** Whether the signed-in person may switch, run or delete it. Absent means yes (the demo, and a server that doesn't say). */
  canManage: z.boolean().optional(),
  /**
   * A live team routine's whole instruction, as stored: what the agent is told on each run. Only for whoever may manage
   * it (its maker or an Admin); missing for anyone else.
   */
  instruction: z.string().optional(),
  /** Revision of this routine (a switch, a delete or a restore bumps it): a write sends it back as `ifRev`. */
  rev: z.number().int().min(1),
})
export type RoutineDef = z.infer<typeof RoutineDefSchema>

/** One Run now. `routine` is the routine's `id`; `at` is when; `trace` is the run's steps when the agent has them; `result` is what the run found, when the agent says. */
export const RoutineRunSchema = z.object({ routine: z.string(), at: InstantSchema, trace: z.string().optional(), result: z.string().optional() })
export type RoutineRun = z.infer<typeof RoutineRunSchema>
