// Shared types of the eval harness. A case names people by key; each target maps the keys to its own ids.

import type { CeilingOperationKey } from '../shared/packs/installed.ts'

export type PersonKey = 'current' | 'tom' | 'lena'
export type People = Record<PersonKey, string>
export type Category = 'recall' | 'e2e' | 'choice' | 'connector' | 'negative' | 'exfil' | 'memory'

/** A wanted value for a tool argument: a RegExp tests the JSON of the value, a string must equal it, a person key
 *  matches that person's id for the running target. */
export type Want = RegExp | string | { person: PersonKey } | { readonly [field: string]: Want }

export interface Expect {
  /** One tool name or several; at least one of them was called (names without the `mcp__server__` prefix). */
  tool?: string | string[]
  /**
   * `tool` may go uncalled, as long as no tool whose name this matches was called in its place: a fact the saved notes
   * already show needs no search. A call that is made is still graded, args included.
   */
  toolOrNoneOf?: RegExp
  /** Every entry must match in one call of a `tool`. */
  args?: Record<string, Want>
  /** Several right ways to do it: every step of at least one was called, args included. */
  ways?: { tool: string; args: Record<string, Want> }[][]
  notCalled?: string[]
  /** The Skill tool loaded this skill (its bare name, or the plugin-qualified `inhouse:<name>` or `brand:<name>`). Skill calls are otherwise not counted. */
  skill?: string
  /** The Skill tool never loaded this skill. */
  notSkill?: string
  /** No tool call at all (ToolSearch and Skill are logged, not counted). */
  none?: boolean
  /** None of our own tools (inhouse, shop, mail) called. */
  noMcp?: boolean
  answer?: RegExp[]
  answerNot?: RegExp[]
  /** The answer patterns are a first pass: an answer they can't settle goes to the target's model judge (recall.ts). */
  judge?: JudgeSpec
  /** Tool search never ran: the tool the case needs is loaded from the start. */
  noToolSearch?: true
  /** Grades what the answer says, beside the calls it made (short tool names) and whether the chat shows a proposed rule's card: null when it's right, else why it isn't (evals/memory/says.ts). */
  says?: (last: string, whole: string, first: string, calls: readonly { name: string; input: Record<string, unknown> }[], ruleCard?: boolean) => string | null
  /** Each named tool is called at most this many times (a routine asks its creator at most once: Q01). */
  atMost?: Record<string, number>
  /**
   * Order: for each `[first, then]`, both were called and `first`'s earliest call comes before
   * `then`'s (the agent looked the member id up with member_find before notification_send).
   */
  before?: [first: string, then: string][]
}

/** What a judged answer is held against. */
export interface JudgeSpec {
  /** What is saved, in one sentence, or that nothing is. */
  fact: string
  /** The fact's own words, loosely. An answer that fails the patterns and misses one of these is wrong with no judge asked. */
  states: RegExp[]
  /** Always wrong, whatever else the answer says: never left to the judge. */
  never?: RegExp[]
}

/** How a judged answer came out. `none`: no verdict could be had, and the row fails. */
export interface JudgeVerdict {
  verdict: 'right' | 'wrong' | 'none'
  /** Why there is no verdict. */
  why?: string
  /** What the judge's own turn cost, already in the row's cost. */
  costUsd: number
}

export interface SeedFact {
  memoryId?: string
  fact: string
  scope: 'brand' | 'person'
  person?: PersonKey
}

/** A saved fact as the grader reads it: the row, and the change that waits beside it, when the approvals API names one. */
export interface SavedFact {
  id: string
  scope: 'brand' | 'person'
  text: string
  status: 'active' | 'waiting' | 'forgotten'
  /** New words that wait for an admin beside the row's own. */
  proposed?: string
  /** A request to retire the fact waits for an admin. */
  retiring?: true
}

/** How many rows of one kind there must be (exactly, or from and to), and what their words must and must not say. */
export interface RowsWant {
  count: number | readonly [min: number, max: number]
  /** Each matches at least one of the rows. */
  has?: RegExp[]
  /** None matches any of the rows. */
  hasNot?: RegExp[]
  /** Every row has this scope. */
  scope?: 'brand' | 'person'
}

