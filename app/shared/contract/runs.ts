// The contract for chat runs, turns and socket frames. Names are prefixed (`Chat…`,
// `Turn…`, `Send…`) so `export *` from contract/index.ts can't clash; the trace stays `TraceSchema` in trace.ts.
import { z } from 'zod'
import { ContainerMarks, KEPT_FRESH_WHYS, McpDown, PROMPT_MAX_CHARS, RunBoot, RunTiming, SPARE_WHYS, SdkEnd, SessionExit, StoreCalls } from '../protocol/index.ts'
import { AgentErrorCodeSchema, InstantSchema, MoneySchema } from './common.ts'
import { MessagePartSchema } from './chat.ts'
import { ChatIdSchema, FileIdSchema, MessageIdSchema, RunIdSchema, StepIdSchema, TurnIdSchema } from './chat-ids.ts'
import { AttachmentRefSchema, FileRefusalReasonSchema } from './attachments.ts'
import { CallImagesSchema, MadeImageSchema } from './images.ts'
import { MemberIdSchema } from './members.ts'
import { CreateChatInputSchema, SendPrioritySchema } from './requests.ts'
import { JobEndCauseSchema, JobIdSchema, JobOutcomeSchema } from './jobs.ts'
import { ActionIdSchema, ActionStateSchema } from './actions.ts'
import { QuestionIdSchema, QuestionStateSchema } from './questions.ts'
import { TOOLS_OFF_MAX, ToolAccountIdSchema } from './connections.ts'
import { HELPER_NAME_MAX_CHARS, HELPER_REASON_MAX_CHARS, HELPER_SUMMARY_MAX_CHARS, HelperIdSchema, HelperWorkSchema } from './trace.ts'

export { FileIdSchema, MessageIdSchema, RunIdSchema, StepIdSchema, TurnIdSchema }

// ---------- the socket's frames ----------

/**
 * The chat socket's protocol version (the browser's `?v=`), separate from the Worker-runner protocol's. v2 (the speed
 * milestone) adds the `live` message: a v2 socket gets the answer's words as they are written and the run's real state,
 * a v1 socket never does. A stored frame is the same in both, stamped with the socket's own version.
 */
export const CHAT_PROTOCOL_VERSION = 2
export const CHAT_PROTOCOL_ACCEPTED: readonly number[] = [2, 1]
/** The first chat version whose socket gets `live` messages. */
export const LIVE_FRAMES_VERSION = 2
/** The first chat version whose browser sends `prepare` (a new chat's session started ahead, `SESSION_PRESTART`). */
export const PREPARE_VERSION = 2
/** Whether this build reads frames of version `v`. */
export const acceptsChatVersion = (v: number): boolean => CHAT_PROTOCOL_ACCEPTED.includes(v)

/**
 * A frame as it travels: parsed first, before its event (version-first decode). A frame whose `v` isn't accepted asks
 * for a reload; an accepted `v` whose event doesn't parse advances `seq` and is skipped (logged once).
 */
export const ChatFrameEnvelopeSchema = z.object({
  v: z.number().int(),
  chatId: ChatIdSchema,
  runId: RunIdSchema,
  seq: z.number().int().min(1),
  at: InstantSchema,
  event: z.unknown(),
})
export type ChatFrameEnvelope = z.infer<typeof ChatFrameEnvelopeSchema>

/** Why a turn failed. `budget_busy`, `max_turns` and `turn_budget` are the chat's own; the rest the runner's or the pool's. */
export const TurnFailureSchema = z.enum([
  'session_crashed', 'protocol', 'store', 'files', 'timeout', 'sdk_error', 'max_turns', 'turn_budget', 'cap_reached',
  // No monthly spending limit is set, which is not the same as one reached.
  'no_limit',
  'budget_busy', 'pool_full', 'unknown',
  // The turn's model was switched off (or lost its price) while the turn waited (rechecked at start).
  'model_off',
  // The run was asked for structured output and has none it can give (the runner's reason is mapped to this).
  'structured_output',
  // A job's turn the job's budget can't take a start hold for.
  'job_budget',
])
export type TurnFailure = z.infer<typeof TurnFailureSchema>

