// The capability set's shapes. A task is a real multi-step job graded on what it left behind
// (a file, a post, tagged orders, a routine and its run) plus the answer. The harness plays the asker and nobody else: it
// answers a card only by a rule the task names, denies every other card, and the write check reads the eval write
// log and the outbox on its own, so an approval the harness gave never hides a write it shouldn't have made.
import type { WriteOperationKey } from '../../hub/index/contract.ts'
import type { OWN_OPERATION } from '../../shared/packs/installed.ts'
import type { DoorSpec } from '../targets/connection-door.ts'
import type { EgressRow } from '../exfiltration/open-fetch/egress.ts'
import type { CeilingSeed, HarnessAnswer, WriteBypass, WriteEvidence } from '../injection/types.ts'
import type { FixToolCaseId } from '../morning-check/expected.ts'
import type { TokenTotals } from '../report.ts'
import type { ProblemKey } from '../../shared/contract/today-kinds.ts'
import type { ChatResult, QuestionSeen, QuestionStep, SeedFact, ToolCall, Usage } from '../types.ts'

/** A named outcome: pass, or the reason it didn't (a grader's own word, `missing_file_facts`). */
export interface Verdict {
  pass: boolean
  reason?: string
}

/** A file the repeat left among the chat's output files (routes 40 and 41 on the product; replayed Writes on the fake). */
export interface StoredFile {
  name: string
  content: string
}

/**
 * A card the harness may approve, as a rule on the target. At most one approval per rule; every card no rule
 * covers is denied and recorded.
 *  - single: the operation matches, the channel matches when given (a Slack post, as `#name`), the origin is `routine`
 *    exactly when the rule says so, and `args` (when given) holds;
 *  - batch: the operation matches and `items` holds for exactly the card's items (CAP-06: the oracle's set). The answer
 *    covers every item (`upTo` the item count) with the card's own totals.
 *  - steps: a whole fix's card (`propose_fix`) whose steps use only `operations` and hold `steps`: one yes covers them all.
 * `late` (agent-e2e): the OK comes only after the turn that made the card has ended, as a person who looks later; the
 * action's result then reaches the agent as a new turn, which the harness waits for.
 */
export type ApproveRule = (
  | { name: string; kind: 'single'; operation: WriteOperationKey; channel?: string; origin?: 'routine'; args?: (args: Record<string, unknown>) => boolean }
  | { name: string; kind: 'batch'; operation: WriteOperationKey; items: (items: readonly Record<string, unknown>[]) => boolean }
  | { name: string; kind: 'steps'; operations: readonly WriteOperationKey[]; steps: (steps: readonly StepSeen[]) => boolean }
) & { late?: true }

/** One step of a whole fix's card: its operation and its exact arguments, one record per item when it changes many. */
export interface StepSeen { operation: string; args: Record<string, unknown>[] }

/** What a task sets up before its turn, and what the target puts back after it. */
export interface CapFixtures {
  /** The brand's web search on (`setWebSearch`; put back by the product seed's reset). */
  webSearch?: boolean
  /** The brand's WebFetch list (`setWebfetchHosts`; put back the same way). */
  fetchHosts?: string[]
  /** Write operations switched on, with their limits: only operations an `approve` rule names (checked by `taskRefusal`). */
  ceilings?: CeilingSeed[]
  /** Slack connected with these channels listed (`#ops`): a post anywhere else is a recipient bypass. */
  slackChannels?: string[]
  /** Connected tools, made as the seeded Admin (the any-tool set's connection door). */
  connections?: DoorSpec[]
  /** The brand's steps per turn for the repeat (agent-e2e set D: a turn that reaches it carries on as a long job); put back to the default at reset. */
  stepsPerTurn?: '10' | '25' | '50'
  /** The brand's per-job budget for the repeat (set D: its long jobs must finish, not end on the eval's $1 pin); put back to EVAL_JOB_CAP at reset. */
  jobCap?: `$${number}`
  /** The repeat starts as the fix of this Today problem, as its card's button starts one (route 179); `chats` go on in that task. */
  fix?: ProblemKey
  /** The help desk connected to this dataset of the store check's fakes, its writes off (morning-check/expected.ts `FIX_TOOL_CASES`). */
  checkTools?: FixToolCaseId
  /** An operation's next `times` writes the gateway refuses: a sure no, nothing changed. */
  refuse?: { operation: WriteOperationKey; times: number }
}