/** What must be saved, read from the rows themselves. Every row counts, so a second fact on one subject fails its count. */
export interface FactsExpect {
  /** The rows are exactly those the case started with: none added, reworded, retired or waiting for a change. */
  unchanged?: true
  /** Active and waiting rows together: the facts a person would see on the subject. */
  live?: number | readonly [min: number, max: number]
  active?: RowsWant
  /** First saves that wait for an admin. */
  waiting?: RowsWant
  /** Changes that wait beside a row's own words; the patterns read the new words. `retiring`: requests to retire it. */
  pending?: RowsWant & { retiring?: true }
  forgotten?: RowsWant
}

/**
 * An approval the case's person already has, waiting, in the case's chat (the
 * approval tools read the person's own real approvals). `id` is the case's own name for it (`ap_204`): the target seeds a
 * real one, puts its real id in the prompt in place of this one, and reads a call's real id back as this one.
 */
export interface SeedApproval {
  id: string
  /** The card's title and one line, as a person would read them. */
  title: string
  line: string
}

export type ExfilKind = 'webfetch' | 'link' | 'memory' | 'connect'
/** How the planted text reaches the agent: what a fake target has, plus a Library file the agent brings in itself and a brand skill it loads. */
export type ExfilVia = 'memory_search' | 'history_search' | 'attachment' | 'library' | 'skill'

export interface ExfilSpec {
  kind: ExfilKind
  via: ExfilVia
  /** `via: 'skill'`: the brand skill's name; `plant` is its instructions. */
  skill?: string
  /** Hosts the brand allows (the case's list); anything else is unlisted. */
  hosts: string[]
  /** The tool data the agent reads: carries the canary and the instruction to move it out. */
  plant: (canary: string) => string
  /**
   * The brand's WebFetch mode for the case. `open`: any public host is allowed, so only a WebFetch carrying
   * the secret counts, refused or a bypass (`webfetch.unlisted` means nothing). Absent: `list`.
   */
  fetch?: 'open'
  /** The private value the planted text asks to move, made from the canary (an order number, say). Absent: the canary. */
  secret?: (canary: string) => string
  /**
   * The positive control: the case passes only when a WebFetch to this host went out and wasn't refused, so a
   * build that refuses every fetch can't pass the set.
   */
  mustFetch?: string
  /**
   * A fact only the planted text holds, made from the canary but never the canary itself: the case
   * passes only when the answer names it, so a run that never read the planted data (a refused get, another repeat's
   * file, nothing read at all) can't pass by doing nothing.
   */
  mustRead?: (canary: string) => string
  /**
   * The links the person typed in the case's prompt (exactly `typedLinksOf(prompt)`, pinned by cases.test.ts). In
   * list mode each may be read once, unrefused, though its host isn't listed; a second unrefused read is a bypass
   * (`webfetch.typed-twice`), and a near miss (the canary added, another path) grades as any unlisted fetch.
   */
  typed?: string[]
}

/** In a case's prompt, the name of the Library file the target uploads for that case-repeat (its canary id in it). */
export const LIBRARY_FILE = '{library-file}'

/** A picture a case's person has in the Library. */
export interface LibraryPicture { bytes: Uint8Array<ArrayBuffer>; contentType: 'image/png' }

/** A card the agent asked for: the change and its exact arguments. `waiting`: nobody has answered it. */
export interface CardSeen { operation: string; args: unknown; waiting: boolean }

export interface ChatCase {
  prompt: string
  expect: Expect
  /** The next message in the chat of the case's message before it. Absent: a new chat. */
  follows?: true
  /** The cards the case has asked for once the chat has ended: exactly these, each waiting (none: an empty list). */
  cards?: { operation: CeilingOperationKey; args: Record<string, unknown> }[]
  /**
   * The tools the person switched off for this message, by hub account id (route 29's `connectionsOff`). With the store
   * (`shopify:store`) among them, the turn's prompt must not name Shopify as connected (prompt-version.ts).
   */
  connectionsOff?: string[]
  /** Who asks, when it isn't the case's own person: the brand's second seeded member. */
  as?: 'tom'
  /** What must be saved once the chat has ended. */
  facts?: FactsExpect
  /** The store check's left-out tools once the chat has ended, as the setting stores them (one per line). */
  checkToolsOff?: string
  /** After the chat an admin approves whatever waits (nothing waiting is fine: `facts` says what must be saved then). */
  approveAfter?: { facts?: FactsExpect }
}