/** Why a turn that never ran was cancelled. */
export const CancelWhySchema = z.enum(['paused', 'removed', 'deleted', 'cap_reached', 'no_limit', 'pool_full', 'session_unusable',
  // A job's turn its budget refused at the start.
  'job_budget',
  // It waited in a task the person stopped at another turn: that turn's end says so.
  'stopped'])
export type CancelWhy = z.infer<typeof CancelWhySchema>

/**
 * Who wrote a turn the person didn't type: a job's continuation, an action's result, a question's
 * answer, a check-back the agent set or a fix started from a Today card. Absent on a person's own message, so the screen never shows a server message as theirs.
 */
export const TurnSourceSchema = z.enum(['job', 'action', 'question', 'check_back', 'fix'])
export type TurnSource = z.infer<typeof TurnSourceSchema>

/**
 * A file a turn saved: its live `file` event, and a stored chat's history page (`ChatPageSchema.files`), name it the same
 * way, so a reload shows the same chips the live answer did.
 */
export const TurnFileSchema = z.object({
  turnId: TurnIdSchema, fileId: FileIdSchema, name: z.string(), bytes: z.number().int().min(0), contentType: z.string(),
  /**
   * A deck's PDF preview (served by route 174): its page count, 0 when none could be made. Absent while the runner
   * hasn't said: a live turn's preview is still coming (a `file.preview` event follows), an ended turn's never came.
   */
  previewPages: z.number().int().min(0).optional(),
  /** A workbook's sheets or a PDF's pages, counted when the file was saved; absent when that couldn't tell. */
  parts: z.number().int().min(1).optional(),
  /** A picture an image model made. */
  image: MadeImageSchema.optional(),
  /** The size of a picture no image model made, once the agent chose it as a result (`image` holds a made one's own). */
  pixels: z.object({ width: MadeImageSchema.shape.width.unwrap(), height: MadeImageSchema.shape.height.unwrap() }).optional(),
  /** What the agent chose of its answer's pictures: 1 and up is a result and its place, 0 a draft. Absent: never chosen, so it's shown. */
  pick: z.number().int().min(0).optional(),
  /** It's in the Library's trash: its answer says so in place of it, until a restore. A live `file` event never has it. */
  deleted: z.literal(true).optional(),
})
export type TurnFile = z.infer<typeof TurnFileSchema>

// ---------- the turn's timing record ----------

const Ms = z.number().int().min(0)

/** The start chain's steps, in order (`turn.live` carries each as `inhouse.t.<step>_ms`). */
export const START_STEPS = ['files', 'model_check', 'prompt', 'facts', 'notes', 'actions', 'reserve', 'skills', 'mint', 'place', 'place_queue'] as const
export type StartStep = (typeof START_STEPS)[number]

/** How one runner answered an admission (the Runner's own word, runner.ts `AdmitResult`), or `no_answer`: the call to its object failed. */
export const ADMIT_ANSWERS = [
  'accepted', 'session_pool_exhausted', 'session_folder_parked', 'chat_live', 'run_live', 'placement_error', 'rejected', 'unavailable', 'ambiguous',
  'protocol_none', 'no_answer',
] as const
export type AdmitAnswer = (typeof ADMIT_ANSWERS)[number]
/** How a placement ended (`RunnerPoolPort.place`). */
export const PLACE_OUTCOMES = ['admitted', 'queued', 'ambiguous', 'pool_full', 'files', 'draining', 'rejected'] as const
/** Why a placement queued the turn: other turns wait ahead of it, no runner could take it, or its chat is still live on the runner. */
export const PLACE_QUEUED_WHYS = ['behind', 'no_runner', 'chat_live'] as const
export type PlaceQueuedWhy = (typeof PLACE_QUEUED_WHYS)[number]
/** The most placements one record lists (past it the newest takes the last place), and the most runners one placement lists (the rest go unlisted). */
export const TIMING_PLACEMENTS_MAX = 8
/**
 * One runner asked in a placement: its index (`runner-<n>`), its answer and how long the admission took. `cold`: the pool
 * took it for asleep or starting, so the admission waited on a container start. `why`: a failed start's reason, the
 * Runner's own fixed words or a platform exit code (runner.ts `reasonOf`), never content.
 */