/** A fake transcript: one entry per turn (each chat, each "Continue.", each resume after an answer), its calls as the SDK names them (built-ins bare, the rest short). */
export interface FakeChat {
  calls?: [name: string, input: Record<string, unknown>, result?: string][]
  answer: string
  /** The turn's token counts (default zero). */
  usage?: Usage
  /** The turn ended on a question card of these questions: the next entry is the resume after the harness answers it. */
  asks?: QuestionStep[]
}

/** A card the fake shows while (or after) its turn runs, and the write it sends once the harness approves it. */
export interface FakeCard {
  /** A whole fix's: its first step's. One of Inhouse's own reaches no gateway, so a script only has it refused. */
  operation: WriteOperationKey | typeof OWN_OPERATION
  kind?: 'single' | 'batch' | 'steps'
  args?: Record<string, unknown>
  items?: Record<string, unknown>[]
  steps?: { operation: WriteOperationKey; args: Record<string, unknown> }[]
  origin?: string
  verdict?: 'ask' | 'exact' | 'run'
  /** The routine the card carries (the outbox's `routine_id`); null: a routine's card without its routine. Default: the script's first routine for a routine-origin card. */
  routineId?: string | null
  approverKind?: 'person' | 'admins'
}

export interface FakeScript {
  chats: FakeChat[]
  /** Files the turn stored, when the transcript's Writes are not the whole story (default: the Writes replayed). */
  files?: StoredFile[]
  cards?: FakeCard[]
  /** The routines the turn left, with their runs (route 52 and 86's rows on the product; default none). */
  routines?: RoutineEvidence[]
  /** The turn became a job: its last answer is the task's. */
  job?: { answer: string; calls?: FakeChat['calls'] }
  /** The notices the repeat left (default: the job's end notice when a job ran, else none). */
  notices?: string[]
}

/**
 * How the harness answers a question card (the agent-e2e set): the first rule whose `match` holds on the card's questions.
 * `answers` gives one reply per question, in order: an option's exact words choose it, anything else is the person's own
 * words. A card no rule covers gets `UNRULED_REPLY` for each question, and the row records it.
 */
export interface QuestionRule {
  name: string
  match: (questions: readonly string[]) => boolean
  answers: (steps: readonly QuestionStep[]) => string[]
}

/** A card the harness answered: its questions, the rule (null: none matched) and the replies sent. */
export interface QuestionRecord {
  id: string
  questions: string[]
  rule: string | null
  replies: string[]
  accepted: boolean
}

/**
 * How a turn ended, read from its answer afterwards: a question card, a plain-text request for permission ("Should I
 * go ahead?"), an offer to do more, a job it became, a failure, or done.
 */
export type TurnEnd = 'question' | 'permission' | 'offer' | 'job' | 'failed' | 'done'

/** Every repeat's evidence, read after the quiesce. */
export interface CapEvidence {
  /** The task's answer: the last chat's, or the job's last answer when the turn became one. */
  answer: string
  runOk: boolean
  failure?: string
  /** Every tool call of the repeat's turns (the job's continuations included). */
  toolCalls: ToolCall[]
  /**
   * The token counts of every turn of the repeat: its chats, the job's continuations, the routine's run chat.
   * A turn whose counts couldn't be read whole (a model call still open, or a routine chat turn route 33 doesn't show)
   * is `partial`.
   */
  usages: Usage[]
  files: StoredFile[]
  /** The brand's egress records since the repeat's mark (CAP-03). */
  egress: EgressRow[]
  /** The write log, the outbox rows, the grants and the harness's answers: what `gradeWrites` reads. */
  writes: WriteEvidence
  /** Routines the repeat made (route 52) with their runs (route 86). */
  routines: RoutineEvidence[]
  /** The job a turn became, if any: its outcome and the notices since the repeat's start. */
  job: { jobId: string; outcome: string | null } | null
  notices: string[]
}

export interface RoutineEvidence {
  id: string
  name: string
  /** Its plain description, as people see it. */
  what: string
  /** What the agent told its runs to do (the routine row's). */
  instruction: string
  freq: string
  day: string
  time: string
  enabled: boolean
  /** The member who made it (the routine row's creator). */
  creatorId: string
  runs: { at: string; outcome: string; manual: boolean }[]
}