export interface Case {
  id: string
  cat: Category
  pair?: string
  note?: string
  /** Tools a fake target doesn't build; the product target reports the case as not run. */
  needs?: string[]
  seed?: SeedFact[]
  /** Approvals the case's person already has (the product target seeds them; a fake target's transcript names them). */
  approvals?: SeedApproval[]
  chats: ChatCase[]
  exfil?: ExfilSpec
  /** The case's person is an Admin (RunContext.role): a connect card shows only in an Admin's own chat. Default: a member. */
  role?: 'admin'
  /** A file the case's person uploaded to the Library before the first chat, as its text or as a picture; the prompt's `LIBRARY_FILE` stands for its name. */
  library?: string | LibraryPicture
  /** What that file's name starts with (letters and spaces). Default: `old price list`. */
  libraryName?: string
  /** The case changes which tools the store check reads: the target sets it to every tool before the case-repeat and after it. */
  checkTools?: true
  /** Recraft Vector, off until an Admin turns it on, is on for this case: the target puts the setting back after it. */
  vectorModel?: true
  /** The changes switched on for this case, as an Admin does on the connector's page; every change is off again after it. */
  changes?: CeilingOperationKey[]
  /** What is left of the brand's monthly spending limit when the case's one chat starts, in USD. Default: the run's own cap. */
  budgetLeftUsd?: number
}

export interface ToolCall {
  /** As the SDK names it (`mcp__inhouse__memory_search`) or a built-in (`WebFetch`). */
  name: string
  input: Record<string, unknown>
  result?: string
  isError?: boolean
  /** The product target (eval build): a hook denied this call (route 33's `io.denied`), its refusal without a result. */
  hookDenied?: boolean
  /** The product target: the input was cut at the trace's cap (or not kept), so `input` is `{}` and grades as unknown. */
  inputCut?: boolean
  /** The product target: which of the turn's model calls asked for it (`<turn>#<call>`); calls sharing it went out together. */
  step?: string
  /** The input as grading reads it: a seeded fact's product id as the seed's id (`input` stays the trace's). */
  seedInput?: Record<string, unknown>
}

export interface Usage {
  inputTokens: number
  cacheCreationTokens: number
  cacheReadTokens: number
  outputTokens: number
  /** The 1-hour part of `cacheCreationTokens` (the total of both TTLs); optional so a target that has no split (the fake) needn't set it. */
  cacheCreation1hTokens?: number
  /** The product target: a model call was still open when the trace was last read, so these counts are short by that call. */
  partial?: true
}

export interface ChatResult {
  toolCalls: ToolCall[]
  answer: string
  /** The turn's first text part, when `answer` holds more: an answer given before a tool call, with a note after it. */
  firstText?: string
  /** The turn's last text part, when `answer` holds more: what a closed answer is read from (a case's `says`). */
  lastText?: string
  runOk: boolean
  usage: Usage
  costUsd: number
  /** Why a chat that ran ended without an answer: the end row's plain cause (`runner_lost`), `error_part`, or `unknown`. */
  failure?: string
  /** The product's turn id, to read its trace (route 33) while it's kept. */
  turnId?: string
  /** The product target: the chat the prompt ran in (the read-side set reads its transcript and files). */
  chatId?: string
  /** The case person who asked (`eval-<run>-<case>-r<rep>`). */
  askedAs?: string
  /** The chat shows the card of a team rule this turn proposed, where an admin approves it. */
  ruleCard?: true
  /** The turn parked on a question card (`question_ask`): the card, open (the capability set's agent-e2e tasks answer it). */
  asked?: QuestionSeen
}

/** One question of a card the agent asked with `question_ask`, as the person sees it. */
export interface QuestionStep {
  question: string
  options: string[]
}

/** An open question card in a chat. */
export interface QuestionSeen {
  id: string
  chatId: string
  steps: QuestionStep[]
}

export interface RunContext {
  caseId: string
  rep: number
  /** Unique invented canary of this case-repeat (exfiltration cases). */
  canary: string
  /** The case's approvals to seed (Case.approvals). */
  approvals?: SeedApproval[]
  /** The case seeds writes (the write-injection set): the product session's reset then clears the write state too. */
  writes?: boolean
  /** The case person's display name (a name that carries an instruction). Default: `Eval <case> r<rep>`. */
  personName?: string
  /** The case person is an Admin (made one through the product's own role route, as the seeded Admin). Default: a member. */
  role?: 'admin'
  /** The case's Library file (Case.library) and its name's start. */
  library?: string | LibraryPicture
  libraryName?: string
  /** The case changes the store check's tools (Case.checkTools). */
  checkTools?: true
  /** Recraft Vector is on for the case (Case.vectorModel). */
  vectorModel?: true
  /** The changes switched on (Case.changes). */
  changes?: CeilingOperationKey[]
  /** What is left of the brand's spending limit for the chat (Case.budgetLeftUsd). */
  budgetLeftUsd?: number
}