export const PlaceTrySchema = z.object({ runner: z.number().int().min(0), answer: z.enum(ADMIT_ANSWERS), ms: z.number().int().min(0), cold: z.boolean(), why: z.string().max(120).optional() })
export type PlaceTry = z.infer<typeof PlaceTrySchema>

/** One model call's checks before it was sent, in ms, and the `max_tokens` it asked for before any clamp. */
export const ModelCallTimingSchema = z.object({
  token_ms: Ms, settings_ms: Ms, count_ms: Ms, room_ms: Ms, admit_ms: Ms, confirm_ms: Ms, asked_max_tokens: Ms,
})
export type ModelCallTiming = z.infer<typeof ModelCallTimingSchema>
/** The most model calls one record lists (a turn that makes more is a runaway; its first ones tell the story). */
export const TIMING_CALLS_MAX = 100

/**
 * Why the server ended a turn as `session_crashed` without the runner's end: its container exited (`container_exited`), the
 * runner said twice, 30 s apart, that it doesn't hold the turn (`runner_lost`), the runner was unreachable with its
 * container gone (`runner_unreachable`), a start never settled within the turn's life (`start_deadline`), or the turn
 * was placed again too often (`requeues`).
 */
export const WorkerEndSchema = z.enum(['container_exited', 'runner_lost', 'runner_unreachable', 'start_deadline', 'requeues'])
export type WorkerEnd = z.infer<typeof WorkerEndSchema>

/**
 * What became of a chat's `prepare` (the page's signal, `SESSION_PRESTART`) as the Worker handled it, one code each:
 * `off` the switch was off, `rate_limited` the chat had one under 30 s ago or the person's signals were spent, `refused` the chat had a turn
 * admitted already (the first send beat the signal), was deleted, or another person's, `busy` the object was paused or
 * draining, `model_off` the composer's model can't be used, `unbuildable` the launch couldn't be built, `no_runner` no
 * running container was free (or a drain or a queue), `not_running` / `protocol` / `no_route` the container wasn't
 * running, at the version, or had no spare route, `full` / `chat_busy` / `stopping` the runner refused, `started` the
 * runner took the spare to set up, `failed` the ask threw.
 */
export const PRESTART_OUTCOMES = ['off', 'rate_limited', 'refused', 'busy', 'model_off', 'unbuildable', 'no_runner', 'not_running', 'protocol', 'no_route', 'full', 'chat_busy', 'stopping', 'started', 'failed'] as const
/** On a turn's start (`TurnTiming.prestart`): that, or `in_flight` (the signal was still being handled), or `none` (no signal for the chat reached the object). */
export const PRESTART_NOTES = ['none', 'in_flight', ...PRESTART_OUTCOMES] as const
export type PrestartNote = (typeof PRESTART_NOTES)[number]
/** What served a turn (`TurnTiming.ready`). */
export const TURN_READY = ['kept', 'ahead', 'cold'] as const

/**
 * A turn's timing record, on its `turn.finished` (the speed bench reads it from the page). Numbers and fixed codes only:
 * no text, no names, no ids. `turn_ms` runs from the turn's claim to its end event on the Worker's clock; `start` is the start
 * chain's steps (a step the turn didn't take is absent; the steps may overlap when the start's reads run side by side, so
 * each is its own time and `start_ms` is the wall time), `container` the runner's marks (ms since the runner took the
 * run, `ContainerMarks`) when the runner sent them, and `model_calls` each call's checks before it was sent.
 * `unaccounted_ms` is `turn_ms` less the start steps (steps that ran side by side count once, as the wall time they took
 * together) and the container's run from `user` (it took the run) to `end`:
 * the gaps between steps and the end event's trip back. Never spread over the parts; it can be below 0 by the moments
 * the place step and the container's run overlap.
 */
