// Routes 52 to 56, 68 and 194: the Routines page over HTTP. Request and
// response schemas, strict, parsed at the boundary both ways. A routine as the page shows it is `RoutineDef`
// (./routine.ts); a Run now's answer is `RoutineRun`; a routine's own recent runs are `RoutineRunHistory`.
import { z } from 'zod'
import { ActionCardSchema } from './actions.ts'
import { InstantSchema } from './common.ts'
import { ChatIdSchema } from './chat-ids.ts'
import { StoredMessageSchema } from './chats.ts'
import { CursorSchema } from './paging.ts'
import { TurnFileSchema } from './runs.ts'
import { ROUTINE_RUNS_MAX, ROUTINE_RUN_OUTCOMES } from './keys.ts'
import { RoutineDefSchema, RoutineOpenQuestionSchema } from './routine.ts'

/**
 * A Run now's client key: the turn key's shape with no `.`, so the run's slot key (`now|<routineId>|<clientKey>`) and its
 * end task id round-trip (server/routines/keys.ts `endTaskId` writes `|` as `.`). The server's `CLIENT_KEY` is this.
 */
export const ROUTINE_CLIENT_KEY = /^[A-Za-z0-9_-]{8,64}$/

/**
 * Route 52, `GET /api/routines`: the routines not deleted, and the deleted ones (for Undo), newest first. `enabled`: each
 * listed routine's switch by its id (the client keeps it as the `r:<id>` toggle). `purged`: the ids of the routines removed
 * for good, listed nowhere else; missing from a server older than it, which has none.
 */
export const RoutinesListSchema = z.strictObject({
  routines: z.array(RoutineDefSchema),
  deleted: z.array(RoutineDefSchema),
  enabled: z.record(z.string(), z.boolean()),
  purged: z.array(z.string()).default([]),
})
export type RoutinesList = z.infer<typeof RoutinesListSchema>

/**
 * What routes 53, 55, 56 and 194 answer (and a 409's `current`): the routine as it is now, and whether it's switched on (so a
 * refused switch can show the server's value).
 */
export const RoutineStateSchema = z.strictObject({ routine: RoutineDefSchema, enabled: z.boolean() })
export type RoutineState = z.infer<typeof RoutineStateSchema>

/** Route 53, `PUT /api/routines/:id/enabled`: on or off, against the routine's `rev`. Answers `RoutineState`. */
export const RoutineEnabledInputSchema = z.strictObject({ on: z.boolean(), ifRev: z.number().int().min(1) })

/** Route 54, `POST /api/routines/:id/run`: a Run now, idempotent by `clientKey`. Answers `RoutineRun` (no trace yet). */
export const RoutineRunInputSchema = z.strictObject({ clientKey: z.string().regex(ROUTINE_CLIENT_KEY) })

/** Routes 55, 56 and 194, `POST /api/routines/:id/delete`, `/restore` and `/purge`: against the routine's `rev`. Answer `RoutineState`. */
export const RoutineRevInputSchema = z.strictObject({ ifRev: z.number().int().min(1) })

/**
 * How a run went, in the panel's closed list: `running` (waiting to start or under way), `done`, `failed` (it stopped
 * before it finished, or couldn't start) and `skipped` (it missed its time, or wasn't due to run: off, or the agent
 * paused; a run skipped for its stage still reads that way).
 */
export const RoutineRunOutcomeSchema = z.enum(ROUTINE_RUN_OUTCOMES)
export type RoutineRunOutcome = z.infer<typeof RoutineRunOutcomeSchema>

/**
 * One run of a routine as its panel lists it, for people who run a brand: when, how it went and one plain line. No run
 * ids, timings, costs or model detail. `manual` is a Run now. `trace` opens the run's steps (route 33) behind the panel's
 * Steps link and is never shown.
 */
export const RoutineHistoryRunSchema = z.strictObject({
  at: InstantSchema,
  outcome: RoutineRunOutcomeSchema,
  result: z.string().min(1),
  manual: z.boolean(),
  trace: z.string().min(1).optional(),
  /**
   * The run's own chat, once it started: what it wrote, read-only, through route 175 by anyone who may read the
   * routines (the team's, not one person's; nobody sends in it, and it's in no one's chat list).
   */
  chatId: ChatIdSchema.optional(),
  /** A team routine's run in fixed words ("Sent 1 notice"), only beside its `chatId`: for a viewer who may read the run. */
  summary: z.string().min(1).optional(),
  /** How long it took, from its start to its end, only beside its `chatId`. */
  durationMs: z.number().int().min(0).optional(),
  /**
   * It ended with nothing sent, drafted, asked or saved, only beside its `chatId`: never for a run the viewer may not
   * read, since folding those away would tell that they were quiet.
   */
  quiet: z.literal(true).optional(),
  /** A run that started and only its maker reads (it may use their own sign-ins): the maker's name, for "Private to Sam". */
  privateTo: z.string().min(1).optional(),
  /**
   * The run asked a question nobody has answered yet: whether it's the viewer's to answer, else who it waits on (a
   * member's name, or `admins` for any Admin). Never the question or an answer.
   */
  openQuestion: RoutineOpenQuestionSchema.optional(),
})
export type RoutineHistoryRun = z.infer<typeof RoutineHistoryRunSchema>

/** Route 86, `GET /api/routines/:id/runs`: the routine's own recent runs, newest first, at most `ROUTINE_RUNS_MAX`. */
export const RoutineRunHistorySchema = z.strictObject({ runs: z.array(RoutineHistoryRunSchema).max(ROUTINE_RUNS_MAX) })
export type RoutineRunHistory = z.infer<typeof RoutineRunHistorySchema>

/**
 * Route 175, `GET /api/routines/:id/runs/:chatId?cursor`: a run's chat as it stands, a page of its history newest first
 * and the files its turns saved (route 24's page without the chat's own record or runs). Read-only.
 */
export const RoutineRunChatSchema = z.strictObject({
  messages: z.array(StoredMessageSchema),
  files: z.array(TurnFileSchema),
  nextCursor: CursorSchema.nullable(),
  /**
   * The approval cards the run asked for, newest first, those the reader may see (as on Approvals). The server always
   * sends it; absent reads as none, so a tab reading a server from before it (a rollback) still opens the run.
   */
  approvals: z.array(ActionCardSchema).optional(),
  /** The run's routine, only once it's deleted: its name, since the routines list may not hold it any more. */
  deletedRoutine: z.strictObject({ name: z.string() }).optional(),
})
export type RoutineRunChat = z.infer<typeof RoutineRunChatSchema>