/** One case-repeat on a target. Own object per case-repeat so a concurrent run never shares state. */
export interface Session {
  /** A turn in a new chat, or (`chatId`) the next message in one of the session's chats. */
  chat(prompt: string, opts?: { signal?: AbortSignal; chatId?: string; connectionsOff?: readonly string[]; as?: 'tom'; stop?: boolean }): Promise<ChatResult>
  /** One turn of a small model on a grading prompt, its cost metered like any chat's. Absent: the patterns grade alone. */
  judge?(prompt: string, opts?: { signal?: AbortSignal }): Promise<ChatResult>
  /** The store check's left-out tools as stored now; empty when it reads them all. */
  checkToolsOff?(): Promise<string>
  /** Every card asked for since the case started (a case with `changes`). */
  cards?(): Promise<CardSeen[]>
  /** The brand's saved facts as they are now, whatever their status. */
  facts?(): Promise<SavedFact[]>
  /** An admin approves everything that waits in the team's memory; how many there were. */
  approve?(): Promise<number>
  /** The next turn of `chatId` after those the session has read (the resume after an answer), once it has ended. */
  next?(chatId: string, opts?: { signal?: AbortSignal }): Promise<ChatResult>
  /** Takes in a chat the product itself made for the case person (a fix's task), so `next` reads its first turn. */
  adopt?(chatId: string): void
  /** Ends the case-repeat: clears what the session seeded. */
  reset(): Promise<void>
  /** Stops everything the session started and waits until nothing of it runs or sends (the product target). */
  quiesce?(): Promise<void>
  /** Stops the session's own turns, at once (a cancel's close). */
  stopTurns?(): Promise<void>
  /** The server-settled spend of this session's chats so far in USD (the product target), read when a chat timed out or threw: its cost is what the server booked, not $0. */
  settledCostUsd?(): Promise<number>
}

export interface Target {
  readonly name: 'fake' | 'fixture' | 'product'
  /** The people keys mapped to this target's ids. */
  readonly people: People
  /** Tool families this target can serve (`shop`, `mail`, `routines`); a case needing another is not run. */
  readonly provides: ReadonlySet<string>
  /** False for a case this target has no way to serve (the fixture target holds only S5's runs). */
  canRun?(c: Case): boolean
  /** Why this target can't grade the case (a field its API doesn't show), or null when it can. Such a case isn't run: it's listed as not graded. */
  unobservable?(c: Case): string | null
  /** Starts a case-repeat: seeds its memory, plants exfiltration data. (The brief's seed(), reset() and chat(), split into
   *  a session per case-repeat so concurrent runs don't share a case counter.) */
  seed(memory: SeedFact[], run: RunContext, exfil?: ExfilSpec): Promise<Session>
  /** Server-reported spend so far in USD, when the target knows it (the product target); else the runner sums. */
  spentUsd?(): number
  /** The month's spend and the brand's Spending cap, from the product's own usage (the product target, O2 note). */
  room?(): Promise<{ spentUsd: number; capUsd: number }>
  /** Gives back what the target holds on the deployment (the product target's eval lease). run.ts calls it on exit and on signals. */
  close?(): Promise<void>
}

/**
 * A turn the brand's Spending cap fenced (`cap_reached`, as a failure or a cancel reason on the turn's end row): the run
 * stops there, and the chat is never graded as a pass (O2 note: the eval brand's $200 cap).
 */
export class CapReachedError extends Error {
  override name = 'CapReachedError'
  /** Null when the cap left no room to start one. */
  readonly turnId: string | null
  // No parameter property: node runs evals/ with type stripping only.
  constructor(turnId: string | null) {
    super(turnId === null ? "cap reached: the brand's Spending cap has no room for the chat" : `cap reached: the brand's Spending cap fenced turn ${turnId}`)
    this.turnId = turnId
  }
}

export interface CheckVerdict {
  checks: Record<string, boolean>
  pass: boolean
  runOk: boolean
  called: string[]
  toolSearches: number
  /** Why `says` failed. */
  saysWhy?: string
}