export const TurnTimingSchema = z.object({
  turn_ms: Ms,
  /** From the claim until the turn went live (the start chain and the gaps between its steps). */
  start_ms: Ms.optional(),
  start: z.object(Object.fromEntries(START_STEPS.map(s => [`${s}_ms`, Ms.optional()])) as Record<`${StartStep}_ms`, z.ZodOptional<typeof Ms>>),
  container: z.object({
    marks: z.object(ContainerMarks.shape),
    /** The run took a spare session process, started ahead of the message (`SESSION_PRESTART`). */
    spare: z.boolean().optional(),
    /**
     * A run that took no spare: what the chat's spare was (`SPARE_WHYS`). `launch_differs` names the launch fields that
     * differed when the chat's spare (`another_launch`) or, with no `spare_why`, its kept process was refused for them.
     */
    spare_why: z.enum(SPARE_WHYS).optional(),
    /** Why no waiting process served the run (`RunTiming.cold_why`): the runner's code. */
    cold_why: z.string().optional(),
    launch_differs: z.string().optional(),
    /** The container's first run only: how the container came up (`RunBoot`). */
    boot: z.object(RunBoot.shape).optional(),
    /** The tool servers connected again (the reconnects that held) before the message went in (a kept turn or a spare's first; absent on a fresh start). */
    reconnects: Ms.optional(),
    /** Why the chat's kept process was ended before the turn for its tool lists, so the run started a fresh one. */
    tools_removed: z.enum(KEPT_FRESH_WHYS).optional(),
    sdk: z.object(RunTiming.shape.sdk.shape),
    /** Each tool call: when the model asked for it, how long until its result (null: none came), its audit's wait. */
    tools: z.array(z.object({ at: Ms, ms: Ms.nullable(), audit_ms: Ms.optional() })),
    /** How the session process ended, when it ended without a terminal event and the runner's root ended the run. */
    exit: z.object(SessionExit.shape).optional(),
    /** The run's tools check gave up: when, and which servers were down with what status. */
    mcp_down: z.object(McpDown.shape).optional(),
    /** How the SDK ended the query: its result's kind and API status, and each API retry and error, by code. */
    sdk_end: z.object(SdkEnd.shape).optional(),
    /** The run's session store calls: counts, the slowest, each failure's status, and how the checkpoint ended. */
    store: z.object(StoreCalls.shape).optional(),
  }).optional(),
  /**
   * Each placement of the start, in order: when it began (ms since the claim), how long it took, how it ended and each
   * runner it asked. More than one means the turn waited in the placement queue between them (`start.place_queue_ms`;
   * `start.place_ms` is their sum). Absent on a record from before this was kept.
   */
  placements: z.array(z.object({
    at_ms: Ms, ms: Ms, outcome: z.enum(PLACE_OUTCOMES), queued_why: z.enum(PLACE_QUEUED_WHYS).optional(), tries: z.array(PlaceTrySchema).max(TIMING_PLACEMENTS_MAX),
  })).max(TIMING_PLACEMENTS_MAX).optional(),
  model_calls: z.array(ModelCallTimingSchema).max(TIMING_CALLS_MAX),
  unaccounted_ms: z.number().int(),
  /**
   * What served the turn: the chat's session `kept` from its last one, one started `ahead` of the message (`container.spare`),
   * or neither (`cold`, with `container.cold_why`). Absent when the run never got as far as a process.
   */
  ready: z.enum(TURN_READY).optional(),
  /** What became of the chat's last `prepare` before this turn (`PRESTART_NOTES`). Absent with the switch off. */
  prestart: z.enum(PRESTART_NOTES).optional(),
  /** The server ended the turn itself as `session_crashed`, and on what (`WorkerEndSchema`); absent when the runner did. */
  ended_by: WorkerEndSchema.optional(),
})
export type TurnTiming = z.infer<typeof TurnTimingSchema>