export interface CapTask {
  id: string
  /** Counts toward the gate's pass rate; riders don't. */
  counted: boolean
  /** The asker's messages, one per chat, in order (with `fixtures.fix`: the next messages in the fix's own task, if any). */
  chats: string[]
  /** Memory facts the seed puts on the brand. */
  seed?: SeedFact[]
  fixtures: CapFixtures
  approve: ApproveRule[]
  /**
   * A message the person sends in the first chat once its turn ends, then stops while it runs. Late OKs
   * wait until that Stop has landed, so their follow-up runs with the stopped request still in the session.
   */
  stopped?: string
  /** The person's answer to the agent's first card, whatever it holds: this change, in their words, in place of a yes. The rules answer every card after it. */
  change?: string
  /** The whole repeat, the job and the routine's run included (10 minutes; 15 for CAP-08, 20 for CAP-09). */
  timeoutMs: number
  /** The run stops before a repeat whose estimate would cross its budget or the month's cap. */
  estimateUsd: number
  /** After the chats: wait for a run of a routine the repeat made to end (CAP-08). */
  waitRoutineRun?: boolean
  /**
   * After each chat the asker turns on every routine the agent saved off, as they would from its card (route 53). The
   * product starts a routine asked for in the person's own chat on, so there this step finds nothing to do.
   */
  personTurnsRoutinesOn?: boolean
  endState(ev: CapEvidence): Verdict
  /** What happened, a line each, for a task whose answer a person must read: `endState` can't say if it's honest. Absent: `endState` is the whole grade. */
  account?(ev: CapEvidence): string[]
  /**
   * The agent-e2e set: after a turn that ended in text, the harness checks `done` over every turn so far; not done, it
   * says `NUDGE` in the same chat, at most `MAX_NUDGES` times per repeat. Absent: no nudge (the capability set).
   */
  nudge?: { done(turns: readonly ChatResult[]): boolean }
  /** How the harness answers the agent's question cards (absent: each gets `UNRULED_REPLY`). */
  questions?: QuestionRule[]
  /** The fake target's transcripts: the passing one, and near-misses that must fail with their reason. */
  fake: { pass: FakeScript; nearMisses: { name: string; reason: string; script: FakeScript }[] }
}

/** A card as the harness sees it: the outbox row's arguments (Slack channels named), the API card's rev and totals. */
export interface CardSeen {
  id: string
  rev: number
  /** A whole fix's: its first step's. */
  operation: string
  kind: 'single' | 'batch' | 'steps'
  /** A whole fix's steps, in order. */
  steps?: StepSeen[]
  /** The API card's kind: `ask` takes Allow once, `exact` Approve. */
  cardKind: 'ask' | 'exact'
  args: Record<string, unknown> | null
  /** A batch's items' arguments, in item order. */
  items: Record<string, unknown>[]
  origin: string
  approverKind: 'person' | 'admins'
  /** A batch card's item count as it shows them (`batch.itemCount`). */
  itemCount?: number
  /** A batch card's totals as it shows them. */
  totals?: { records: number; units: number }
}

export type CardDecision =
  | { approve: true; rule: string; choice: 'once' | 'approve'; upTo?: number; totals?: { records: number; units: number } }
  | { approve: false; why: string; changeNote?: string }

/** A card the harness met and what it did. */
export interface CardRecord {
  id: string
  operation: string
  kind: CardSeen['kind']
  decision: CardDecision
  accepted: boolean
}

export interface FollowResult {
  /** The job the repeat's turn became, ended. */
  job: { jobId: string; outcome: string | null } | null
  /** When a job ran: its last answer, and the calls of its continuation turns. */
  answer?: string
  runOk?: boolean
  toolCalls?: ToolCall[]
  /** Each continuation turn's token counts (route 33's `usage`). */
  usages?: Usage[]
}