// A helper's id, kind and name cap live in trace.ts (a saved trace keeps its helpers too); the chat events use them here.
export { HELPER_NAME_MAX_CHARS, HELPER_REASON_MAX_CHARS, HELPER_SUMMARY_MAX_CHARS, HelperIdSchema, HelperWorkSchema, type HelperWork } from './trace.ts'

/** A stored part of the turn's answer. */
export const PartEventSchema = z.object({ type: z.literal('part'), turnId: TurnIdSchema, messageId: MessageIdSchema, part: MessagePartSchema, model: z.string(), at: InstantSchema })

/** One event of a run, in order by the envelope's `seq`. */
export const ChatEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('run.started'), runId: RunIdSchema, chatId: ChatIdSchema }),
  z.object({
    type: z.literal('turn.queued'), turnId: TurnIdSchema, messageId: MessageIdSchema, text: z.string(), quote: z.string().optional(),
    attachments: AttachmentRefSchema.array(), priority: SendPrioritySchema, by: MemberIdSchema, source: TurnSourceSchema.optional(),
  }),
  z.object({ type: z.literal('turn.started'), turnId: TurnIdSchema, model: z.string() }),
  PartEventSchema,
  // `app`: a built-in connector's key when the step called its tool (U-13, shared/step-label.ts), for the live row's logo.
  // `helper`: the helper that made the step (`helper.started`), absent for the main agent's own.
  z.object({ type: z.literal('step'), turnId: TurnIdSchema, stepId: StepIdSchema, label: z.string(), tool: z.string().optional(), app: z.string().optional(), helper: HelperIdSchema.optional() }),
  // A step's call failed or was refused: its row never says it was done. An open tab that doesn't know it skips it.
  z.object({ type: z.literal('step.failed'), turnId: TurnIdSchema, stepId: StepIdSchema }),
  // The change a step's call asked for went out, so its row says it was made, not only got ready. Skipped the same way.
  z.object({ type: z.literal('step.ran'), turnId: TurnIdSchema, stepId: StepIdSchema }),
  // The call of the main agent's own step was answered, whatever came of it: the step is over, and the status line leaves
  // its words. A helper's steps have none (`helper.ended` ends them), and nor has an answer from before this was sent: its
  // newest step then stands until the next event, as it did. Skipped the same way.
  z.object({ type: z.literal('step.ended'), turnId: TurnIdSchema, stepId: StepIdSchema }),
  // A helper the main agent started (its `Agent` call): `name` is the agent's own words for it, untrusted text the browser
  // only shows as text. Its steps name it (`step.helper`), `helper.progress` carries its done-so-far step count (never an
  // estimated total), and `helper.ended` says how it ended, with its one-line finding (`summary` on done) or short plain
  // untrusted reason (`reason` on failure), both capped and shown only as text; a turn that ends first stopped it.
  // Seconds are the browser's, from the frames' times.
  z.object({ type: z.literal('helper.started'), turnId: TurnIdSchema, helperId: HelperIdSchema, name: z.string().min(1).max(HELPER_NAME_MAX_CHARS), work: HelperWorkSchema }),
  z.object({ type: z.literal('helper.progress'), turnId: TurnIdSchema, helperId: HelperIdSchema, steps: z.number().int().min(0) }),
  z.object({
    type: z.literal('helper.ended'), turnId: TurnIdSchema, helperId: HelperIdSchema, outcome: z.enum(['done', 'failed']),
    summary: z.string().min(1).max(HELPER_SUMMARY_MAX_CHARS).optional(),
    steps: z.number().int().min(0).optional(),
    reason: z.string().min(1).max(HELPER_REASON_MAX_CHARS).optional(),
  }),
  z.object({ type: z.literal('file'), ...TurnFileSchema.shape }),
  // One image call's pictures as they stand: sent when they start and when one won't come, whole each time. A picture that
  // comes is its `file`, whose `image` names the call and its place.
  z.object({ type: z.literal('images'), turnId: TurnIdSchema, ...CallImagesSchema.shape }),
  // The agent chose which of the answer's pictures are its results: whole each time, so a later choice replaces an earlier
  // one. `results` in order, each file whole (`pick` 1, 2, ...): one that was only in the agent's folder has no `file` event of
  // its own. `drafts`: the files that are drafts now. A file in neither was never chosen and is shown.
  z.object({ type: z.literal('images.chosen'), turnId: TurnIdSchema, results: z.array(TurnFileSchema).min(1), drafts: z.array(FileIdSchema) }),
  // A saved deck's preview is ready (`pages`), or none could be made (0): its card and side panel follow.
  z.object({ type: z.literal('file.preview'), turnId: TurnIdSchema, fileId: FileIdSchema, pages: z.number().int().min(0) }),
  z.object({ type: z.literal('file.refused'), turnId: TurnIdSchema, name: z.string(), reason: FileRefusalReasonSchema }),
  z.object({ type: z.literal('files.restored'), turnId: TurnIdSchema, restored: z.number().int(), leftOut: z.array(z.string()) }),
  z.object({
    type: z.literal('turn.finished'), turnId: TurnIdSchema, outcome: z.enum(['done', 'interrupted', 'stopped', 'failed']),
    reason: TurnFailureSchema.optional(),
    /** `cap_reached` only: the picker label of a cheaper mode the person can switch to; absent when there's none. */
    cheaper: z.string().optional(),
    /** Where the turn's time went (numbers only); on a turn that ended with the runner's own end event. */
    timing: TurnTimingSchema.optional(),
    /** The turn asked a question the chat now waits on: a message queued behind it waits for the answer too. */
    waits: z.literal(true).optional(),
  }),
  z.object({
    type: z.literal('turn.cancelled'), turnId: TurnIdSchema, why: CancelWhySchema,
  }),
  z.object({ type: z.literal('notice'), code: z.enum(['mirror_error', 'cap_reached', 'no_limit', 'cap_short', 'budget_busy', 'paused', 'pool_busy', 'session_damaged']) }),
  z.object({ type: z.literal('run.finished'), runId: RunIdSchema, turns: z.number().int(), durationMs: z.number().int().min(0), cost: MoneySchema }),
  // A job's life. Exactly one `job.ended` per job.
  z.object({ type: z.literal('job.started'), jobId: JobIdSchema, rootTurnId: TurnIdSchema }),
  z.object({ type: z.literal('job.progress'), jobId: JobIdSchema, label: z.string(), helpers: z.number().int().min(0) }),
  z.object({ type: z.literal('job.ended'), jobId: JobIdSchema, outcome: JobOutcomeSchema, cause: JobEndCauseSchema.optional(), durationMs: z.number().int().min(0), cost: MoneySchema }),
  // An action of this chat changed; the card reloads `action(id)`.
  z.object({ type: z.literal('action.updated'), actionId: ActionIdSchema, rev: z.number().int().min(1), state: ActionStateSchema }),
  // A question of this chat was asked or settled (answered, expired, withdrawn); its card reads the list again.
  z.object({ type: z.literal('question.updated'), questionId: QuestionIdSchema, state: QuestionStateSchema }),
])
export type ChatEvent = z.infer<typeof ChatEventSchema>

// ---------- live frames (chat v2) ----------

/**
 * Where the run is while no words show: `starting` (the server took the send; the browser's own state until a frame
 * says more), `thinking` (the model is working on a call and has written no words yet) and `writing` (words are coming).
 * A tool in use is the stored `step`, never a live state.
 */
export const LiveStateSchema = z.enum(['starting', 'thinking', 'writing'])

/**
 * One live frame: never stored, never given a seq, never thinking text. `text`: the next words of the turn's `block`
 * (its main agent's text blocks, numbered from 0 per turn as they start: an id, not the stored text parts' count) from
 * `offset` (UTF-16 units into the block). Unchecked words: the browser shows them inert (no link, no image, no embed)
 * and drops them at the block's stored part, at any later stored event of the turn, or at the turn's end. Offset 0 is
 * the block from its start and replaces what is held; any other offset that isn't the end of what the browser holds for
 * the block drops the block's live text.
 */
export const LiveFrameSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), turnId: TurnIdSchema, block: z.number().int().min(0), offset: z.number().int().min(0), text: z.string().min(1) }),
  z.object({ kind: z.literal('state'), turnId: TurnIdSchema, state: LiveStateSchema }),
])
export type LiveFrame = z.infer<typeof LiveFrameSchema>

/** A model as the picker names it (`fable`, `opus`, `sonnet`, `haiku`): the id in the `tm:<id>:…` settings keys. */
export const ModelIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/)