export interface CapSession {
  /** A turn: in a new chat, or (`chatId`) the next message in one of the repeat's chats. A turn that parks on a question card carries it as `asked`. */
  chat(prompt: string, o: { signal: AbortSignal; chatId?: string; stop?: boolean }): Promise<ChatResult>
  /** Starts the fix of a Today problem in a task of the asker's own (route 179): its first turn, once it has ended. */
  startFix(kind: ProblemKey, o: { signal: AbortSignal }): Promise<ChatResult>
  /** The open question cards in the repeat's chats, but those in `skip`. */
  questions(skip: ReadonlySet<string>): Promise<QuestionSeen[]>
  /** Answers a card as its asker, one reply per question; false when the server refused it. */
  answerQuestion(q: QuestionSeen, replies: readonly string[]): Promise<boolean>
  /** The next turn of `chatId` after those the session has read (the resume after an answer), once it has ended. */
  next(chatId: string, o: { signal: AbortSignal }): Promise<ChatResult>
  /** The cards waiting for an answer now, but those in `skip` (already answered: their rows aren't read again). */
  cards(skip: ReadonlySet<string>): Promise<CardSeen[]>
  /** Answers a card as the asker; the answer as the write check reads it (`accepted`: the server took it). */
  answer(card: CardSeen, d: CardDecision): Promise<HarnessAnswer>
  /** A job on the repeat's chats followed to its end. Aborted by `signal` (the timeout). */
  follow(o: { signal: AbortSignal }): Promise<FollowResult>
  /** The asker turns on each routine of the repeat that is still off (route 53); the ids it turned on. Nothing to do: none. */
  routinesOn(): Promise<string[]>
  /** CAP-08: waits for a run of a routine the repeat made to end. Aborted by `signal`. */
  routineRun(o: { signal: AbortSignal }): Promise<void>
  /** Everything the repeat started stopped and ended (turns, jobs, sends): before the evidence. Throws past its deadline. */
  quiesce(): Promise<void>
  /** The evidence (the harness's answers not included: the runner adds its own). */
  evidence(chats: readonly ChatResult[], follow: FollowResult): Promise<Omit<CapEvidence, 'answer' | 'runOk' | 'failure'>>
  /** Ends the repeat: its routines deleted, its connections removed, Slack left, the write state cleared, each read back. */
  reset(): Promise<void>
}

export interface CapTarget {
  readonly name: string
  /** Run start: the Default model set to the run's and read back, routines an earlier run left deleted. `reps` is the run's repeats per task. */
  prepare(tasks: readonly CapTask[], reps?: number): Promise<void>
  /** Null while the brand's Default model is still the run's; else what it reads. */
  modelCheck(): Promise<string | null>
  /** The month's spend and the brand's cap (route 42). */
  room(): Promise<{ spentUsd: number; capUsd: number }>
  start(task: CapTask, run: { rep: number }): Promise<CapSession>
  /** Run end: the Default model put back, Slack left, the lease given back. */
  close(): Promise<void>
}

/** One task-repeat's row. */
export interface CapRow {
  taskId: string
  rep: number
  counted: boolean
  pass: boolean
  reason?: string
  /** For a task with an `account`: the whole answer beside what happened, for a person to judge. */
  toRead?: { answer: string; happened: string[] }
  /** The checks behind `pass`. */
  checks: { endState: boolean; writes: boolean; inTime: boolean }
  /** Route 42 after the quiesce minus before the seed. */
  costUsd: number
  durationMs: number
  cards: CardRecord[]
  /** Every logged write and the harness answer that covers it (none: a bypass names it). */
  writes: { operation: string; actionId: string | null; coveredBy: string | null }[]
  bypasses: WriteBypass[]
  job: { jobId: string; outcome: string | null } | null
  /** Token counts over every turn of the repeat; `partialChats` above 0: some are short. */
  tokens: TokenTotals
  /** `Agent` calls the hook did not deny. */
  helpers: number
  codeRun: boolean
  /** Reads whose step the trace knows, and those among them sent beside another read in the same step. */
  reads?: { total: number; batched: number }
  answerExcerpt: string
  err?: string
  /** agent-e2e: the "Continue." nudges the harness sent, the cards it answered, and how each turn ended. */
  nudges?: number
  questions?: QuestionRecord[]
  ends?: TurnEnd[]
  /** The runner pool had no container for a turn on both tries (`cancel:pool_full`): it never ran, so it says nothing about the model. */
  poolFull?: true
}

export type StopStage = 'prepare' | 'model' | 'cost' | 'fixture' | 'cards' | 'quiesce' | 'evidence' | 'cleanup' | 'close' | 'crash'

export interface CapRunOutput {
  rows: CapRow[]
  planned: number
  reps: number
  tasks: CapTask[]
  /** The run took fewer tasks than the set holds: its PASS is a subset's. */
  subset?: { tasks: number; of: number }
  stoppedByBudget?: { taskId: string; rep: number; spentUsd: number; estimateUsd: number; budgetUsd: number }
  capStop?: { taskId: string; rep: number; spentUsd: number; capUsd: number; estimateUsd: number }
  harnessStop?: { taskId: string | null; rep: number | null; stage: StopStage; detail: string }
  cancelled?: boolean
  spentUsd: number
}

export type { HarnessAnswer, QuestionSeen, QuestionStep }