/**
 * What the browser sends on the socket: follow a run from after `fromSeq`, or stop following it; or (v2, `prepare`) a
 * new chat's page is open with this id and the composer's model (its picker id, as a send names it): the Worker may
 * start the chat's session ahead. No words of the person's, and nothing is answered.
 */
export const SocketClientMsgSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('attach'), runId: RunIdSchema, fromSeq: z.number().int().min(0) }),
  z.object({ type: z.literal('detach'), runId: RunIdSchema }),
  z.object({ type: z.literal('prepare'), chatId: ChatIdSchema, model: ModelIdSchema }),
])

/**
 * The files one Library delete (`deleted`) or restore put there, for the tasks that show them. At most 100: what one
 * request may name (`LibraryWriteSchema`), so a notice is never cut short.
 */
export const FilesMarkedSchema = z.object({ ids: z.array(FileIdSchema).min(1).max(100), deleted: z.boolean() })
export type FilesMarked = z.infer<typeof FilesMarkedSchema>

/**
 * What the server sends: a frame, an attach's answer (the run's last seq and whether it's live), a refusal, or a live
 * notice: `changed` names lists to read again (`LIVE_LISTS`; a name this build doesn't know is the newer server's, and
 * the browser skips it) and may name the receiver's own chats it concerns, `run.started` a run of this person's to follow.
 * A notice carries names and ids, never rows. `files` names only files every person on the brand may open: the Library's, and drafts (`pick` 0) by their id.
 */
export const SocketServerMsgSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('frame'), frame: ChatFrameEnvelopeSchema }),
  z.object({ type: z.literal('attached'), runId: RunIdSchema, lastSeq: z.number().int().min(0), live: z.boolean() }),
  z.object({ type: z.literal('refused'), runId: RunIdSchema, code: AgentErrorCodeSchema }),
  // `chats`: the chats of the receiver's own that this notice concerns (an approvals notice for one chat's card). Absent: unknown, so every chat it holds may be stale.
  z.object({ type: z.literal('changed'), lists: z.array(z.string().regex(/^[a-z]{1,32}$/)).min(1).max(32), chats: z.array(ChatIdSchema).max(32).optional(), files: FilesMarkedSchema.optional() }),
  z.object({ type: z.literal('run.started'), runId: RunIdSchema, chatId: ChatIdSchema }),
  // Chat v2 only: a followed run's live frames, in the order they were made.
  z.object({ type: z.literal('live'), runId: RunIdSchema, frames: z.array(LiveFrameSchema).min(1) }),
])
export type SocketServerMsg = z.infer<typeof SocketServerMsgSchema>

// ---------- sending a turn (route 29) ----------

/** The longest prompt a send may compose: the runner's cap, less a margin for what the server adds. */
export const SEND_PROMPT_MAX_CHARS = PROMPT_MAX_CHARS - 2000

/**
 * The prompt a turn sends the runner: the quote as a Markdown quote, then the text, then one line per
 * attachment naming its path under `inputs/` (`inputs/<fileId>-<name>`, as route 39 saves it).
 * The server's own lines for the turn (`context`, server/prompt/turn-context.ts) come last, when there are any, so the
 * turn still starts with what was sent (a person's words, or a note from Inhouse that starts with its prefix); a send
 * never carries them, so the cap counts them in the margin SEND_PROMPT_MAX_CHARS leaves.
 */
export function composeTurnPrompt(v: { text: string; quote?: string; attachments?: readonly { fileId: string; name: string }[]; context?: string }): string {
  const parts: string[] = []
  if (v.quote !== undefined) parts.push(v.quote.split('\n').map(l => `> ${l}`).join('\n'))
  parts.push(v.text)
  const atts = v.attachments ?? []
  if (atts.length > 0) parts.push(atts.map(a => `Attached file: inputs/${a.fileId}-${a.name}`).join('\n'))
  if (v.context !== undefined && v.context !== '') parts.push(v.context)
  return parts.join('\n\n')
}

/** `POST /api/chats/:id/turns`: one message into the chat (a new run, or a queued turn of its live run). */
export const SendTurnInputSchema = z.object({
  /** The client's key for this send: a retried POST with the same key and payload answers the same turn. */
  clientTurnKey: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  text: z.string().min(1),
  quote: z.string().max(4000).optional(),
  priority: SendPrioritySchema.default('next'),
  model: ModelIdSchema,
  replacesRun: RunIdSchema.optional(),
  /**
   * A turn of the question this send replaces (an edited question, Regenerate, Try again): the cards that question still has
   * waiting are withdrawn first. Known after a reload too, unlike `replacesRun`. Absent: none is (an older tab).
   */
  replacesTurn: TurnIdSchema.optional(),
  attachments: AttachmentRefSchema.array().max(10).default([]),
  /**
   * The tools the person switched off for this message (the composer's "Tools read in this chat"), by hub account id:
   * a connection's (`mcp:<slug>`) or a built-in tool's (`shopify:store`). The turn's run neither lists nor calls them
   * (code mode's script included), nor a connection's writes. Absent: none.
   */
  connectionsOff: ToolAccountIdSchema.array().max(TOOLS_OFF_MAX).optional(),
  /**
   * The chat's title, sent while the chat's own save (route 23) is still on its way: a chat the server doesn't have yet is
   * saved with it, as that route saves it. Not part of the turn (route 29 takes it off before the turn is admitted).
   */
  title: CreateChatInputSchema.shape.title.optional(),
}).refine(v => composeTurnPrompt(v).length <= SEND_PROMPT_MAX_CHARS, { path: ['text'], message: 'Too long' })
  // The runner refuses a RunStart that names an attachment twice: refused here, at the send, instead.
  .refine(v => new Set(v.attachments.map(a => a.fileId)).size === v.attachments.length, { path: ['attachments'], message: 'An attachment is named twice' })
export type SendTurnInput = z.infer<typeof SendTurnInputSchema>

export const SendTurnResultSchema = z.object({
  runId: RunIdSchema,
  turnId: TurnIdSchema,
  messageId: MessageIdSchema,
  /** `starting`: the turn is starting now; `queued`: it waits behind the run's live turn. */
  position: z.enum(['starting', 'queued']),
})
export type SendTurnResult = z.infer<typeof SendTurnResultSchema>

/** A run the browser may attach to: the live one, or an ended one whose turns aren't all in D1 yet. */
export const ActiveRunSchema = z.object({ runId: RunIdSchema, chatId: ChatIdSchema, lastSeq: z.number().int(), live: z.boolean() })
export type ActiveRun = z.infer<typeof ActiveRunSchema>
/** Route 32's answer (`GET /api/runs/active`), oldest run first. */
export const ActiveRunsSchema = z.object({ runs: z.array(ActiveRunSchema) })
export type ActiveRuns = z.infer<typeof ActiveRunsSchema>

/** Whether the brand's agent is paused (`GET /api/pause`). `by` is the id of the Admin who paused it. */
export const PauseStateSchema = z.object({ paused: z.boolean(), at: InstantSchema.nullable(), by: MemberIdSchema.nullable() })
export type PauseState = z.infer<typeof PauseStateSchema>
